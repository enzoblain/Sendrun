#![no_std]
//! Turns a contract call into an address, and deploys the relay there when
//! someone triggers it. No administrator, no upgrade.
use sendrun_call::{Arg, Call, Error, Outcome, RelayClient};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, symbol_short, token::TokenClient,
    xdr::ToXdr, Address, BytesN, ContractExecutable, Env, Symbol, Vec,
};

#[cfg(test)]
mod test;
#[cfg(test)]
mod vectors;

const CODE: Symbol = symbol_short!("code");
/// Largest encoded call accepted, in bytes. Whoever triggers pays to store the
/// call, so its size must not be left to whoever announces it.
const MAX_CALL_BYTES: u32 = 4_096;
/// Longest wait before the date of a one-time call, in seconds (366 days). A
/// full payment whose call keeps failing is stuck until then, so a date without
/// limit could lock it forever. Permanent addresses can be emptied at any time
/// by a refund address able to sign.
const MAX_LIFE: u64 = 366 * 86_400;

/// The full call, published so that anyone can find, check and trigger it: the
/// address alone does not give it back. Proves nothing about who announced it.
#[contractevent(data_format = "single-value")]
pub struct Opened {
    #[topic]
    pub at: Address,
    /// Contract of the first step, so that a reader can filter by target.
    #[topic]
    pub target: Address,
    #[topic]
    pub token: Address,
    pub call: Call,
}

/// Where a call stands.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Status {
    /// Waiting for money. The only status in which paying makes sense, along
    /// with `Ready` for a permanent address.
    Open = 0,
    /// Enough was received: `run` will make the call.
    Ready = 1,
    /// The one-time call was made: more money would only be refunded.
    Done = 2,
    /// The date has passed: money would only be refunded.
    Expired = 3,
}

/// Answer of `state`.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct State {
    pub at: Address,
    pub status: Status,
    /// What the address holds of the call's token.
    pub balance: i128,
}

#[contract]
pub struct Factory;

#[contractimpl]
impl Factory {
    /// `code` is the hash of the relay's WASM, fixed forever.
    pub fn __constructor(env: Env, code: BytesN<32>) {
        env.storage().instance().set(&CODE, &code);
    }

    /// The address to pay for this call to happen.
    ///
    /// Errors: `NoStep`, `BadAmount`, `OpenAmount`, `BadValue`, `TooLarge`,
    /// `TooFar`.
    pub fn address(env: Env, call: Call) -> Result<Address, Error> {
        check(&env, &call)?;
        Ok(derive(&env, &call).1)
    }

    /// Publishes the call before its address is shown to a payer, and returns
    /// the address. Anyone can announce anything: this is not a proof of origin.
    ///
    /// Errors: those of `address`, `Expired`.
    pub fn announce(env: Env, call: Call) -> Result<Address, Error> {
        check(&env, &call)?;
        if call.until <= env.ledger().timestamp() {
            return Err(Error::Expired);
        }
        let at = derive(&env, &call).1;
        Opened {
            at: at.clone(),
            target: call.steps.get_unchecked(0).to,
            token: call.token.clone(),
            call,
        }
        .publish(&env);
        Ok(at)
    }

    /// Where this call stands, to read before paying and before triggering.
    ///
    /// Errors: those of `address`.
    pub fn state(env: Env, call: Call) -> Result<State, Error> {
        check(&env, &call)?;
        let at = derive(&env, &call).1;
        let balance = TokenClient::new(&env, &call.token).balance(&at);
        let status = if at.executable().is_some() && RelayClient::new(&env, &at).done() {
            Status::Done
        } else if env.ledger().timestamp() > call.until {
            Status::Expired
        } else if balance >= call.amount {
            Status::Ready
        } else {
            Status::Open
        };
        Ok(State {
            at,
            status,
            balance,
        })
    }

    /// Makes the call, or refunds. Anyone can trigger it. See the relay's `run`.
    ///
    /// Malformed calls are not refused here: money sent to their address must
    /// remain refundable. A call too large to be stored is the exception.
    pub fn run(env: Env, call: Call) -> Outcome {
        RelayClient::new(&env, &open(&env, call)).run()
    }

    /// Takes back a partial payment or another token, signed by the refund
    /// address. See the relay's `take`.
    ///
    /// The relay checks the signature too. A contract used as refund address
    /// must therefore authorize the relay's `take` before calling this.
    pub fn take(env: Env, call: Call, token: Address) -> i128 {
        call.refund.require_auth();
        RelayClient::new(&env, &open(&env, call)).take(&token)
    }
}

/// Hash and address of a call: the SHA-256 of its XDR encoding is the salt of
/// the deployment.
fn derive(env: &Env, call: &Call) -> (BytesN<32>, Address) {
    let hash = env.crypto().sha256(&call.clone().to_xdr(env)).to_bytes();
    let at = env
        .deployer()
        .with_current_contract(hash.clone())
        .deployed_address();
    (hash, at)
}

/// Deploys the relay at the address of the call unless it is already there.
fn open(env: &Env, call: Call) -> Address {
    let (hash, at) = derive(env, &call);
    if at.executable().is_none() {
        // Always present: the constructor sets it and nothing removes it.
        let code: BytesN<32> = env.storage().instance().get(&CODE).unwrap();
        env.deployer()
            .with_current_contract(hash)
            .deploy_contract(ContractExecutable::Wasm(code), (call,));
    }
    at
}

/// Refuses, before anyone pays, a call that could not run as announced.
fn check(env: &Env, call: &Call) -> Result<(), Error> {
    if call.amount <= 0 {
        return Err(Error::BadAmount);
    }
    if call.steps.is_empty() {
        return Err(Error::NoStep);
    }
    if call.clone().to_xdr(env).len() > MAX_CALL_BYTES {
        return Err(Error::TooLarge);
    }
    // The wait only shrinks: a call accepted once stays accepted.
    if call.once && call.until.saturating_sub(env.ledger().timestamp()) > MAX_LIFE {
        return Err(Error::TooFar);
    }
    for step in call.steps.iter() {
        check_args(call, &step.args)?;
        for sub in step.auth.iter() {
            check_args(call, &sub.args)?;
        }
    }
    Ok(())
}

fn check_args(call: &Call, args: &Vec<Arg>) -> Result<(), Error> {
    for arg in args.iter() {
        match arg {
            Arg::Is(value) if value.len() != 1 => return Err(Error::BadValue),
            // One extra stroop from a stranger would change the amount and
            // block the call.
            Arg::All if call.once => return Err(Error::OpenAmount),
            Arg::Held(token) if call.once && token == call.token => return Err(Error::OpenAmount),
            Arg::List(list) => check_args(call, &list)?,
            _ => {}
        }
    }
    Ok(())
}
