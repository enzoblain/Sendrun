//! Every refusal of the contracts, played against ordinary targets that know
//! nothing about Sendrun. The relay is the built WASM: run
//! `stellar contract build` first.
//!
//! This file holds the targets and helpers; the tests are in `test/`, one file
//! per behaviour.
extern crate std;

mod authorizations;
mod before_paying;
mod diversion;
mod once;
mod paying;
mod permanent;
mod refunds;

use crate::{Factory, FactoryClient, Opened, State, Status};
use sendrun_call::{Arg, Call, Error, Outcome, RelayClient, Step, Sub};
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractimpl, map, symbol_short,
    testutils::{Address as _, Events as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, Event as _, IntoVal, InvokeError, String, Symbol, Val, Vec,
};

const NOW: u64 = 1_000;
const UNTIL: u64 = 2_000;
pub const RELAY_WASM: &[u8] =
    include_bytes!("../../target/wasm32v1-none/release/sendrun_relay.wasm");

/// An ordinary shop: anyone can pay an invoice.
#[contract]
pub struct Till;

#[contractimpl]
impl Till {
    pub fn pay(env: Env, from: Address, token: Address, id: u64, amount: i128) {
        from.require_auth();
        if env
            .storage()
            .persistent()
            .has(&(symbol_short!("cancel"), id))
        {
            panic!("cancelled invoice")
        }
        collect(&env, &from, &token, amount);
        let paid = Self::paid(env.clone(), id);
        env.storage().persistent().set(&id, &(paid + amount));
    }

    pub fn cancel(env: Env, id: u64) {
        env.storage()
            .persistent()
            .set(&(symbol_short!("cancel"), id), &true);
    }

    pub fn paid(env: Env, id: u64) -> i128 {
        env.storage().persistent().get(&id).unwrap_or(0)
    }

    /// Records a nickname chosen by the customer.
    pub fn named(env: Env, from: Address, token: Address, name: Symbol, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        env.storage().persistent().set(&name, &amount);
    }

    pub fn got(env: Env, name: Symbol) -> i128 {
        env.storage().persistent().get(&name).unwrap_or(0)
    }

    /// Also needs the signature of an operator.
    pub fn approved(env: Env, from: Address, operator: Address, token: Address, amount: i128) {
        from.require_auth();
        operator.require_auth();
        collect(&env, &from, &token, amount);
    }

    /// Tries to trigger the same call again while it is running.
    pub fn again(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        RelayClient::new(&env, &from).run();
    }

    /// Credits whoever pays, like a plain vault.
    pub fn deposit(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        env.storage().persistent().set(&from, &amount);
    }

    pub fn credit(env: Env, of: Address) -> i128 {
        env.storage().persistent().get(&of).unwrap_or(0)
    }
}

fn collect(env: &Env, from: &Address, token: &Address, amount: i128) {
    TokenClient::new(env, token).transfer(from, env.current_contract_address(), &amount);
}

/// Pays a till in the name of its caller, like a swap router.
#[contract]
pub struct Router;

#[contractimpl]
impl Router {
    pub fn pay(env: Env, till: Address, from: Address, token: Address, id: u64, amount: i128) {
        from.require_auth();
        TillClient::new(&env, &till).pay(&from, &token, &id, &amount);
    }
}

/// A contract that receives refunds.
#[contract]
pub struct Treasury;

#[contractimpl]
impl Treasury {
    pub fn take_back(
        env: Env,
        factory: Address,
        call: Call,
        at: Address,
        token: Address,
        authorize: bool,
    ) {
        if authorize {
            let take = SubContractInvocation {
                context: ContractContext {
                    contract: at,
                    fn_name: symbol_short!("take"),
                    args: vec![&env, token.to_val()],
                },
                sub_invocations: vec![&env],
            };
            env.authorize_as_current_contract(vec![&env, InvokerContractAuthEntry::Contract(take)]);
        }
        FactoryClient::new(&env, &factory).take(&call, &token);
    }
}

struct World {
    env: Env,
    factory: FactoryClient<'static>,
    till: Address,
    token: Address,
    payer: Address,
}

fn world() -> World {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let code = env
        .deployer()
        .upload_contract_wasm(Bytes::from_slice(&env, RELAY_WASM));
    let factory = FactoryClient::new(&env, &env.register(Factory, (code,)));
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    let world = World {
        till: env.register(Till, ()),
        token,
        payer,
        factory,
        env,
    };
    world.mint(&world.token, &world.payer, 1_000);
    world
}

/// `Ok` is one of our errors, `Err` anything else.
type Refused = Result<Error, InvokeError>;

/// An error of the relay seen through the factory, back to its name.
fn named(error: Result<soroban_sdk::Error, InvokeError>) -> Refused {
    error.map(|e| Error::try_from(e).unwrap())
}

impl World {
    fn is<T: IntoVal<Env, Val>>(&self, value: T) -> Arg {
        Arg::Is(vec![&self.env, value.into_val(&self.env)])
    }

    /// A step that hands `amount` to the till through `func`.
    fn step(&self, func: &str, middle: Vec<Arg>, amount: Arg) -> Step {
        let env = &self.env;
        let mut args = vec![env, Arg::Payer];
        args.append(&middle);
        args.push_back(amount.clone());
        let transfer = Sub {
            to: self.token.clone(),
            func: symbol_short!("transfer"),
            args: vec![env, Arg::Payer, self.is(self.till.clone()), amount],
        };
        Step {
            to: self.till.clone(),
            func: Symbol::new(env, func),
            args,
            auth: vec![env, transfer],
        }
    }

    fn once(&self, steps: Vec<Step>) -> Call {
        Call {
            token: self.token.clone(),
            amount: 25,
            steps,
            once: true,
            until: UNTIL,
            refund: self.payer.clone(),
            salt: BytesN::from_array(&self.env, &[0; 32]),
        }
    }

    fn pay_step(&self, id: u64, amount: Arg) -> Step {
        let middle = vec![&self.env, self.is(self.token.clone()), self.is(id)];
        self.step("pay", middle, amount)
    }

    /// "Pay 25 for invoice `id`".
    fn invoice(&self, id: u64) -> Call {
        self.once(vec![&self.env, self.pay_step(id, self.is(25i128))])
    }

    fn simple(&self, func: &str) -> Call {
        let middle = vec![&self.env, self.is(self.token.clone())];
        self.once(vec![&self.env, self.step(func, middle, self.is(25i128))])
    }

    fn mint(&self, token: &Address, to: &Address, amount: i128) {
        StellarAssetClient::new(&self.env, token)
            .mock_all_auths()
            .mint(to, &amount);
        self.env.set_auths(&[]);
    }

    /// A plain transfer from the payer, as a wallet's "Send" screen does.
    fn send(&self, to: &Address, amount: i128) {
        TokenClient::new(&self.env, &self.token)
            .mock_all_auths()
            .transfer(&self.payer, to, &amount);
        // From here on, nobody signs anything.
        self.env.set_auths(&[]);
    }

    fn balance(&self, of: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(of)
    }

    /// What the relay at `at` published during the last call, in the form that
    /// `docs/api.md` gives.
    fn said(&self, at: &Address, events: &[(Vec<Val>, i128)]) {
        let env = &self.env;
        let mut expected = vec![env];
        for (topics, amount) in events {
            let data = map![env, (symbol_short!("amount"), *amount)];
            expected.push_back((at.clone(), topics.clone(), data.into_val(env)));
        }
        assert_eq!(env.events().all().filter_by_contract(at), expected);
    }

    fn ran(&self) -> Vec<Val> {
        (symbol_short!("ran"),).into_val(&self.env)
    }

    fn refunded(&self, to: &Address, token: &Address) -> Vec<Val> {
        (symbol_short!("refunded"), to, token).into_val(&self.env)
    }

    fn till(&self) -> TillClient<'_> {
        TillClient::new(&self.env, &self.till)
    }

    fn refused(&self, call: &Call) -> Refused {
        named(self.factory.try_run(call).unwrap_err())
    }

    fn take(&self, call: &Call, token: &Address) -> Result<i128, Refused> {
        let result = self.factory.mock_all_auths().try_take(call, token);
        self.env.set_auths(&[]);
        result.map(|amount| amount.unwrap()).map_err(named)
    }

    fn status(&self, call: &Call) -> Status {
        self.factory.state(call).status
    }
}
