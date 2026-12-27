# Demo on testnet

One command from a clean clone. It pays contracts of other teams, which know nothing about Sendrun, with ordinary transfers. Code: [`examples/`](../examples).

```bash
npm run demo
```

It needs Node 22.18+ and access to the npm registry, the testnet RPC server and friendbot. It needs no key, no wallet, no Rust and no Stellar CLI. The first run installs `sdk/`, `watcher/` and `examples/` inside the repository; nothing is installed globally. A second command started meanwhile in the same folder waits for the end of that installation.

## What it does

It makes nine throwaway accounts whose keys only live in the process, then plays four cases side by side. Payment, call and refund are real testnet transactions, and each one is printed with its link.

| Case | What it shows |
|---|---|
| Invoice overpaid, then paid again | 27 XLM sent for an invoice of 25. A stranger's account triggers the address: the invoice is paid and the 2 XLM in excess come back in the same transaction. A second payment comes back in full |
| Invoice paid too late | the date passes, then the money arrives: it goes back to the payer, and the invoice stays open |
| Invoice in USDC, triggered by the watcher | Circle's test USDC, bought on the testnet exchange. The [watcher](watcher.md) of this repository triggers the address, as a separate process with its default limits |
| Payment link of a second team | the same with another contract, whose function takes other arguments |

After each case, the demo asks the paid contract itself whether the bill is paid, and checks that nothing is left at the address.

**Result.** The last line is `PASS` or `FAIL`, and the exit code is 0 only when every case passed. The demo takes about a minute, plus the first installation (a few seconds on a fast connection). It gives up after 5 minutes, and the installation after 5 more.

**When a server fails**, the request is tried five times, and each failure names the server. A transaction whose result is unknown is looked up on the chain before another is built, so nothing is paid twice. `STELLAR_RPC_URL=https://... npm run demo` uses another testnet RPC server.

## The contracts it pays

Both are used where their teams deployed them, through functions open to anyone, for a few test XLM. Nothing of their code is copied here.

| | Inlet | OrbitPay |
|---|---|---|
| Repository | <https://github.com/nurettebayosa/inlet> | <https://github.com/GPOLNFT/orbitpay> |
| Licence, read on 2026-12-25 | [Apache-2.0](https://github.com/nurettebayosa/inlet/blob/main/LICENSE) | [MIT](https://github.com/GPOLNFT/orbitpay/blob/main/LICENSE) |
| Contract deployed by the team | factory [`CDOH2XG6FKI5WXO7Q37CWNTLZQBKLA2BALTLNK2AG7C4SP4U7JTZEOXL`](https://stellar.expert/explorer/testnet/contract/CDOH2XG6FKI5WXO7Q37CWNTLZQBKLA2BALTLNK2AG7C4SP4U7JTZEOXL) | [`CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN`](https://stellar.expert/explorer/testnet/contract/CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN) |
| SHA-256 of its code | `fe92fda5427c76bc7bf48c5ca5f589e16f6dad32c3aeea8fa56bf13d195b9a49` | `ccddcb8bedc478771ee2e873c03a5fef9e541c6221dcea9fa611a15c95be0f8f` |
| What the demo does there | our merchant opens a vault with the factory, as any Inlet user does, then writes invoices in it. Code of the vault: `a84525e57ae9139923e5c4ae68d7b47f16dbc383499f4ff31d8165833a9ddc5c` | our merchant creates a payment link |
| Function that the address calls | `pay(id, from, amount)` | `pay_muxed(payer, to_muxed, amount)` |
| Link between code and source | the team's [release v0.1.1](https://github.com/nurettebayosa/inlet/releases/tag/v0.1.1) (commit `1ca8383`) has a GitHub build attestation for both hashes | the team publishes no hash: this is the one found on chain on 2026-12-25 |

**Both teams are entries in the same hackathon as Sendrun**, Stellar Hacks: Full Orbit. Thanks to them. They did not take part in this demo, and it does not mean that they endorse Sendrun. Each run leaves small test payments in their contracts: a new Inlet vault with three invoices, two of them paid, and one paid OrbitPay link of 25 XLM titled "Sendrun demo". They count in the activity that these contracts show on testnet: do not read it as use by real customers.

**When one of them cannot be used**, the demo says so and pays our own sample contract ([`soroban/shop`](../soroban/shop/src/lib.rs)) instead. This happens when the contract is gone, when its code is not the one above any more, when it refuses the request, or when the SDK does not accept the call. The word `WARNING` then appears in the case, after the cases, and in the count of the last line. A server that is down does not lead to our sample: the demo fails and names the server. No result is ever simulated.

## Examples to open

Played on 2026-12-25 and kept in [`examples/showcase.json`](../examples/showcase.json) with the full calls, so that nothing here depends on the seven days of history of public RPC servers. The payment links open in the [web app](web.md). The accounts of these examples were thrown away.

### Invoice overpaid, then paid again

- Paid contract: invoice 1 of an Inlet vault, [`CD7NVHV7FCD2TFE7PT3BO7GYYEDKSE46FDIOZMQWO4W6XPFOWTG5ZPCU`](https://stellar.expert/explorer/testnet/contract/CD7NVHV7FCD2TFE7PT3BO7GYYEDKSE46FDIOZMQWO4W6XPFOWTG5ZPCU)
- Address: [`CAJCEQ5GLOJV7ZPWK627NEVTT7A4EG25RCER3ZVPYQF45EQTZ5GVEKY2`](https://stellar.expert/explorer/testnet/contract/CAJCEQ5GLOJV7ZPWK627NEVTT7A4EG25RCER3ZVPYQF45EQTZ5GVEKY2)
- Transactions: [payment](https://stellar.expert/explorer/testnet/tx/93d90be0df35dbcec052264b7a7659913eb949ee0bd6b3d2785503a01587b89d), [call](https://stellar.expert/explorer/testnet/tx/48059ef66edc54144488075fface14db60c892771b7feef15582912a7792f189), [second payment](https://stellar.expert/explorer/testnet/tx/cde179f36c484b949006adbfef04426dd943af64902790da767332a039f27ded), [refund](https://stellar.expert/explorer/testnet/tx/eee1888bce49cd80ee6524fe2c8efa157cd0d4ef980909c53116901b81fdd8e0)
- [Payment link](https://enzoblain.github.io/Sendrun/#call=AAAAEQAAAAEAAAAHAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAAO5rKAAAAADwAAAARvbmNlAAAAAAAAAAEAAAAPAAAABnJlZnVuZAAAAAAAEgAAAAAAAAAAKPZ-iZ-RM_BlFIWDakgc7ukWNct5e9Dt_5fZVkWXGqsAAAAPAAAABHNhbHQAAAANAAAAIGylet7KxvvXkBpyZD8VrD8VL457HXkasvhLa0pYYuQxAAAADwAAAAVzdGVwcwAAAAAAABAAAAABAAAAAQAAABEAAAABAAAABAAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAgAAAA8AAAACSXMAAAAAABAAAAABAAAAAQAAAAUAAAAAAAAAAQAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAAKAAAAAAAAAAAAAAAADuaygAAAAA8AAAAEYXV0aAAAABAAAAABAAAAAQAAABEAAAABAAAAAwAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAASAAAAAf7anr8oh6mUn3z2F3zYwQapE54o0OyyFnct67yutM3cAAAAEAAAAAEAAAACAAAADwAAAAJJcwAAAAAAEAAAAAEAAAABAAAACgAAAAAAAAAAAAAAAA7msoAAAAAPAAAABGZ1bmMAAAAPAAAACHRyYW5zZmVyAAAADwAAAAJ0bwAAAAAAEgAAAAHXkotywnA8z-r365_0701QSlWouXn8m0UOoshCtNHOYQAAAA8AAAAEZnVuYwAAAA8AAAADcGF5AAAAAA8AAAACdG8AAAAAABIAAAAB_tqevyiHqZSffPYXfNjBBqkTnijQ7LIWdy3rvK60zdwAAAAPAAAABXRva2VuAAAAAAAAEgAAAAHXkotywnA8z-r365_0701QSlWouXn8m0UOoshCtNHOYQAAAA8AAAAFdW50aWwAAAAAAAAFAAAAAGswCc0)

### Invoice paid too late

- Paid contract: invoice 2 of an Inlet vault, [`CD7NVHV7FCD2TFE7PT3BO7GYYEDKSE46FDIOZMQWO4W6XPFOWTG5ZPCU`](https://stellar.expert/explorer/testnet/contract/CD7NVHV7FCD2TFE7PT3BO7GYYEDKSE46FDIOZMQWO4W6XPFOWTG5ZPCU)
- Address: [`CD73IG4ZUD4EY2WQQTU4GTYRJTTUZILDLGJET5SVPM4IK56UFKWYA5AR`](https://stellar.expert/explorer/testnet/contract/CD73IG4ZUD4EY2WQQTU4GTYRJTTUZILDLGJET5SVPM4IK56UFKWYA5AR)
- Transactions: [payment](https://stellar.expert/explorer/testnet/tx/b8a73f7c4159b10dba203c6a225dbf81db0c37c2f3b8ec0945c666df6a53681a), [refund](https://stellar.expert/explorer/testnet/tx/6093518acc8ae1dd8060814f88408ad84d854a49b8a0703fee57f1d0e1001494)
- [Payment link](https://enzoblain.github.io/Sendrun/#call=AAAAEQAAAAEAAAAHAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAAF9eEAAAAADwAAAARvbmNlAAAAAAAAAAEAAAAPAAAABnJlZnVuZAAAAAAAEgAAAAAAAAAAhGrtIe-dAJWJQPzTLMRON46PTk35QzjaOm3Br2jiLpAAAAAPAAAABHNhbHQAAAANAAAAIPG9_c6fdG81lCZPhqF_PJnLUh7bGFsQ3teVa0e2ULzJAAAADwAAAAVzdGVwcwAAAAAAABAAAAABAAAAAQAAABEAAAABAAAABAAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAgAAAA8AAAACSXMAAAAAABAAAAABAAAAAQAAAAUAAAAAAAAAAgAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAAKAAAAAAAAAAAAAAAABfXhAAAAAA8AAAAEYXV0aAAAABAAAAABAAAAAQAAABEAAAABAAAAAwAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAASAAAAAf7anr8oh6mUn3z2F3zYwQapE54o0OyyFnct67yutM3cAAAAEAAAAAEAAAACAAAADwAAAAJJcwAAAAAAEAAAAAEAAAABAAAACgAAAAAAAAAAAAAAAAX14QAAAAAPAAAABGZ1bmMAAAAPAAAACHRyYW5zZmVyAAAADwAAAAJ0bwAAAAAAEgAAAAHXkotywnA8z-r365_0701QSlWouXn8m0UOoshCtNHOYQAAAA8AAAAEZnVuYwAAAA8AAAADcGF5AAAAAA8AAAACdG8AAAAAABIAAAAB_tqevyiHqZSffPYXfNjBBqkTnijQ7LIWdy3rvK60zdwAAAAPAAAABXRva2VuAAAAAAAAEgAAAAHXkotywnA8z-r365_0701QSlWouXn8m0UOoshCtNHOYQAAAA8AAAAFdW50aWwAAAAAAAAFAAAAAGsuuGY)

### Invoice in USDC, triggered by the watcher

- Paid contract: invoice 3 of an Inlet vault, [`CD7NVHV7FCD2TFE7PT3BO7GYYEDKSE46FDIOZMQWO4W6XPFOWTG5ZPCU`](https://stellar.expert/explorer/testnet/contract/CD7NVHV7FCD2TFE7PT3BO7GYYEDKSE46FDIOZMQWO4W6XPFOWTG5ZPCU)
- Address: [`CB6TDAHJTNKSA4NHMHKRCNTBRY653CMWADVFVJFO2P3T3PLXMUQU6YMH`](https://stellar.expert/explorer/testnet/contract/CB6TDAHJTNKSA4NHMHKRCNTBRY653CMWADVFVJFO2P3T3PLXMUQU6YMH)
- Transactions: [payment](https://stellar.expert/explorer/testnet/tx/bdf06d41be4d19060744b5a45dcb75f165a76b6cb73fe8f3b917090f107a5fae), [call](https://stellar.expert/explorer/testnet/tx/98292e100739ac2624e70ef3f38c3018064ebe6cd46bf76f43f235f223e77b43)
- [Payment link](https://enzoblain.github.io/Sendrun/#call=AAAAEQAAAAEAAAAHAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAABycOAAAAADwAAAARvbmNlAAAAAAAAAAEAAAAPAAAABnJlZnVuZAAAAAAAEgAAAAAAAAAAozSlDT8_ElEcTwBJRgL1Uw3biyNL93P0TlRomLtynq8AAAAPAAAABHNhbHQAAAANAAAAIBqey8yncEilmTzM6gdNu-ssf74-Vtfn7nHBkZz38HeqAAAADwAAAAVzdGVwcwAAAAAAABAAAAABAAAAAQAAABEAAAABAAAABAAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAgAAAA8AAAACSXMAAAAAABAAAAABAAAAAQAAAAUAAAAAAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAAKAAAAAAAAAAAAAAAAAcnDgAAAAA8AAAAEYXV0aAAAABAAAAABAAAAAQAAABEAAAABAAAAAwAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAASAAAAAf7anr8oh6mUn3z2F3zYwQapE54o0OyyFnct67yutM3cAAAAEAAAAAEAAAACAAAADwAAAAJJcwAAAAAAEAAAAAEAAAABAAAACgAAAAAAAAAAAAAAAAHJw4AAAAAPAAAABGZ1bmMAAAAPAAAACHRyYW5zZmVyAAAADwAAAAJ0bwAAAAAAEgAAAAFQRc1ewHKado_VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAAA8AAAAEZnVuYwAAAA8AAAADcGF5AAAAAA8AAAACdG8AAAAAABIAAAAB_tqevyiHqZSffPYXfNjBBqkTnijQ7LIWdy3rvK60zdwAAAAPAAAABXRva2VuAAAAAAAAEgAAAAFQRc1ewHKado_VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAAA8AAAAFdW50aWwAAAAAAAAFAAAAAGswCdc)

### Payment link of a second team

- Paid contract: payment link 100028 of OrbitPay, [`CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN`](https://stellar.expert/explorer/testnet/contract/CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN)
- Address: [`CDLJCNRSVSHOKMW7X723OTO4U2XVCBVRKA3YTHT4KLQRD5I777OXZO7A`](https://stellar.expert/explorer/testnet/contract/CDLJCNRSVSHOKMW7X723OTO4U2XVCBVRKA3YTHT4KLQRD5I777OXZO7A)
- Transactions: [payment](https://stellar.expert/explorer/testnet/tx/6cb2e8159dca54a49949aa35acd90bcce984145cff764a2c9d2c8cba4a2c3b63), [call](https://stellar.expert/explorer/testnet/tx/4a2cf33ed43f6b65de95eaa8da5dead3609c18e2244bef52fd888266672bf811)
- [Payment link](https://enzoblain.github.io/Sendrun/#call=AAAAEQAAAAEAAAAHAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAAO5rKAAAAADwAAAARvbmNlAAAAAAAAAAEAAAAPAAAABnJlZnVuZAAAAAAAEgAAAAAAAAAA8LDTg-_7JEw4zaVd_SrmYktw23_qxhtZKdHhddyGznEAAAAPAAAABHNhbHQAAAANAAAAIJEr1QhVkXO13IorsIIhnce7Cl1jnrQ7syhaOVHEDlfeAAAADwAAAAVzdGVwcwAAAAAAABAAAAABAAAAAQAAABEAAAABAAAABAAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAASAAAABQAAAAAAAYa8vQaIrJyDF_2Aan2AkOc9rYUFgRI6HEXjFr5NtAXS3AUAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAAKAAAAAAAAAAAAAAAADuaygAAAAA8AAAAEYXV0aAAAABAAAAABAAAAAQAAABEAAAABAAAAAwAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAASAAAABQAAAAAAAYa8vQaIrJyDF_2Aan2AkOc9rYUFgRI6HEXjFr5NtAXS3AUAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAAKAAAAAAAAAAAAAAAADuaygAAAAA8AAAAEZnVuYwAAAA8AAAAIdHJhbnNmZXIAAAAPAAAAAnRvAAAAAAASAAAAAdeSi3LCcDzP6vfrn_TvTVBKVai5efybRQ6iyEK00c5hAAAADwAAAARmdW5jAAAADwAAAAlwYXlfbXV4ZWQAAAAAAAAPAAAAAnRvAAAAAAASAAAAAb0GiKycgxf9gGp9gJDnPa2FBYESOhxF4xa-TbQF0twFAAAADwAAAAV0b2tlbgAAAAAAABIAAAAB15KLcsJwPM_q9-uf9O9NUEpVqLl5_JtFDqLIQrTRzmEAAAAPAAAABXVudGlsAAAAAAAABQAAAABrMAnN)

### Payment link left open, for you to pay

To try Sendrun yourself, start with **"Try it with a test account"** on the [web app](https://enzoblain.github.io/Sendrun/): it makes an address of your own, for our sample contract, and needs no wallet.

To pay the contract of another team instead, open this [payment link](https://enzoblain.github.io/Sendrun/#call=AAAAEQAAAAEAAAAHAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAAC-vCAAAAADwAAAARvbmNlAAAAAAAAAAAAAAAPAAAABnJlZnVuZAAAAAAAEgAAAAAAAAAAAzaLi8U5l11In3gGSbrjCJRivPgbyiITjkmEkT07PJMAAAAPAAAABHNhbHQAAAANAAAAIOWwRJ8my5lRDoSXcbJh3Xf5vaXYdA4vn-f_H8lUEd8mAAAADwAAAAVzdGVwcwAAAAAAABAAAAABAAAAAQAAABEAAAABAAAABAAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAASAAAABQAAAAAAAYbDvQaIrJyDF_2Aan2AkOc9rYUFgRI6HEXjFr5NtAXS3AUAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAAKAAAAAAAAAAAAAAAAAvrwgAAAAA8AAAAEYXV0aAAAABAAAAABAAAAAQAAABEAAAABAAAAAwAAAA8AAAAEYXJncwAAABAAAAABAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFUGF5ZXIAAAAAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAASAAAABQAAAAAAAYbDvQaIrJyDF_2Aan2AkOc9rYUFgRI6HEXjFr5NtAXS3AUAAAAQAAAAAQAAAAIAAAAPAAAAAklzAAAAAAAQAAAAAQAAAAEAAAAKAAAAAAAAAAAAAAAAAvrwgAAAAA8AAAAEZnVuYwAAAA8AAAAIdHJhbnNmZXIAAAAPAAAAAnRvAAAAAAASAAAAAdeSi3LCcDzP6vfrn_TvTVBKVai5efybRQ6iyEK00c5hAAAADwAAAARmdW5jAAAADwAAAAlwYXlfbXV4ZWQAAAAAAAAPAAAAAnRvAAAAAAASAAAAAb0GiKycgxf9gGp9gJDnPa2FBYESOhxF4xa-TbQF0twFAAAADwAAAAV0b2tlbgAAAAAAABIAAAAB15KLcsJwPM_q9-uf9O9NUEpVqLl5_JtFDqLIQrTRzmEAAAAPAAAABXVudGlsAAAAAAAABQAAAABtCVnj) of 5 XLM.

- Paid contract: payment link 100035 of OrbitPay, [`CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN`](https://stellar.expert/explorer/testnet/contract/CC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAK5PN). It can be paid any number of times.
- **Nobody can use it up.** The address is permanent, until 2027-12-20: each time it holds 5 XLM, anyone with this link can trigger the call again.
- **Refunds.** The page asks where a refund should go, then shows an address for the same call that only you can empty. The refund address written in the link belongs to an account that was thrown away: money sent in excess to the address of the link itself waits for the next payment, or is lost after the end date.
- **After the call, the page says "Call made"**, with the transaction, and that the address is ready for another payment. If someone used the link in the last 14 hours, you see their call first: the question about your refund comes below.

You can also start from the form: choose "My own contract", the contract above, the function `pay_muxed`, and for `to_muxed` "Another value", `WC6QNCFMTSBRP7MANJ6YBEHHHWWYKBMBCI5BYRPDC27E3NAF2LOAKAAAAAAAAAMGYMKSC`: this is the contract with the number 100035. Played on 2026-12-25: [payment](https://stellar.expert/explorer/testnet/tx/4a20adc9cb678a419bf02a72ef408f615f72348de8c776139f0c1116a3fc5827), [call](https://stellar.expert/explorer/testnet/tx/6da00ee3c7df9338f17a2c7fe38d86d15fb107c2b6dca281cbb28207e4284bdd).

[`examples/calls.txt`](../examples/calls.txt) holds the same links, for the [watcher](watcher.md). It needs `WATCHER_SECRET_KEY`, the key of a funded testnet account ([how](watcher.md#run-it)):

```bash
cd watcher
npm run setup
npm start -- --once --since 0 --calls ../examples/calls.txt
```

It reads the five addresses, triggers those that hold a payment, then stops with code 0. Usually none does: the last line then says "0 XLM of fees in the last 24 h, 5 addresses still followed".

`npm run demo -- --save` plays everything again and replaces both files; the links above must then be updated, which a test checks. How long the network keeps these contracts: [testnet.md](testnet.md).

## Pay from another chain

Played twice, on 2026-12-27, with 1 USDC each time, from Arc Testnet to Stellar testnet. It is a script: the web page does not do it, and no wallet was used. Our own merchant opened the vaults and the invoices.

**In one go:**

- Paid contract: invoice 1 of an Inlet vault, [`CAUMEPHRCBQVRXKFUEEUY3MV6BGNGSH4PJP27M7L2MPIOZK5FU2MTQW6`](https://stellar.expert/explorer/testnet/contract/CAUMEPHRCBQVRXKFUEEUY3MV6BGNGSH4PJP27M7L2MPIOZK5FU2MTQW6). It answered "Paid" after the call
- Address: [`CA5MRY6WLM2YPNBLOXKP2435PPNJHAEDEDDFK77JIEVAL6NOHTYX2MZU`](https://stellar.expert/explorer/testnet/contract/CA5MRY6WLM2YPNBLOXKP2435PPNJHAEDEDDFK77JIEVAL6NOHTYX2MZU)
- On Arc: [approval of 1 USDC](https://explorer.testnet.arc.io/tx/0xe1e81afb67d989f733b0c6e4f85c8b8887372fbfd8fa1262160c1c1c8f69be9d), [burn](https://explorer.testnet.arc.io/tx/0x6051c28c61dee7a71430193f96f8fdd308dff638a02b5d840ee1673cb9b32cf7)
- On Stellar: [1 USDC brought to the address, where nothing was deployed yet](https://stellar.expert/explorer/testnet/tx/c71ef6ff40ac6bb4abb819f58d722c0af896ee3873e7740038d1b424bd85955e), [call](https://stellar.expert/explorer/testnet/tx/288515b5724d533edc94df1f7fc826bf1269b2eeb7e24f198647bdfe602a1965), from two other accounts

It took 53 s, of which about 6 s for Circle's signature: one measure, not a promise. Circle took no fee. `--resume` was then played on the finished payment, and paid nothing again.

**Stopped halfway:** the process was killed right after the burn, then `--resume` finished the payment in 20 s, without the key and without burning again.

- Paid contract: invoice 1 of another Inlet vault, [`CCDYAZVTVFOPW2Z2OBTMIN6ZELPKJTYLRBKLLICQGUTO32USJR3EE4CA`](https://stellar.expert/explorer/testnet/contract/CCDYAZVTVFOPW2Z2OBTMIN6ZELPKJTYLRBKLLICQGUTO32USJR3EE4CA). It answers "Paid"
- Address: [`CBE36622REBWTSO5TTR6ZNRWPJDTCUL2QE7W27AEFK2SLN2GMJM6HMAL`](https://stellar.expert/explorer/testnet/contract/CBE36622REBWTSO5TTR6ZNRWPJDTCUL2QE7W27AEFK2SLN2GMJM6HMAL)
- [Burn on Arc](https://explorer.testnet.arc.io/tx/0x88cee6d8d2e0959a64efecf25e0db5d5213bfb90e7502ab72d74ff12353b6c6f), [1 USDC brought to the address](https://stellar.expert/explorer/testnet/tx/d95354f267cd371828295981f686d8926648e54ff85d06b11cc4e19866696cef), [call](https://stellar.expert/explorer/testnet/tx/ab97cd1d3043eab652e253430b270e6c4bd3c641f804d611223409db4d5d040c)

```bash
npm run demo:cctp                                  # 1 USDC
npm run demo:cctp -- --amount 2.5 --refund G...    # another amount, your own refund address
npm run demo:cctp -- --resume 0x...                # finishes a payment already burned
```

It creates an invoice of Inlet in USDC and gets its Sendrun address, burns USDC on Arc Testnet with [Circle's CCTP](https://developers.circle.com/cctp/references/stellar), waits for Circle's signature, has Circle's forwarder pay the address, then a stranger's account triggers it. **It relies on Circle**, for the signature and for the forwarder contract, which Circle can pause or change, and on someone to call that forwarder: here the script does it, and anyone else could. `npm run demo` does not use any of this.

It needs `ARC_PRIVATE_KEY`, in the environment or in a `.env` file at the root (see [`.env.example`](../.env.example)): an account made for this, holding only test USDC from the [Circle faucet](https://faucet.circle.com). USDC also pays the fees on Arc. `--resume` needs no key.

**Before the burn**, it stops if the chain, a CCTP domain, a contract of Circle, the balance or the fee is not the expected one. A wrong recipient would lock the money for ever: the forwarder is both `mintRecipient` and `destinationCaller`, and the whole transaction is decoded and compared before it is signed. Only the exact amount is approved.

**The exact amount arrives, or nothing is sent.** A payment short of the amount does not run the call. The burn allows a fee of 0 and waits for a final block, for which Circle asked nothing on this route on 2026-12-27. CCTP counts 6 decimals and Stellar 7, so an amount with a seventh decimal is refused.

**If it stops after the burn**, do not pay again: run the `--resume` command, printed before the burn is sent. The whole call travels in the burn, after the address in the hook data. So the burn publishes the call on Arc: anyone who reads it there can finish the payment and trigger the address. The hash is enough to rebuild the call and its address, and each step already done is skipped. Each run writes its own invoice and burns at most once for it; starting again without `--resume` pays another invoice. After 30 days, a trigger sends the money to the refund address instead: `--resume` then says so, and does it.

**Limit: refunds stay on Stellar.** The refund address must be a Stellar one that can hold USDC: an account (`G...`) with a USDC trustline, or a contract (`C...`). A payer who only has an EVM wallet has none, and cannot be refunded on the chain they paid from. Without `--refund`, the command uses a throwaway account: a refund would be lost.

## Tests

In `examples/`: `npm run setup`, then `npm run check` and `npm test`. They need no network: exit code, time limit, replacement by our sample, failing servers, and the examples above against the SDK. The demo itself is not in the CI, which must not depend on testnet.
