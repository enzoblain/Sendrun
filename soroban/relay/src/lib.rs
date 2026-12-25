#![no_std]
//! The contract deployed at a paid address. It can only make the call its
//! address was derived from, or send the money to the refund address.
use sendrun_call::{Arg, Call, Error, Outcome};
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractevent, contractimpl, panic_with_error, symbol_short,
    token::TokenClient,
    Address, Env, IntoVal, Symbol, Val, Vec,
};

const CALL: Symbol = symbol_short!("call");
const DONE: Symbol = symbol_short!("done");

/// The call was made and spent `amount`.
#[contractevent]
pub struct Ran {
    pub amount: i128,
}

/// `amount` of `token` went to the refund address.
#[contractevent]
pub struct Refunded {
    #[topic]
    pub to: Address,
    #[topic]
    pub token: Address,
    pub amount: i128,
}

#[contract]
pub struct Relay;

#[contractimpl]
impl Relay {
    /// Stores the call. Only the factory can deploy at this address, and it
    /// passes the call the address was derived from.
    pub fn __constructor(env: Env, call: Call) {
        env.storage().instance().set(&CALL, &call);
    }

    /// Makes the call, or refunds if it was already made or the date has passed.
    /// Anyone can trigger it.
    ///
    /// Errors: `NothingReceived`, `NotEnough`, `WrongSpend`, or whatever the
    /// target fails with. On error nothing moves and the money stays here.
    pub fn run(env: Env) -> Outcome {
        let storage = env.storage().instance();
        let call = stored_call(&env);
        let me = env.current_contract_address();
        let token = TokenClient::new(&env, &call.token);
        let received = token.balance(&me);
        if received <= 0 {
            panic_with_error!(&env, Error::NothingReceived)
        }
        if storage.has(&DONE) || env.ledger().timestamp() > call.until {
            token.transfer(&me, &call.refund, &received);
            refunded(&env, &call.refund, &call.token, received);
            return Outcome::Refunded;
        }
        if received < call.amount {
            panic_with_error!(&env, Error::NotEnough)
        }
        if call.once {
            storage.set(&DONE, &true);
        }
        for step in call.steps.iter() {
            let mut auth = Vec::new(&env);
            for sub in step.auth.iter() {
                auth.push_back(InvokerContractAuthEntry::Contract(SubContractInvocation {
                    context: ContractContext {
                        contract: sub.to,
                        fn_name: sub.func,
                        args: fill(&env, &sub.args, received),
                    },
                    sub_invocations: Vec::new(&env),
                }));
            }
            let args = fill(&env, &step.args, received);
            // Authorizations only hold for the very next call.
            if !auth.is_empty() {
                env.authorize_as_current_contract(auth);
            }
            env.invoke_contract::<Val>(&step.to, &step.func, args);
        }

        // Without this check, a call that spends nothing would "succeed" while
        // keeping the money, and could be triggered forever at the expense of
        // whoever pays the fees.
        let left = token.balance(&me);
        let spent = received - left;
        if spent <= 0 || spent < call.amount || (call.once && spent != call.amount) {
            panic_with_error!(&env, Error::WrongSpend)
        }
        Ran { amount: spent }.publish(&env);

        // Best effort: a refund address that cannot receive the token must not
        // let a stranger block a paid call by overpaying it by one stroop.
        // What could not be sent waits here for a later `run`. This does not
        // cover an overpayment landing after the simulation: the refund is then
        // outside the transaction's footprint, and `run` must be simulated again.
        if call.once
            && left > 0
            && matches!(token.try_transfer(&me, &call.refund, &left), Ok(Ok(())))
        {
            refunded(&env, &call.refund, &call.token, left);
        }
        Outcome::Ran
    }

    /// Sends all of `token` to the refund address, which must sign. Meant for a
    /// partial payment before the date, or for another token sent by mistake.
    /// Returns the amount.
    ///
    /// Errors: `NothingReceived`; `ReadyToRun` if this is the payment of a
    /// one-time call that can still run, so that it cannot be taken back.
    pub fn take(env: Env, token: Address) -> i128 {
        let call = stored_call(&env);
        call.refund.require_auth();
        let me = env.current_contract_address();
        let client = TokenClient::new(&env, &token);
        let held = client.balance(&me);
        if held <= 0 {
            panic_with_error!(&env, Error::NothingReceived)
        }
        if call.once
            && token == call.token
            && held >= call.amount
            && !env.storage().instance().has(&DONE)
            && env.ledger().timestamp() <= call.until
        {
            panic_with_error!(&env, Error::ReadyToRun)
        }
        client.transfer(&me, &call.refund, &held);
        refunded(&env, &call.refund, &token, held);
        held
    }

    /// True once a one-time call has been made.
    pub fn done(env: Env) -> bool {
        env.storage().instance().has(&DONE)
    }
}

fn stored_call(env: &Env) -> Call {
    // Always present: the constructor sets it and nothing removes it.
    env.storage().instance().get(&CALL).unwrap()
}

fn refunded(env: &Env, to: &Address, token: &Address, amount: i128) {
    Refunded {
        to: to.clone(),
        token: token.clone(),
        amount,
    }
    .publish(env);
}

/// Replaces the placeholders with their values at the time of the call.
fn fill(env: &Env, args: &Vec<Arg>, received: i128) -> Vec<Val> {
    let me = env.current_contract_address();
    let mut out = Vec::new(env);
    for arg in args.iter() {
        out.push_back(match arg {
            Arg::Is(value) => value.get_unchecked(0),
            Arg::Payer => me.to_val(),
            Arg::All => received.into_val(env),
            Arg::Held(token) => TokenClient::new(env, &token).balance(&me).into_val(env),
            Arg::List(list) => fill(env, &list, received).to_val(),
        });
    }
    out
}
