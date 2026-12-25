//! Who has to sign, for the steps and for taking money back.
use super::*;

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
