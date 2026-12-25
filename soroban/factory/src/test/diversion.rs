//! The money cannot be diverted, and the limit of that protection.
use super::*;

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
