#![no_std]
//! The contract call written into an address, shared by the factory and the relay.
use soroban_sdk::{
    contractclient, contracterror, contracttype, Address, BytesN, Env, Symbol, Val, Vec,
};

/// One argument of a call.
///
/// Placeholders are variants of their own, so a value chosen by a third party
/// (a nickname such as `All`) can never turn into one.
#[contracttype]
#[derive(Clone)]
pub enum Arg {
    /// A fixed value, as a list of exactly one element.
    Is(Vec<Val>),
    /// The paid address itself, where the target expects the payer.
    Payer,
    /// Everything received. Only for permanent addresses.
    All,
    /// What the address holds of another token, such as vault shares.
    Held(Address),
    /// A list of arguments.
    List(Vec<Arg>),
}

/// A nested call the target makes in the name of the paid address.
#[contracttype]
#[derive(Clone)]
pub struct Sub {
    pub to: Address,
    pub func: Symbol,
    pub args: Vec<Arg>,
}

/// One call made by the paid address, with the nested calls it authorizes.
#[contracttype]
#[derive(Clone)]
pub struct Step {
    pub to: Address,
    pub func: Symbol,
    pub args: Vec<Arg>,
    pub auth: Vec<Sub>,
}

/// Everything an address stands for. Changing any field changes the address.
#[contracttype]
#[derive(Clone)]
pub struct Call {
    /// The token to pay with.
    pub token: Address,
    /// One-time call: exactly what the steps spend. Permanent address: the
    /// least it must have received, and the least each run spends.
    pub amount: i128,
    /// Made in order; if one fails, none happened.
    pub steps: Vec<Step>,
    /// True: runs once, anything else received goes to `refund`.
    /// False: a permanent address, runs again for each payment.
    pub once: bool,
    /// Last second (Unix time) at which the call can run.
    pub until: u64,
    /// Receives every refund. It is not necessarily whoever paid.
    pub refund: Address,
    /// Chosen freely, so that two otherwise identical calls get two addresses.
    pub salt: BytesN<32>,
}

/// What a successful `run` did.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Outcome {
    /// The call was made.
    Ran = 1,
    /// The call was not made: the money went to `refund`.
    Refunded = 2,
}

/// Errors of both contracts. Codes are unique across the two, because an error
/// of the relay reaches the caller through the factory.
#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The address holds none of the token.
    NothingReceived = 1,
    /// Less than `amount` was received.
    NotEnough = 2,
    /// `take` was asked for a payment that can still run: use `run`.
    ReadyToRun = 3,
    /// The steps did not spend what the call announces.
    WrongSpend = 4,
    /// The call has no step.
    NoStep = 10,
    /// `amount` is zero or negative.
    BadAmount = 11,
    /// A one-time call uses the received balance as an argument.
    OpenAmount = 12,
    /// An `Arg::Is` does not hold exactly one value.
    BadValue = 13,
    /// The encoded call is over the size limit.
    TooLarge = 14,
    /// `until` is in the past.
    Expired = 15,
    /// `until` of a one-time call is too far away.
    TooFar = 16,
}

/// Interface of the contract deployed at the paid address.
#[contractclient(name = "RelayClient")]
pub trait RelayInterface {
    fn run(env: Env) -> Outcome;
    fn take(env: Env, token: Address) -> i128;
    fn done(env: Env) -> bool;
}
