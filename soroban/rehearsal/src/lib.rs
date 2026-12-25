#![no_std]
//! Pays an address and triggers it in one invocation, so that a simulation can
//! show what the real relay would do before anyone pays. Only meant to be
//! simulated: it holds nothing, has no rights, and nobody ever signs for it.
use sendrun_call::{Call, Outcome};
use soroban_sdk::{contract, contractclient, contractimpl, token::TokenClient, Address, Env};

#[cfg(test)]
mod test;

#[contractclient(name = "FactoryClient")]
pub trait Factory {
    fn run(env: Env, call: Call) -> Outcome;
}

#[contract]
pub struct Rehearsal;

#[contractimpl]
impl Rehearsal {
    /// Sends `amount` from `funder` to `at`, the address of `call`, then makes
    /// the factory run the call. The only authorization this needs is the
    /// funder's for that transfer: any other comes from the target.
    ///
    /// Errors: those of the token and of the factory's `run`.
    pub fn play(
        env: Env,
        factory: Address,
        call: Call,
        at: Address,
        funder: Address,
        amount: i128,
    ) -> Outcome {
        TokenClient::new(&env, &call.token).transfer(&funder, &at, &amount);
        FactoryClient::new(&env, &factory).run(&call)
    }
}
