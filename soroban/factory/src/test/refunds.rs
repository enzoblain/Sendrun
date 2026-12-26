//! Money that does not run the call goes back to the refund address.
use super::*;

#[test]
fn a_partial_payment_can_be_taken_back_by_the_refund_address() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 10);
    assert_eq!(w.take(&call, &w.token), Ok(10));
    assert_eq!((w.balance(&w.payer), w.balance(&at)), (1_000, 0));
    assert_eq!(w.take(&call, &w.token), Err(Ok(Error::NothingReceived)));
}

#[test]
fn the_refund_address_can_take_back_what_can_no_longer_run() {
    let w = world();
    // More of another token than the amount of the call.
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    let other = w
        .env
        .register_stellar_asset_contract_v2(Address::generate(&w.env))
        .address();
    w.mint(&other, &at, 30);
    assert_eq!(w.take(&call, &other), Ok(30));
    // A second full payment, once the call was made.
    w.send(&at, 25);
    w.factory.run(&call);
    w.send(&at, 25);
    assert_eq!(w.take(&call, &w.token), Ok(25));
    // A full payment after the date.
    let late = w.invoice(43);
    w.send(&w.factory.address(&late), 25);
    w.env.ledger().set_timestamp(UNTIL);
    assert_eq!(w.take(&late, &w.token), Err(Ok(Error::ReadyToRun)));
    w.env.ledger().set_timestamp(UNTIL + 1);
    assert_eq!(w.take(&late, &w.token), Ok(25));
    assert_eq!(w.balance(&w.payer), 975);
}

#[test]
fn after_the_date_anyone_can_trigger_the_refund() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    // Even a partial payment, and even if the payment came in time.
    w.send(&at, 10);
    w.env.ledger().set_timestamp(UNTIL + 1);
    assert_eq!(w.status(&call), Status::Expired);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    w.send(&at, 25);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!((w.till().paid(&42), w.balance(&w.payer)), (0, 1_000));
}

#[test]
fn a_late_refund_and_a_take_publish_what_was_sent_back() {
    let w = world();
    let other = w
        .env
        .register_stellar_asset_contract_v2(Address::generate(&w.env))
        .address();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.mint(&other, &at, 7);
    // Read before anything else: a new invocation forgets the events.
    w.factory.mock_all_auths().take(&call, &other);
    w.said(&at, &[(w.refunded(&w.payer, &other), 7)]);
    w.env.set_auths(&[]);

    w.send(&at, 10);
    w.env.ledger().set_timestamp(UNTIL + 1);
    w.factory.run(&call);
    w.said(&at, &[(w.refunded(&w.payer, &w.token), 10)]);
}

#[test]
fn a_failing_call_keeps_the_money_however_often_it_is_tried() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 25);
    w.till().cancel(&42);
    for _ in 0..4 {
        assert!(w.factory.try_run(&call).is_err());
        assert_eq!(w.balance(&at), 25);
    }
    w.env.ledger().set_timestamp(UNTIL + 1);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!((w.balance(&w.payer), w.balance(&at)), (1_000, 0));
}

#[test]
fn another_token_sent_by_mistake_can_be_taken_back() {
    let w = world();
    let other = w
        .env
        .register_stellar_asset_contract_v2(Address::generate(&w.env))
        .address();
    let call = w.invoice(42);
    w.mint(&other, &w.factory.address(&call), 7);
    assert!(w.factory.try_take(&call, &other).is_err());
    assert_eq!(w.take(&call, &other), Ok(7));
    assert_eq!(TokenClient::new(&w.env, &other).balance(&w.payer), 7);
}

/// Whoever computes the address elsewhere and skips the checks loses nothing.
#[test]
fn money_sent_to_a_malformed_call_is_refunded_after_the_date() {
    let w = world();
    let mut call = w.once(vec![&w.env]);
    // With nothing announced and nothing spent, the amounts do match.
    for amount in [25, 0] {
        call.amount = amount;
        let at = w
            .env
            .as_contract(&w.factory.address, || crate::derive(&w.env, &call).1);
        w.send(&at, 25);
        assert_eq!(w.refused(&call), Ok(Error::WrongSpend));
    }
    w.env.ledger().set_timestamp(UNTIL + 1);
    for amount in [25, 0] {
        call.amount = amount;
        assert_eq!(w.factory.run(&call), Outcome::Refunded);
    }
    assert_eq!(w.balance(&w.payer), 1_000);
}
