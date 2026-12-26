//! Permanent addresses, which can run again whenever their balance reaches the amount.
use super::*;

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
