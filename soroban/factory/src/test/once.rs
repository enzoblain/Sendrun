//! A call made once stays made, whatever arrives later and however long the
//! money waits.
use super::*;

#[test]
fn a_target_cannot_trigger_the_same_call_again_from_inside() {
    let w = world();
    let call = w.simple("again");
    let at = w.factory.address(&call);
    w.send(&at, 50);
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!((w.balance(&at), w.balance(&w.till)), (50, 0));
}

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
