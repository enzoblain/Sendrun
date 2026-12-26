//! What is asked before paying: the address, the announcement and the state.
use super::*;
use soroban_sdk::xdr::ToXdr;

/// The error given by every entry point used before paying.
fn rejected(w: &World, call: &Call) -> Error {
    let error = w.factory.try_address(call).unwrap_err().unwrap();
    assert_eq!(w.factory.try_announce(call).unwrap_err(), Ok(error));
    assert_eq!(w.factory.try_state(call).unwrap_err(), Ok(error));
    error
}

#[test]
fn malformed_calls_get_no_address() {
    let w = world();
    let env = &w.env;

    let empty = w.once(vec![env]);
    assert_eq!(rejected(&w, &empty), Error::NoStep);

    for amount in [0, -1] {
        let mut call = w.invoice(42);
        call.amount = amount;
        assert_eq!(rejected(&w, &call), Error::BadAmount);
    }

    for open in [
        Arg::All,
        Arg::Held(w.token.clone()),
        Arg::List(vec![env, Arg::All]),
    ] {
        let call = w.once(vec![env, w.pay_step(42, open.clone())]);
        assert_eq!(rejected(&w, &call), Error::OpenAmount);
        // Hidden in the authorization only.
        let mut step = w.pay_step(42, open);
        step.args = vec![env];
        assert_eq!(rejected(&w, &w.once(vec![env, step])), Error::OpenAmount);
    }

    for value in [vec![env], vec![env, 1u32.into(), 2u32.into()]] {
        let call = w.once(vec![env, w.pay_step(42, Arg::Is(value))]);
        assert_eq!(rejected(&w, &call), Error::BadValue);
    }

    let long = Bytes::from_array(env, &[0; 4_096]);
    let call = w.once(vec![env, w.pay_step(42, w.is(long))]);
    assert_eq!(rejected(&w, &call), Error::TooLarge);
}

/// Whoever computes the address elsewhere counts the same bytes.
#[test]
fn a_call_of_exactly_the_largest_size_gets_an_address() {
    let w = world();
    let env = &w.env;
    let filled = |size: u32| {
        let mut filler = Bytes::new(env);
        (0..size).for_each(|_| filler.push_back(0));
        let mut step = w.pay_step(42, w.is(filler));
        step.auth = vec![env];
        w.once(vec![env, step])
    };
    let size = 4_096 - filled(0).to_xdr(env).len();
    assert_eq!(filled(size).to_xdr(env).len(), 4_096);
    w.factory.address(&filled(size));
    assert_eq!(rejected(&w, &filled(size + 1)), Error::TooLarge);
}

#[test]
fn only_calls_with_a_sensible_date_are_announced() {
    let w = world();
    let mut call = w.invoice(42);
    call.until = NOW;
    assert_eq!(w.factory.try_announce(&call), Err(Ok(Error::Expired)));
    // The address is still given, to find a late refund.
    w.factory.address(&call);
    call.until = NOW + 1;
    assert_eq!(w.factory.announce(&call), w.factory.address(&call));
}

/// Otherwise a full payment whose call always fails could never come back:
/// `run` fails, and `take` answers `ReadyToRun`.
#[test]
fn a_one_time_call_too_far_away_gets_no_address() {
    let w = world();
    let mut call = w.invoice(42);
    for until in [u64::MAX, NOW + crate::MAX_LIFE + 1] {
        call.until = until;
        assert_eq!(rejected(&w, &call), Error::TooFar);
    }

    // The furthest date accepted: the money does come back.
    call.until = NOW + crate::MAX_LIFE;
    let at = w.factory.announce(&call);
    w.till().cancel(&42);
    w.send(&at, 25);
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!(w.take(&call, &w.token), Err(Ok(Error::ReadyToRun)));
    w.env.ledger().set_timestamp(call.until + 1);
    assert_eq!(w.factory.address(&call), at);
    assert_eq!(w.factory.run(&call), Outcome::Refunded);
    assert_eq!(w.balance(&w.payer), 1_000);
}

#[test]
fn announcing_publishes_the_whole_call() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.announce(&call);
    let opened = Opened {
        at,
        target: w.till.clone(),
        token: w.token.clone(),
        call,
    };
    assert_eq!(
        w.env.events().all(),
        std::vec![opened.to_xdr(&w.env, &w.factory.address)]
    );
}

#[test]
fn the_state_tells_whether_to_pay() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    let expect = |status, balance| {
        let at = at.clone();
        assert_eq!(
            w.factory.state(&call),
            State {
                at,
                status,
                balance
            }
        );
    };
    expect(Status::Open, 0);
    w.send(&at, 10);
    expect(Status::Open, 10);
    w.send(&at, 15);
    expect(Status::Ready, 25);
    w.factory.run(&call);
    expect(Status::Done, 0);
    // A call that was made stays "done" after the date.
    w.env.ledger().set_timestamp(UNTIL + 1);
    expect(Status::Done, 0);
    assert_eq!(w.status(&w.invoice(43)), Status::Expired);
}

#[test]
fn the_state_changes_after_the_last_second_and_not_before() {
    let w = world();
    let (empty, paid) = (w.invoice(42), w.invoice(43));
    w.send(&w.factory.address(&paid), 25);
    w.env.ledger().set_timestamp(UNTIL);
    assert_eq!(w.status(&empty), Status::Open);
    assert_eq!(w.status(&paid), Status::Ready);
    w.env.ledger().set_timestamp(UNTIL + 1);
    assert_eq!(w.status(&empty), Status::Expired);
    assert_eq!(w.status(&paid), Status::Expired);
}
