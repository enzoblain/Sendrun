//! Every refusal of the contracts, played against ordinary targets that know
//! nothing about Sendrun. The relay is the built WASM: run
//! `stellar contract build` first.
extern crate std;
use crate::{Factory, FactoryClient, Opened, State, Status};
use sendrun_call::{Arg, Call, Error, Outcome, RelayClient, Step, Sub};
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractimpl, symbol_short,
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

// --- The nominal path ---

#[test]
fn a_transfer_pays_the_invoice_without_any_signature() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 25);
    assert_eq!(w.till().paid(&42), 0);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!((w.till().paid(&42), w.balance(&at)), (25, 0));
}

#[test]
fn a_permanent_address_runs_for_each_payment() {
    let w = world();
    let mut call = w.once(vec![&w.env, w.pay_step(7, Arg::All)]);
    call.once = false;
    let at = w.factory.address(&call);
    for amount in [40, 60] {
        w.send(&at, amount);
        assert_eq!(w.status(&call), Status::Ready);
        assert_eq!(w.factory.run(&call), Outcome::Ran);
        assert_eq!(w.status(&call), Status::Open);
    }
    assert_eq!((w.till().paid(&7), w.balance(&at)), (100, 0));
}

#[test]
fn shares_obtained_by_a_step_are_handed_to_the_beneficiary() {
    let w = world();
    let env = &w.env;
    let shares = env
        .register_stellar_asset_contract_v2(Address::generate(env))
        .address();
    let ana = Address::generate(env);
    let mut call = w.invoice(42);
    call.steps.push_back(Step {
        to: shares.clone(),
        func: symbol_short!("transfer"),
        args: vec![
            env,
            Arg::Payer,
            w.is(ana.clone()),
            Arg::Held(shares.clone()),
        ],
        auth: vec![env],
    });
    let at = w.factory.address(&call);
    w.mint(&shares, &at, 9);
    w.send(&at, 25);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    let shares = TokenClient::new(env, &shares);
    assert_eq!((shares.balance(&ana), shares.balance(&at)), (9, 0));
}

#[test]
fn nested_calls_of_any_depth_are_authorized_flat() {
    let w = world();
    let env = &w.env;
    // The router calls the till, which calls the token.
    let router = env.register(Router, ());
    let mut step = w.pay_step(42, w.is(25i128));
    let inner = Sub {
        to: step.to.clone(),
        func: step.func.clone(),
        args: step.args.clone(),
    };
    step.args.push_front(w.is(w.till.clone()));
    step.to = router;
    step.auth.push_front(inner);
    let call = w.once(vec![env, step.clone()]);
    w.send(&w.factory.address(&call), 25);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!(w.till().paid(&42), 25);

    // Each level is needed.
    for missing in 0..2 {
        let mut step = step.clone();
        step.auth.remove(missing);
        let call = w.once(vec![env, step]);
        w.send(&w.factory.address(&call), 25);
        assert!(w.factory.try_run(&call).is_err());
    }
}

// --- Partial ---

#[test]
fn a_partial_payment_is_refused_then_completed() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    assert_eq!(w.refused(&call), Ok(Error::NothingReceived));
    w.send(&at, 24);
    assert_eq!(w.refused(&call), Ok(Error::NotEnough));
    assert_eq!((w.till().paid(&42), w.balance(&at)), (0, 24));
    w.send(&at, 1);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!(w.till().paid(&42), 25);
}

#[test]
fn a_partial_payment_can_be_taken_back_by_the_refund_address() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 10);
    assert_eq!(w.take(&call, &w.token), Ok(10));
    assert_eq!((w.balance(&w.payer), w.balance(&at)), (1_000, 0));
    assert_eq!(w.take(&call, &w.token), Err(Ok(Error::NothingReceived)));
}

#[test]
fn the_refund_address_can_take_back_what_can_no_longer_run() {
    let w = world();
    // More of another token than the amount of the call.
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    let other = w
        .env
        .register_stellar_asset_contract_v2(Address::generate(&w.env))
        .address();
    w.mint(&other, &at, 30);
    assert_eq!(w.take(&call, &other), Ok(30));
    // A second full payment, once the call was made.
    w.send(&at, 25);
    w.factory.run(&call);
    w.send(&at, 25);
    assert_eq!(w.take(&call, &w.token), Ok(25));
    // A full payment after the date.
    let late = w.invoice(43);
    w.send(&w.factory.address(&late), 25);
    w.env.ledger().set_timestamp(UNTIL);
    assert_eq!(w.take(&late, &w.token), Err(Ok(Error::ReadyToRun)));
    w.env.ledger().set_timestamp(UNTIL + 1);
    assert_eq!(w.take(&late, &w.token), Ok(25));
    assert_eq!(w.balance(&w.payer), 975);
}

/// The relay sees the factory as its caller, so being the factory's caller is
/// not enough.
#[test]
fn a_contract_used_as_refund_address_must_authorize_the_relay() {
    let w = world();
    let treasury = w.env.register(Treasury, ());
    let mut call = w.invoice(42);
    call.refund = treasury.clone();
    let at = w.factory.address(&call);
    w.send(&at, 10);
    let client = TreasuryClient::new(&w.env, &treasury);
    let factory = &w.factory.address;
    assert!(client
        .try_take_back(factory, &call, &at, &w.token, &false)
        .is_err());
    client.take_back(factory, &call, &at, &w.token, &true);
    assert_eq!((w.balance(&treasury), w.balance(&at)), (10, 0));
}

// --- Thief ---

#[test]
fn every_detail_of_the_call_is_in_the_address() {
    let w = world();
    let env = &w.env;
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    let change = |edit: &dyn Fn(&mut Call)| {
        let mut other = call.clone();
        edit(&mut other);
        assert_ne!(w.factory.address(&other), at);
    };
    let edit_step = |edit: &dyn Fn(&mut Step)| {
        change(&|c| {
            let mut step = c.steps.get_unchecked(0);
            edit(&mut step);
            c.steps.set(0, step);
        })
    };
    change(&|c| c.refund = Address::generate(env));
    change(&|c| c.token = Address::generate(env));
    change(&|c| c.until += 1);
    change(&|c| c.amount -= 1);
    change(&|c| c.once = false);
    change(&|c| c.salt = BytesN::from_array(env, &[1; 32]));
    edit_step(&|s| s.to = Address::generate(env));
    edit_step(&|s| s.func = symbol_short!("named"));
    edit_step(&|s| s.auth = vec![env]);
    edit_step(&|s| s.args.set(2, w.is(43u64)));
    // Same digits, different types: they look alike on a careless screen.
    edit_step(&|s| s.args.set(2, w.is(String::from_str(env, "42"))));
    edit_step(&|s| s.args.set(3, w.is(String::from_str(env, "25"))));
}

#[test]
fn a_thief_cannot_use_a_modified_call_or_take_the_money() {
    let w = world();
    let thief = Address::generate(&w.env);
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 10);

    let mut modified = call.clone();
    modified.refund = thief.clone();
    modified.until = NOW - 1;
    assert_eq!(w.refused(&modified), Ok(Error::NothingReceived));
    // Without the signature of the refund address, through either contract.
    assert!(w.factory.try_take(&call, &w.token).is_err());
    assert_eq!(w.take(&modified, &w.token), Err(Ok(Error::NothingReceived)));
    assert_eq!(w.refused(&call), Ok(Error::NotEnough));
    assert_eq!((w.balance(&at), w.balance(&thief)), (10, 0));
}

#[test]
fn a_deployed_relay_cannot_be_emptied_directly() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 25);
    w.factory.run(&call);
    w.send(&at, 10);
    assert!(RelayClient::new(&w.env, &at).try_take(&w.token).is_err());
    assert_eq!(w.balance(&at), 10);
}

#[test]
fn a_ready_payment_cannot_be_taken_back_before_the_date() {
    let w = world();
    // The merchant registered itself for refunds.
    let merchant = Address::generate(&w.env);
    let mut call = w.invoice(42);
    call.refund = merchant.clone();
    w.send(&w.factory.address(&call), 25);
    assert_eq!(w.take(&call, &w.token), Err(Ok(Error::ReadyToRun)));
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!((w.till().paid(&42), w.balance(&merchant)), (25, 0));
}

#[test]
fn a_nickname_named_like_a_placeholder_stays_a_nickname() {
    let w = world();
    let env = &w.env;
    for name in ["_ALL", "All", "Payer"] {
        let name = Symbol::new(env, name);
        let middle = vec![env, w.is(w.token.clone()), w.is(name.clone())];
        let call = w.once(vec![env, w.step("named", middle, w.is(25i128))]);
        w.send(&w.factory.address(&call), 25);
        assert_eq!(w.factory.run(&call), Outcome::Ran);
        assert_eq!(w.till().got(&name), 25);
    }
}

#[test]
fn a_target_cannot_trigger_the_same_call_again_from_inside() {
    let w = world();
    let call = w.simple("again");
    let at = w.factory.address(&call);
    w.send(&at, 50);
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!((w.balance(&at), w.balance(&w.till)), (50, 0));
}

// --- Double ---

#[test]
fn a_second_trigger_pays_nothing_and_a_second_payment_is_refunded() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 25);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!(w.refused(&call), Ok(Error::NothingReceived));
    assert_eq!(w.status(&call), Status::Done);
    w.send(&at, 25);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!((w.till().paid(&42), w.balance(&w.payer)), (25, 975));
}

#[test]
fn money_sent_back_by_the_target_is_not_spent_again() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 25);
    w.factory.run(&call);
    // The shop refunds "the payer" it saw, which is the paid address.
    w.mint(&w.token, &at, 25);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!((w.till().paid(&42), w.balance(&w.payer)), (25, 1_000));
}

#[test]
fn a_call_made_is_remembered_after_the_relay_is_archived() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 25);
    w.factory.run(&call);
    // Past the minimum lifetime of a persistent entry, before the date. The
    // test host restores archived entries like the network does.
    let ledger = w.env.ledger().get();
    w.env
        .ledger()
        .set_sequence_number(ledger.sequence_number + ledger.min_persistent_entry_ttl + 1);
    w.send(&at, 25);
    assert_eq!(w.status(&call), Status::Done);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!(w.till().paid(&42), 25);
}

#[test]
fn a_payment_left_until_everything_is_archived_still_runs_or_is_refunded() {
    for (time, outcome, paid) in [(NOW, Outcome::Ran, 25), (UNTIL + 1, Outcome::Refunded, 0)] {
        let w = world();
        let call = w.invoice(42);
        w.send(&w.factory.address(&call), 25);
        // Past the lifetime of the relay's code, of the factory and of the
        // balance: the relay itself was never deployed.
        let mut ledger = w.env.ledger().get();
        ledger.sequence_number += ledger.max_entry_ttl + 1;
        ledger.timestamp = time;
        w.env.ledger().set(ledger);
        assert_eq!(w.factory.run(&call), outcome);
        assert_eq!(
            (w.till().paid(&42), w.balance(&w.payer)),
            (paid, 1_000 - paid)
        );
    }
}

#[test]
fn identical_orders_with_different_salts_are_both_paid() {
    let w = world();
    let first = w.invoice(42);
    let mut second = first.clone();
    second.salt = BytesN::from_array(&w.env, &[1; 32]);
    for call in [&first, &second] {
        w.send(&w.factory.address(call), 25);
    }
    for call in [&first, &second] {
        assert_eq!(w.factory.run(call), Outcome::Ran);
    }
    assert_eq!(w.till().paid(&42), 50);
}

// --- Overpaid ---

#[test]
fn an_overpayment_is_refunded_by_the_same_trigger() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 30);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!((w.till().paid(&42), w.balance(&at)), (25, 0));
    assert_eq!(w.balance(&w.payer), 975);
}

#[test]
fn an_overpayment_that_cannot_be_refunded_does_not_block_the_call() {
    let w = world();
    // An account that never opened a trustline for this token.
    let mut call = w.invoice(42);
    call.refund = Address::from_str(
        &w.env,
        "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
    );
    let at = w.factory.address(&call);
    w.send(&at, 26);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!((w.till().paid(&42), w.balance(&at)), (25, 1));
    // The rest waits for the trustline; nobody else can have it.
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!(w.balance(&at), 1);
}

// --- Late ---

#[test]
fn the_call_still_runs_at_the_last_second() {
    let w = world();
    let call = w.invoice(42);
    w.send(&w.factory.address(&call), 25);
    w.env.ledger().set_timestamp(UNTIL);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
}

#[test]
fn after_the_date_anyone_can_trigger_the_refund() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    // Even a partial payment, and even if the payment came in time.
    w.send(&at, 10);
    w.env.ledger().set_timestamp(UNTIL + 1);
    assert_eq!(w.status(&call), Status::Expired);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    w.send(&at, 25);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!((w.till().paid(&42), w.balance(&w.payer)), (0, 1_000));
}

// --- Held funds ---

#[test]
fn a_failing_call_keeps_the_money_however_often_it_is_tried() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 25);
    w.till().cancel(&42);
    for _ in 0..4 {
        assert!(w.factory.try_run(&call).is_err());
        assert_eq!(w.balance(&at), 25);
    }
    w.env.ledger().set_timestamp(UNTIL + 1);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!((w.balance(&w.payer), w.balance(&at)), (1_000, 0));
}

#[test]
fn a_call_needing_someone_elses_signature_fails_and_is_refunded() {
    let w = world();
    let middle = vec![
        &w.env,
        w.is(Address::generate(&w.env)),
        w.is(w.token.clone()),
    ];
    let call = w.once(vec![&w.env, w.step("approved", middle, w.is(25i128))]);
    let at = w.factory.address(&call);
    w.send(&at, 25);
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!(w.balance(&at), 25);
    w.env.ledger().set_timestamp(UNTIL + 1);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!(w.balance(&w.payer), 1_000);
}

#[test]
fn several_steps_all_happen_or_none_does() {
    let w = world();
    let mut call = w.invoice(42);
    call.steps.push_back(w.pay_step(43, w.is(25i128)));
    call.amount = 50;
    let at = w.factory.address(&call);
    w.send(&at, 50);
    w.till().cancel(&43);
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!((w.till().paid(&42), w.balance(&at)), (0, 50));
}

#[test]
fn another_token_sent_by_mistake_can_be_taken_back() {
    let w = world();
    let other = w
        .env
        .register_stellar_asset_contract_v2(Address::generate(&w.env))
        .address();
    let call = w.invoice(42);
    w.mint(&other, &w.factory.address(&call), 7);
    assert!(w.factory.try_take(&call, &other).is_err());
    assert_eq!(w.take(&call, &other), Ok(7));
    assert_eq!(TokenClient::new(&w.env, &other).balance(&w.payer), 7);
}

/// A limit, not a feature: the contracts cannot tell that the target credits
/// the paid address, which nobody controls. The SDK must refuse such targets.
#[test]
fn a_target_that_credits_its_payer_is_not_detected() {
    let w = world();
    let call = w.simple("deposit");
    let at = w.factory.address(&call);
    w.send(&at, 25);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!(w.till().credit(&at), 25);
}

// --- What the call spends must be what it announces ---

#[test]
fn a_one_time_call_must_spend_exactly_its_amount() {
    let w = world();
    for announced in [1i128, 24, 26] {
        let mut call = w.invoice(42);
        call.amount = announced;
        let at = w.factory.address(&call);
        w.send(&at, 100);
        assert_eq!(w.refused(&call), Ok(Error::WrongSpend));
        assert_eq!((w.till().paid(&42), w.balance(&at)), (0, 100));
    }
}

#[test]
fn a_call_that_spends_nothing_cannot_be_triggered_forever() {
    let w = world();
    let env = &w.env;
    // Transfers to itself: the balance never goes down.
    let transfer = Step {
        to: w.token.clone(),
        func: symbol_short!("transfer"),
        args: vec![env, Arg::Payer, Arg::Payer, Arg::All],
        auth: vec![env],
    };
    let mut call = w.once(vec![env, transfer]);
    call.once = false;
    call.amount = 1;
    w.send(&w.factory.address(&call), 1);
    assert_eq!(w.refused(&call), Ok(Error::WrongSpend));
}

#[test]
fn a_permanent_address_spends_at_least_its_amount_each_time() {
    let w = world();
    let mut call = w.once(vec![&w.env, w.pay_step(7, w.is(1i128))]);
    call.once = false;
    w.send(&w.factory.address(&call), 25);
    assert_eq!(w.refused(&call), Ok(Error::WrongSpend));
}

// --- Calls refused before anyone pays ---

/// The error given by every entry point used before paying.
fn rejected(w: &World, call: &Call) -> Error {
    let error = w.factory.try_address(call).unwrap_err().unwrap();
    assert_eq!(w.factory.try_announce(call).unwrap_err(), Ok(error));
    assert_eq!(w.factory.try_state(call).unwrap_err(), Ok(error));
    error
}

#[test]
fn malformed_calls_get_no_address() {
    let w = world();
    let env = &w.env;

    let empty = w.once(vec![env]);
    assert_eq!(rejected(&w, &empty), Error::NoStep);

    for amount in [0, -1] {
        let mut call = w.invoice(42);
        call.amount = amount;
        assert_eq!(rejected(&w, &call), Error::BadAmount);
    }

    for open in [
        Arg::All,
        Arg::Held(w.token.clone()),
        Arg::List(vec![env, Arg::All]),
    ] {
        let call = w.once(vec![env, w.pay_step(42, open.clone())]);
        assert_eq!(rejected(&w, &call), Error::OpenAmount);
        // Hidden in the authorization only.
        let mut step = w.pay_step(42, open);
        step.args = vec![env];
        assert_eq!(rejected(&w, &w.once(vec![env, step])), Error::OpenAmount);
    }

    for value in [vec![env], vec![env, 1u32.into(), 2u32.into()]] {
        let call = w.once(vec![env, w.pay_step(42, Arg::Is(value))]);
        assert_eq!(rejected(&w, &call), Error::BadValue);
    }

    let long = Bytes::from_array(env, &[0; 4_096]);
    let call = w.once(vec![env, w.pay_step(42, w.is(long))]);
    assert_eq!(rejected(&w, &call), Error::TooLarge);
}

/// Whoever computes the address elsewhere and skips the checks loses nothing.
#[test]
fn money_sent_to_a_malformed_call_is_refunded_after_the_date() {
    let w = world();
    let mut call = w.once(vec![&w.env]);
    // With nothing announced and nothing spent, the amounts do match.
    for amount in [25, 0] {
        call.amount = amount;
        let at = w
            .env
            .as_contract(&w.factory.address, || crate::derive(&w.env, &call).1);
        w.send(&at, 25);
        assert_eq!(w.refused(&call), Ok(Error::WrongSpend));
    }
    w.env.ledger().set_timestamp(UNTIL + 1);
    for amount in [25, 0] {
        call.amount = amount;
        assert_eq!(w.factory.run(&call), Outcome::Refunded);
    }
    assert_eq!(w.balance(&w.payer), 1_000);
}

#[test]
fn only_calls_with_a_sensible_date_are_announced() {
    let w = world();
    let mut call = w.invoice(42);
    call.until = NOW;
    assert_eq!(w.factory.try_announce(&call), Err(Ok(Error::Expired)));
    // The address is still given, to find a late refund.
    w.factory.address(&call);
    call.until = NOW + 1;
    assert_eq!(w.factory.announce(&call), w.factory.address(&call));
}

/// Otherwise a full payment whose call always fails could never come back:
/// `run` fails, and `take` answers `ReadyToRun`.
#[test]
fn a_one_time_call_too_far_away_gets_no_address() {
    let w = world();
    let mut call = w.invoice(42);
    for until in [u64::MAX, NOW + crate::MAX_LIFE + 1] {
        call.until = until;
        assert_eq!(rejected(&w, &call), Error::TooFar);
    }

    // The furthest date accepted: the money does come back.
    call.until = NOW + crate::MAX_LIFE;
    let at = w.factory.announce(&call);
    w.till().cancel(&42);
    w.send(&at, 25);
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!(w.take(&call, &w.token), Err(Ok(Error::ReadyToRun)));
    w.env.ledger().set_timestamp(call.until + 1);
    assert_eq!(w.factory.address(&call), at);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!(w.balance(&w.payer), 1_000);
}

#[test]
fn a_permanent_address_without_end_can_always_be_emptied() {
    let w = world();
    let mut call = w.once(vec![&w.env, w.pay_step(7, Arg::All)]);
    call.once = false;
    call.until = u64::MAX;
    let at = w.factory.announce(&call);
    w.till().cancel(&7);
    w.send(&at, 100);
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!(w.status(&call), Status::Ready);
    assert_eq!(w.take(&call, &w.token), Ok(100));
}

// --- Reading ---

#[test]
fn announcing_publishes_the_whole_call() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.announce(&call);
    let opened = Opened {
        at,
        target: w.till.clone(),
        token: w.token.clone(),
        call,
    };
    assert_eq!(
        w.env.events().all(),
        std::vec![opened.to_xdr(&w.env, &w.factory.address)]
    );
}

#[test]
fn the_state_tells_whether_to_pay() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    let expect = |status, balance| {
        let at = at.clone();
        assert_eq!(
            w.factory.state(&call),
            State {
                at,
                status,
                balance
            }
        );
    };
    expect(Status::Open, 0);
    w.send(&at, 10);
    expect(Status::Open, 10);
    w.send(&at, 15);
    expect(Status::Ready, 25);
    w.factory.run(&call);
    expect(Status::Done, 0);
    // A call that was made stays "done" after the date.
    w.env.ledger().set_timestamp(UNTIL + 1);
    expect(Status::Done, 0);
    assert_eq!(w.status(&w.invoice(43)), Status::Expired);
}
