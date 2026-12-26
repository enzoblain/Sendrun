//! A payment runs the call: what arrives, what the steps spend and what is
//! left over.
use super::*;

#[test]
fn a_transfer_pays_the_invoice_without_any_signature() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 25);
    assert_eq!(w.till().paid(&42), 0);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!((w.till().paid(&42), w.balance(&at)), (25, 0));
}

#[test]
fn shares_obtained_by_a_step_are_handed_to_the_beneficiary() {
    let w = world();
    let env = &w.env;
    let shares = env
        .register_stellar_asset_contract_v2(Address::generate(env))
        .address();
    let ana = Address::generate(env);
    let mut call = w.invoice(42);
    call.steps.push_back(Step {
        to: shares.clone(),
        func: symbol_short!("transfer"),
        args: vec![
            env,
            Arg::Payer,
            w.is(ana.clone()),
            Arg::Held(shares.clone()),
        ],
        auth: vec![env],
    });
    let at = w.factory.address(&call);
    w.mint(&shares, &at, 9);
    w.send(&at, 25);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    let shares = TokenClient::new(env, &shares);
    assert_eq!((shares.balance(&ana), shares.balance(&at)), (9, 0));
}

#[test]
fn a_partial_payment_is_refused_then_completed() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    assert_eq!(w.refused(&call), Ok(Error::NothingReceived));
    w.send(&at, 24);
    assert_eq!(w.refused(&call), Ok(Error::NotEnough));
    assert_eq!((w.till().paid(&42), w.balance(&at)), (0, 24));
    w.send(&at, 1);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!(w.till().paid(&42), 25);
}

#[test]
fn a_nickname_named_like_a_placeholder_stays_a_nickname() {
    let w = world();
    let env = &w.env;
    for name in ["_ALL", "All", "Payer"] {
        let name = Symbol::new(env, name);
        let middle = vec![env, w.is(w.token.clone()), w.is(name.clone())];
        let call = w.once(vec![env, w.step("named", middle, w.is(25i128))]);
        w.send(&w.factory.address(&call), 25);
        assert_eq!(w.factory.run(&call), Outcome::Ran);
        assert_eq!(w.till().got(&name), 25);
    }
}

#[test]
fn identical_orders_with_different_salts_are_both_paid() {
    let w = world();
    let first = w.invoice(42);
    let mut second = first.clone();
    second.salt = BytesN::from_array(&w.env, &[1; 32]);
    for call in [&first, &second] {
        w.send(&w.factory.address(call), 25);
    }
    for call in [&first, &second] {
        assert_eq!(w.factory.run(call), Outcome::Ran);
    }
    assert_eq!(w.till().paid(&42), 50);
}

#[test]
fn an_overpayment_is_refunded_by_the_same_trigger() {
    let w = world();
    let call = w.invoice(42);
    let at = w.factory.address(&call);
    w.send(&at, 30);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!((w.till().paid(&42), w.balance(&at)), (25, 0));
    assert_eq!(w.balance(&w.payer), 975);
}

#[test]
fn a_run_publishes_what_it_spent_then_what_it_refunded() {
    let w = world();
    for (id, sent) in [(42, 25), (43, 30)] {
        let call = w.invoice(id);
        let at = w.factory.address(&call);
        w.send(&at, sent);
        w.factory.run(&call);
        let mut events = std::vec![(w.ran(), 25)];
        if sent > 25 {
            events.push((w.refunded(&w.payer, &w.token), sent - 25));
        }
        w.said(&at, &events);
    }
}

#[test]
fn an_overpayment_that_cannot_be_refunded_does_not_block_the_call() {
    let w = world();
    // An account that never opened a trustline for this token.
    let mut call = w.invoice(42);
    call.refund = Address::from_str(
        &w.env,
        "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
    );
    let at = w.factory.address(&call);
    w.send(&at, 26);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
    assert_eq!((w.till().paid(&42), w.balance(&at)), (25, 1));
    // The rest waits for the trustline; nobody else can have it.
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!(w.balance(&at), 1);
}

#[test]
fn the_call_still_runs_at_the_last_second() {
    let w = world();
    let call = w.invoice(42);
    w.send(&w.factory.address(&call), 25);
    w.env.ledger().set_timestamp(UNTIL);
    assert_eq!(w.factory.run(&call), Outcome::Ran);
}

#[test]
fn several_steps_all_happen_or_none_does() {
    let w = world();
    let mut call = w.invoice(42);
    call.steps.push_back(w.pay_step(43, w.is(25i128)));
    call.amount = 50;
    let at = w.factory.address(&call);
    w.send(&at, 50);
    w.till().cancel(&43);
    assert!(w.factory.try_run(&call).is_err());
    assert_eq!((w.till().paid(&42), w.balance(&at)), (0, 50));
}

#[test]
fn a_one_time_call_must_spend_exactly_its_amount() {
    let w = world();
    for announced in [1i128, 24, 26] {
        let mut call = w.invoice(42);
        call.amount = announced;
        let at = w.factory.address(&call);
        w.send(&at, 100);
        assert_eq!(w.refused(&call), Ok(Error::WrongSpend));
        assert_eq!((w.till().paid(&42), w.balance(&at)), (0, 100));
    }
}
