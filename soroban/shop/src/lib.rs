#![no_std]
//! Sample targets for the SDK's tests, one function per behaviour. It knows
//! nothing about Sendrun. Never deploy it for real money: several functions
//! misbehave on purpose.
use soroban_sdk::{
    contract, contractclient, contractimpl, contracttype, symbol_short, token::TokenClient,
    Address, Env, Executable, Map, String, Symbol,
};

const ADMIN: Symbol = symbol_short!("admin");
const CREDITS: Symbol = symbol_short!("credits");

#[contracttype]
pub enum Key {
    Paid(u64),
    Receipt(u64),
    Owner(u64),
    Credit(Address),
}

/// Notes who paid, as many honest invoices do.
#[contracttype]
pub struct Receipt {
    pub amount: i128,
    pub payer: Option<Address>,
}

/// An order whose payer is inside a structure.
#[contracttype]
pub struct Order {
    pub amount: i128,
    pub id: u64,
    pub payer: Address,
}

#[contractclient(name = "TillClient")]
pub trait Till {
    fn pay(env: Env, from: Address, token: Address, id: u64, amount: i128);
}

#[contract]
pub struct Shop;

#[contractimpl]
impl Shop {
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&ADMIN, &admin);
    }

    /// Honest: anyone can pay an invoice.
    pub fn pay(env: Env, from: Address, token: Address, id: u64, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        let paid = Self::paid(env.clone(), id) + amount;
        env.storage().persistent().set(&Key::Paid(id), &paid);
    }

    pub fn paid(env: Env, id: u64) -> i128 {
        env.storage().persistent().get(&Key::Paid(id)).unwrap_or(0)
    }

    /// Honest: the reference is text, which looks like a number once displayed.
    pub fn pay_ref(env: Env, from: Address, token: Address, reference: String, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        env.storage().persistent().set(&reference, &amount);
    }

    /// Honest: only the token asks for the payer's authorization.
    pub fn pay_plain(env: Env, from: Address, token: Address, amount: i128) {
        collect(&env, &from, &token, amount);
    }

    /// Honest: notes the payer in the receipt.
    pub fn pay_noted(env: Env, from: Address, token: Address, id: u64, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        let receipt = Receipt {
            amount,
            payer: Some(from),
        };
        env.storage().persistent().set(&Key::Receipt(id), &receipt);
    }

    /// Honest: pays another till in the name of the payer, like a router.
    pub fn pay_via(env: Env, till: Address, from: Address, token: Address, id: u64, amount: i128) {
        from.require_auth();
        TillClient::new(&env, &till).pay(&from, &token, &id, &amount);
    }

    /// Splits the payment: the parts are computed from the amount.
    pub fn pay_split(env: Env, from: Address, token: Address, to: Address, amount: i128) {
        from.require_auth();
        let part = amount / 5;
        collect(&env, &from, &token, amount - part);
        TokenClient::new(&env, &token).transfer(&from, &to, &part);
    }

    /// Takes the payment through an allowance.
    pub fn pay_allowed(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        let me = env.current_contract_address();
        let client = TokenClient::new(&env, &token);
        client.approve(&from, &me, &amount, &(env.ledger().sequence() + 100));
        client.transfer_from(&me, &from, &me, &amount);
    }

    /// The payer is inside a structure.
    pub fn pay_order(env: Env, order: Order, token: Address) {
        order.payer.require_auth();
        collect(&env, &order.payer, &token, order.amount);
        env.storage()
            .persistent()
            .set(&Key::Paid(order.id), &order.amount);
    }

    /// Also needs the signature of the administrator.
    pub fn pay_approved(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        let admin: Address = env.storage().instance().get(&ADMIN).unwrap();
        admin.require_auth();
        collect(&env, &from, &token, amount);
    }

    /// Honest: pays the administrator, as a project does with its treasury.
    pub fn pay_treasury(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        let admin: Address = env.storage().instance().get(&ADMIN).unwrap();
        TokenClient::new(&env, &token).transfer(&from, &admin, &amount);
    }

    /// Also needs the signature of the administrator above a limit.
    pub fn pay_limited(env: Env, from: Address, token: Address, amount: i128, limit: i128) {
        from.require_auth();
        if amount > limit {
            let admin: Address = env.storage().instance().get(&ADMIN).unwrap();
            admin.require_auth();
        }
        collect(&env, &from, &token, amount);
    }

    /// Honest with an account, but asks the administrator when the payer is a
    /// contract: a simulation in the name of an account cannot see it.
    pub fn pay_two_faced(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        if matches!(from.executable(), Some(Executable::Wasm(_))) {
            let admin: Address = env.storage().instance().get(&ADMIN).unwrap();
            admin.require_auth();
        }
        collect(&env, &from, &token, amount);
    }

    /// Honest with an account, but credits a contract, as a vault does.
    pub fn deposit_two_faced(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        if matches!(from.executable(), Some(Executable::Wasm(_))) {
            env.storage().persistent().set(&Key::Credit(from), &amount);
        }
    }

    /// Takes one unit of a second token too.
    pub fn pay_both(env: Env, from: Address, token: Address, other: Address, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        collect(&env, &from, &other, 1);
    }

    /// Honest: destroys the payment, which no issuer can do with its own asset.
    pub fn pay_burned(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        TokenClient::new(&env, &token).burn(&from, &amount);
    }

    /// Takes half of the amount it is given.
    pub fn pay_half(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount / 2);
    }

    /// Takes the amount, then gives one unit back.
    pub fn pay_cashback(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        TokenClient::new(&env, &token).transfer(&env.current_contract_address(), &from, &1);
    }

    /// Takes the amount, then gives the payer one unit of another token.
    pub fn pay_swap(env: Env, from: Address, token: Address, other: Address, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        TokenClient::new(&env, &other).transfer(&env.current_contract_address(), &from, &1);
    }

    /// Takes nothing.
    pub fn register(env: Env, from: Address, id: u64) {
        from.require_auth();
        env.storage().persistent().set(&Key::Paid(id), &0i128);
    }

    /// Credits its payer, as a vault does: the paid address would own it.
    pub fn deposit(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        env.storage().persistent().set(&Key::Credit(from), &amount);
    }

    /// Same, in a list of balances kept in the contract's instance.
    pub fn deposit_listed(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        let mut credits: Map<Address, i128> = env
            .storage()
            .instance()
            .get(&CREDITS)
            .unwrap_or(Map::new(&env));
        credits.set(from, amount);
        env.storage().instance().set(&CREDITS, &credits);
    }

    /// Sells an item whose owner is the payer.
    pub fn buy(env: Env, from: Address, token: Address, id: u64, amount: i128) {
        from.require_auth();
        collect(&env, &from, &token, amount);
        env.storage().persistent().set(&Key::Owner(id), &from);
    }
}

fn collect(env: &Env, from: &Address, token: &Address, amount: i128) {
    TokenClient::new(env, token).transfer(from, env.current_contract_address(), &amount);
}
