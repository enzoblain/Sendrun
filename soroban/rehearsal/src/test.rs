//! The rehearsal against the built factory and relay: run
//! `stellar contract build` first.
extern crate std;
use crate::{Rehearsal, RehearsalClient};
use sendrun_call::{Arg, Call, Outcome, Step, Sub};
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Bytes, BytesN, Env, IntoVal, Val,
};

mod factory {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/sendrun_factory.wasm");
}
const RELAY_WASM: &[u8] = include_bytes!("../../target/wasm32v1-none/release/sendrun_relay.wasm");

/// Takes payments up to 25.
#[contract]
pub struct Till;

#[contractimpl]
impl Till {
    pub fn pay(env: Env, from: Address, token: Address, amount: i128) {
        from.require_auth();
        assert!(amount <= 25, "too much");
        TokenClient::new(&env, &token).transfer(&from, env.current_contract_address(), &amount);
    }
}

#[test]
fn it_pays_then_runs_and_undoes_everything_if_the_target_fails() {
    let env = Env::default();
    env.ledger().set_timestamp(1_000);
    let code = env
        .deployer()
        .upload_contract_wasm(Bytes::from_slice(&env, RELAY_WASM));
    let factory = env.register(factory::WASM, (code,));
    let till = env.register(Till, ());
    let funder = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    // The payment is signed inside `play`, not at its root.
    env.mock_all_auths_allowing_non_root_auth();
    StellarAssetClient::new(&env, &token).mint(&funder, &100);

    let is = |value: Val| Arg::Is(vec![&env, value]);
    let call = |amount: i128| Call {
        token: token.clone(),
        amount,
        steps: vec![
            &env,
            Step {
                to: till.clone(),
                func: symbol_short!("pay"),
                args: vec![
                    &env,
                    Arg::Payer,
                    is(token.to_val()),
                    is(amount.into_val(&env)),
                ],
                auth: vec![
                    &env,
                    Sub {
                        to: token.clone(),
                        func: symbol_short!("transfer"),
                        args: vec![
                            &env,
                            Arg::Payer,
                            is(till.to_val()),
                            is(amount.into_val(&env)),
                        ],
                    },
                ],
            },
        ],
        once: true,
        until: 2_000,
        refund: funder.clone(),
        salt: BytesN::from_array(&env, &[0; 32]),
    };
    let address = |call: &Call| -> Address {
        env.invoke_contract(
            &factory,
            &symbol_short!("address"),
            vec![&env, call.into_val(&env)],
        )
    };
    let balances = || [&funder, &till].map(|of| TokenClient::new(&env, &token).balance(of));
    let rehearsal = RehearsalClient::new(&env, &env.register(Rehearsal, ()));

    let honest = call(25);
    let at = address(&honest);
    assert_eq!(
        rehearsal.play(&factory, &honest, &at, &funder, &25),
        Outcome::Ran
    );
    // The funder signs for the payment, and nobody for anything else.
    let transfer = AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            token.clone(),
            symbol_short!("transfer"),
            (&funder, &at, 25i128).into_val(&env),
        )),
        sub_invocations: std::vec![],
    };
    assert_eq!(env.auths(), std::vec![(funder.clone(), transfer)]);
    assert_eq!(balances(), [75, 25]);

    let failing = call(26);
    let at = address(&failing);
    assert!(rehearsal
        .try_play(&factory, &failing, &at, &funder, &26)
        .is_err());
    assert_eq!(balances(), [75, 25]);
    assert!(at.executable().is_none());
}
