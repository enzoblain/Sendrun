//! Checks the address vectors shared with the TypeScript SDK.
extern crate std;
use crate::{Factory, FactoryClient};
use sendrun_call::Call;
use serde_json::Value;
use soroban_sdk::{
    testutils::{Ledger as _, Register as _},
    xdr::{Limits, ReadXdr, ScVal},
    Address, Bytes, BytesN, Env, TryFromVal,
};
use std::string::ToString;

#[test]
fn addresses_match_the_shared_vectors() {
    let file: Value =
        serde_json::from_str(include_str!("../../../contracts/addresses.json")).unwrap();
    let text = |value: &Value| value.as_str().unwrap().to_string();

    let env = Env::default();
    let passphrase = text(&file["network_passphrase"]);
    let network = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, passphrase.as_bytes()));
    env.ledger().set_network_id(network.to_array());
    // A few days before the date of the vectors, 2027-01-01.
    env.ledger().set_timestamp(1_798_200_000);
    let factory = Address::from_str(&env, &text(&file["factory"]));
    let no_code = BytesN::from_array(&env, &[0; 32]);
    Factory.register(&env, Some(&factory), (no_code,));
    let client = FactoryClient::new(&env, &factory);

    let vectors = file["vectors"].as_array().unwrap();
    assert!(!vectors.is_empty());
    for vector in vectors {
        let name = text(&vector["name"]);
        let encoded = ScVal::from_xdr_base64(text(&vector["call_xdr"]), Limits::none()).unwrap();
        let readable: ScVal = serde_json::from_value(vector["call"].clone()).unwrap();
        assert_eq!(readable, encoded, "{name}");

        let call = Call::try_from_val(&env, &encoded).unwrap();
        assert_eq!(
            client.address(&call).to_string().to_string(),
            text(&vector["address"]),
            "{name}"
        );
        let hash = env.as_contract(&factory, || crate::derive(&env, &call).0);
        let hash: std::string::String = hash
            .to_array()
            .iter()
            .map(|byte| std::format!("{byte:02x}"))
            .collect();
        assert_eq!(hash, text(&vector["call_hash"]), "{name}");
    }
}
