# Comparison with similar projects

Read in their code on 2026-12-25, at the commits linked below. These projects move fast: a later version may differ. If something here is wrong or unfair, please open an issue.

## Closest on Stellar

### Memoless

[Eras256/memoless](https://github.com/Eras256/memoless), an entry of the same hackathon. The closest one we found.

- **In common.** The address is derived from a hash of the invoice, can be paid before its contract exists, and [anyone can collect](https://github.com/Eras256/memoless/blob/2cb406c4bee0cef893a3f56d87a06390ec879310/contracts/invoice/src/lib.rs#L51-L71). The factory has [no administrator](https://github.com/Eras256/memoless/blob/2cb406c4bee0cef893a3f56d87a06390ec879310/contracts/factory/src/lib.rs#L56-L80).
- **Differs.** The [terms](https://github.com/Eras256/memoless/blob/2cb406c4bee0cef893a3f56d87a06390ec879310/contracts/terms/src/lib.rs#L12-L23) hold an amount, a payee and a token: the money can only be sent to the payee, and no contract is called. The due date is informational, and [there is no refund](https://github.com/Eras256/memoless/blob/2cb406c4bee0cef893a3f56d87a06390ec879310/README.md#L343).
- **Better.** It [paid and collected an invoice on mainnet](https://github.com/Eras256/memoless/blob/2cb406c4bee0cef893a3f56d87a06390ec879310/README.md#L21), hashes the readable invoice so that an edited one is detected, and collects any token sent by mistake.

### Kite

[Kite-01/stellar-contracts](https://github.com/Kite-01/stellar-contracts).

- **In common.** The address is derived from the payment's terms and can be paid before anything is deployed. After the expiry, [anyone can trigger the refund](https://github.com/Kite-01/stellar-contracts/blob/7e752305c5904a59ebf7e15f4437512ce891536d/contracts/factory/src/lib.rs#L188-L199).
- **Differs.** [Settling needs an operator](https://github.com/Kite-01/stellar-contracts/blob/7e752305c5904a59ebf7e15f4437512ce891536d/contracts/factory/src/lib.rs#L175-L186), and an [administrator can upgrade the factory](https://github.com/Kite-01/stellar-contracts/blob/7e752305c5904a59ebf7e15f4437512ce891536d/contracts/factory/src/lib.rs#L242-L246). The money goes to a merchant, directly, through a swap or through Circle's CCTP: [its payment contract](https://github.com/Kite-01/stellar-contracts/blob/7e752305c5904a59ebf7e15f4437512ce891536d/contracts/kite/src/lib.rs) makes no other call.
- **Better.** [Swaps](https://github.com/Kite-01/stellar-contracts/blob/7e752305c5904a59ebf7e15f4437512ce891536d/contracts/kite/src/lib.rs#L150) and [payouts on other chains](https://github.com/Kite-01/stellar-contracts/blob/7e752305c5904a59ebf7e15f4437512ce891536d/contracts/kite/src/lib.rs#L185), and refunds to muxed accounts, which can reach an exchange.

### Hindsight

[codeswithroh/hindsight](https://github.com/codeswithroh/hindsight). The closest promise: a contract acts on a payment without a trusted key.

- **How.** A contract checks the validators' signatures on the ledger that holds the payment. In its example, [anyone can settle an invoice](https://github.com/codeswithroh/hindsight/blob/b9be9f2738b575e2e03c937fe047157ded5a466e/contracts/checkout/src/lib.rs#L157-L166) with that proof.
- **Differs.** The contract that acts has to be written for these proofs; the money itself can go to a classic account. A payment can be proven [2 to 6 minutes after it lands](https://github.com/codeswithroh/hindsight/blob/b9be9f2738b575e2e03c937fe047157ded5a466e/README.md#L228).
- **Better.** It works with classic payments and memos, which Sendrun cannot receive. A payment without its memo can be [rescued by its sender](https://github.com/codeswithroh/hindsight/blob/b9be9f2738b575e2e03c937fe047157ded5a466e/contracts/checkout/src/lib.rs#L168-L172).

### Gloam

[gloamlabs/gloam-stellar](https://github.com/gloamlabs/gloam-stellar), its exits to other chains.

- **In common.** The address is [a hash of the terms](https://github.com/gloamlabs/gloam-stellar/blob/3807c60ff33b4aaf8416287b3cefa7c3492f1a8d/contracts/gloam-exit-factory/src/lib.rs#L83-L92), payable before anything is deployed. [Anyone can send](https://github.com/gloamlabs/gloam-stellar/blob/3807c60ff33b4aaf8416287b3cefa7c3492f1a8d/contracts/gloam-exit-factory/src/lib.rs#L118-L130) what it holds, and there is [no owner and no upgrade](https://github.com/gloamlabs/gloam-stellar/blob/3807c60ff33b4aaf8416287b3cefa7c3492f1a8d/contracts/gloam-exit-factory/src/lib.rs#L14-L15). It calls a contract it does not control, Circle's CCTP.
- **Differs.** That call is always the same one, and there is no refund.
- **Better.** The money leaves for another chain. An address can be used again without a refund address that could empty it.

### Stello

[sayweer/stello](https://github.com/sayweer/stello): a bank transfer becomes a contract call.

- **In common.** A payer who knows nothing about contracts ends up calling one.
- **Differs.** A [relayer's signature](https://github.com/sayweer/stello/blob/3812bd1dc8a38876786fb09bd8cdd222fcafc2b5/contracts/router/src/lib.rs#L198-L209) is needed for each call, and the target has to [implement `on_deposit`](https://github.com/sayweer/stello/blob/3812bd1dc8a38876786fb09bd8cdd222fcafc2b5/contracts/router/src/lib.rs#L242-L246).
- **Better.** It starts from a bank transfer, where Sendrun needs a Stellar wallet.

## Tagged addresses

Protocol 30 lets a transfer carry a number next to a contract address ([CAP-0084](https://github.com/stellar/stellar-protocol/blob/1ae39233055a0fb94bb737650a39ede8d77d924c/core/cap-0084.md)). The number costs nothing and no contract is deployed per address, although a project may still register each one on chain. This is better than Sendrun when one party can be trusted to read the numbers. The number is only in the event of the transfer, so the contract does not see it.

- **Doorbell** ([Xclusivkhodes/doorbell](https://github.com/Xclusivkhodes/doorbell)): one address per customer. A plain transfer is credited by a [keeper of its list](https://github.com/Xclusivkhodes/doorbell/blob/499f010deba9d4b27681b33de45354904a2b100d/contracts/vault/src/lib.rs#L345-L350), then a [rule chosen from four](https://github.com/Xclusivkhodes/doorbell/blob/499f010deba9d4b27681b33de45354904a2b100d/contracts/vault/src/types.rs#L57-L62) is applied. A payer who calls the contract [needs no keeper](https://github.com/Xclusivkhodes/doorbell/blob/499f010deba9d4b27681b33de45354904a2b100d/contracts/vault/src/lib.rs#L305-L313). Better: no contract to deploy per address, and a [keeper hosted on a schedule](https://github.com/Xclusivkhodes/doorbell/blob/499f010deba9d4b27681b33de45354904a2b100d/.github/workflows/keeper.yml#L9-L12).
- **Inlet** ([nurettebayosa/inlet](https://github.com/nurettebayosa/inlet)): invoices in a merchant's vault. [Anyone can pay one](https://github.com/nurettebayosa/inlet/blob/fd702e67cad2ec2eb0d08115a20bc48049ad18b9/contracts/inlet_vault/src/lib.rs#L194-L196) by calling the contract, which is what Sendrun does for a payer who only sends money. A plain transfer is [recorded by the owner](https://github.com/nurettebayosa/inlet/blob/fd702e67cad2ec2eb0d08115a20bc48049ad18b9/contracts/inlet_vault/src/lib.rs#L227-L238), and the contract checks that the money is there. Better: no contract to deploy per address, sign-up with a passkey.
- **Waypoint** ([0xChintan/waypoint-stellar](https://github.com/0xChintan/waypoint-stellar)): a [server reads the events](https://github.com/0xChintan/waypoint-stellar/blob/38ee1dbc6fefa2f6bcb0e99b01a380dceed252f1/backend/src/indexer.ts) and tells which payment is which. Moving the money to the treasury is [open to anyone](https://github.com/0xChintan/waypoint-stellar/blob/38ee1dbc6fefa2f6bcb0e99b01a380dceed252f1/contracts/vault/src/lib.rs#L388-L391). Better: webhooks, a dashboard, and automatic refunds under a daily limit kept on chain.

## Outside Stellar

**Daimo Pay** ([daimo-eth/sdk](https://github.com/daimo-eth/sdk)) has the same mechanism on EVM chains: an [intent with a final contract call, a refund address and a date](https://github.com/daimo-eth/sdk/blob/c0a975934fcec0dd9ba33777df5e89de01633f65/packages/contract/src/PayIntent.sol#L12-L37), whose hash gives an [address known before deployment](https://github.com/daimo-eth/sdk/blob/c0a975934fcec0dd9ba33777df5e89de01633f65/packages/contract/src/PayIntentFactory.sol#L46-L67). [Claiming](https://github.com/daimo-eth/sdk/blob/c0a975934fcec0dd9ba33777df5e89de01633f65/packages/contract/src/DaimoPay.sol#L250-L265) and [refunding](https://github.com/daimo-eth/sdk/blob/c0a975934fcec0dd9ba33777df5e89de01633f65/packages/contract/src/DaimoPay.sol#L310-L327) do not check who asks. It also bridges and swaps, so the payer can use other chains and tokens. Sendrun does not swap; USDC from another chain paid one address, [once, from a script and between test networks](demo.md#pay-from-another-chain), with a refund address that has to be on Stellar.

## Who may credit a plain transfer

Sixteen repositories whose README names this hackathon, and whose contract has a function that credits an ordinary transfer after the fact. In each, that function only accepts keys set in advance by the project or the merchant. Until one of them acts, the payment is not credited.

| Repository | Function | Who |
|---|---|---|
| [shinothelegend/Colony](https://github.com/shinothelegend/Colony) | [`contracts/colony/src/lib.rs` line 285](https://github.com/shinothelegend/Colony/blob/35e136734b335a0b5529f001594ef48a8918103f/contracts/colony/src/lib.rs#L285) | administrator |
| [neopunisher/stellar-deposit-hub](https://github.com/neopunisher/stellar-deposit-hub) | [`contracts/deposit-hub/src/lib.rs` line 114](https://github.com/neopunisher/stellar-deposit-hub/blob/1a540af26dcd8a27272322e6bf879fa9212e6933/contracts/deposit-hub/src/lib.rs#L114) | operator |
| [jaywon111/dead-drop](https://github.com/jaywon111/dead-drop) | [`contracts/escrow/src/lib.rs` line 432](https://github.com/jaywon111/dead-drop/blob/c500e546e57244dec9b961893ff1ddf2489087e3/contracts/escrow/src/lib.rs#L432) | administrator |
| [promptbiblejp/counterfoil](https://github.com/promptbiblejp/counterfoil) | [`contracts/counterfoil/src/lib.rs` line 276](https://github.com/promptbiblejp/counterfoil/blob/9410785e0afbbc68d8c996eaaf6c6780f1747205/contracts/counterfoil/src/lib.rs#L276) | recorder |
| [gillardlogan/wharf-stellar](https://github.com/gillardlogan/wharf-stellar) | [`contracts/wharf/src/lib.rs` line 378](https://github.com/gillardlogan/wharf-stellar/blob/ffa1e8389c09c95124c27bf0a6b2bd1ebc07e043/contracts/wharf/src/lib.rs#L378) | attester |
| [Cryptojigi/trellis](https://github.com/Cryptojigi/trellis) | [`contracts/muxpay-treasury-v2/src/lib.rs` line 621](https://github.com/Cryptojigi/trellis/blob/adda6e1e0d8103bc381d1dbf85db51c52532d2d6/contracts/muxpay-treasury-v2/src/lib.rs#L621) | owner or reconciler |
| [AshThunder/muxstream](https://github.com/AshThunder/muxstream) | [`contracts/mux-split-router/src/lib.rs` line 314](https://github.com/AshThunder/muxstream/blob/a4f6a9ba1efd4e388ed8ccfb451ed3fba213eae3/contracts/mux-split-router/src/lib.rs#L314) | reconciler (signature) |
| [khoragee/ally](https://github.com/khoragee/ally) | [`contracts/ally_vault/src/lib.rs` line 375](https://github.com/khoragee/ally/blob/afaf0c81c757c77e56b062419ce4a23d59d15440/contracts/ally_vault/src/lib.rs#L375) | reconciler |
| [memekt511-a11y/muxpay](https://github.com/memekt511-a11y/muxpay) | [`contracts/muxpay/src/lib.rs` line 290](https://github.com/memekt511-a11y/muxpay/blob/f1bf438bedec64696eb4c0935db39e3d255e14b1/contracts/muxpay/src/lib.rs#L290) | operator |
| [ElizabethCruz-CM/concilia](https://github.com/ElizabethCruz-CM/concilia) | [`contracts/concilia/src/lib.rs` line 281](https://github.com/ElizabethCruz-CM/concilia/blob/e4c32b09f941a8df2c2508a1c811483804059919/contracts/concilia/src/lib.rs#L281) | administrator |
| [angelraph/landfall](https://github.com/angelraph/landfall) | [`contracts/landfall/src/lib.rs` line 419](https://github.com/angelraph/landfall/blob/5fdb4fad311aa89a79ad999294b7ef68218b7a70/contracts/landfall/src/lib.rs#L419) | owner or operator |
| [jubayir-hub-69/Meridian](https://github.com/jubayir-hub-69/Meridian) | [`contracts/invoice-router/src/lib.rs` line 234](https://github.com/jubayir-hub-69/Meridian/blob/8442fd0d9df36eedd67ced7b55ce2d619f09771a/contracts/invoice-router/src/lib.rs#L234) | owner of the invoice |
| [Candra0x6/muxflow](https://github.com/Candra0x6/muxflow) | [`contracts/muxflow-treasury/src/lib.rs` line 271](https://github.com/Candra0x6/muxflow/blob/ca55f8dc8dd747e5889fbc8ba3d8ebb1e38aa82d/contracts/muxflow-treasury/src/lib.rs#L271) | relayer, or administrator through `reconcile_as_admin` |
| [nurettebayosa/inlet](https://github.com/nurettebayosa/inlet) | [`contracts/inlet_vault/src/lib.rs` line 227](https://github.com/nurettebayosa/inlet/blob/fd702e67cad2ec2eb0d08115a20bc48049ad18b9/contracts/inlet_vault/src/lib.rs#L227) | owner of the vault |
| [Xclusivkhodes/doorbell](https://github.com/Xclusivkhodes/doorbell) | [`contracts/vault/src/lib.rs` line 348](https://github.com/Xclusivkhodes/doorbell/blob/499f010deba9d4b27681b33de45354904a2b100d/contracts/vault/src/lib.rs#L348) | any keeper of a list |
| [GPOLNFT/orbitpay](https://github.com/GPOLNFT/orbitpay) | [`contracts/orbitpay/src/lib.rs` line 205](https://github.com/GPOLNFT/orbitpay/blob/d99e7ce3a1382146d2e418a1b0657be94ef63e57/contracts/orbitpay/src/lib.rs#L205) | attestor (signature) |

To be fair to them:
- several check on chain that the money has arrived, as Inlet does: the key can then delay or misattribute a payment, not invent one;
- in some, the key is the merchant's own, who has little reason to lie;
- most can replace the key;
- several also have a function that the payer calls directly, which needs no such key;
- this is a list of what we found, not a count of all entries.

## How we searched

On 2026-12-25: about fourteen searches of GitHub repositories, by words such as "deposit address", "muxed", "invoice" and the name of the hackathon, then a search for `deployed_address`, `invoke_contract` and `authorize_as_current_contract` in the code of the 53 repositories below, cloned from the results, and of the projects compared above. Reviewing this page then brought one more close project, Gloam.

<details><summary>The 53 repositories</summary>

[4n0nn43x/nostro](https://github.com/4n0nn43x/nostro), [AdamBuzzard/mux204](https://github.com/AdamBuzzard/mux204), [Adelekejr/Docket](https://github.com/Adelekejr/Docket), [Ajengayukusu/muxport](https://github.com/Ajengayukusu/muxport), [akash-mondal-1/orbitcollect](https://github.com/akash-mondal-1/orbitcollect), [alexowoade/muxvault](https://github.com/alexowoade/muxvault), [angelraph/landfall](https://github.com/angelraph/landfall), [angsazendova/orbit-receipts](https://github.com/angsazendova/orbit-receipts), [AshThunder/muxstream](https://github.com/AshThunder/muxstream), [Astreus-J/muxpay](https://github.com/Astreus-J/muxpay), [blockchaincali/cubby](https://github.com/blockchaincali/cubby), [Candra0x6/muxflow](https://github.com/Candra0x6/muxflow), [Cryptojigi/trellis](https://github.com/Cryptojigi/trellis), [Cultonochieng/clearmux](https://github.com/Cultonochieng/clearmux), [DiegoPoveda01/countersign](https://github.com/DiegoPoveda01/countersign), [DivaManik/laci](https://github.com/DivaManik/laci), [ElizabethCruz-CM/concilia](https://github.com/ElizabethCruz-CM/concilia), [emmyanzx/bellvault](https://github.com/emmyanzx/bellvault), [Eras256/memoless](https://github.com/Eras256/memoless), [eugenennamdi/Opal](https://github.com/eugenennamdi/Opal), [faroukobayanju/detent](https://github.com/faroukobayanju/detent), [Fury03/manivard](https://github.com/Fury03/manivard), [gepewe1/lingkar](https://github.com/gepewe1/lingkar), [gillardlogan/wharf-stellar](https://github.com/gillardlogan/wharf-stellar), [Godson-droid/onetill](https://github.com/Godson-droid/onetill), [gyubinh001/orbit-invoice](https://github.com/gyubinh001/orbit-invoice), [habtesh-dev/w-flow](https://github.com/habtesh-dev/w-flow), [HIVEPOD-SOLUTIONS/landed](https://github.com/HIVEPOD-SOLUTIONS/landed), [holacubeproject-dev/orbitrail](https://github.com/holacubeproject-dev/orbitrail), [Ibinola/keo](https://github.com/Ibinola/keo), [jaywon111/dead-drop](https://github.com/jaywon111/dead-drop), [Jfash-cmd/mora](https://github.com/Jfash-cmd/mora), [JINGJAYHUANG/bellvault-stellar](https://github.com/JINGJAYHUANG/bellvault-stellar), [jubayir-hub-69/Meridian](https://github.com/jubayir-hub-69/Meridian), [khoragee/ally](https://github.com/khoragee/ally), [memekt511-a11y/muxpay](https://github.com/memekt511-a11y/muxpay), [MetroLogic/fluxapay_contract](https://github.com/MetroLogic/fluxapay_contract), [Michvista/memorescue](https://github.com/Michvista/memorescue), [mrabhigyan/quasar-vault](https://github.com/mrabhigyan/quasar-vault), [Munira001/orbitflow](https://github.com/Munira001/orbitflow), [muxbook/muxbook-contracts](https://github.com/muxbook/muxbook-contracts), [neopunisher/stellar-deposit-hub](https://github.com/neopunisher/stellar-deposit-hub), [NunaLabsDev/clearrail](https://github.com/NunaLabsDev/clearrail), [promptbiblejp/counterfoil](https://github.com/promptbiblejp/counterfoil), [Quay-prd/contract](https://github.com/Quay-prd/contract), [ragna999/muxorbit](https://github.com/ragna999/muxorbit), [Root-Orgs/Root-backend](https://github.com/Root-Orgs/Root-backend), [samuraiigintoki/stellar-full-orbit-myriad](https://github.com/samuraiigintoki/stellar-full-orbit-myriad), [Saylool/docket-stellar](https://github.com/Saylool/docket-stellar), [ScriptedBro/Orphanless](https://github.com/ScriptedBro/Orphanless), [shinothelegend/Colony](https://github.com/shinothelegend/Colony), [StellarSettle/stellarsettle](https://github.com/StellarSettle/stellarsettle), [TS-mfon/muxflow](https://github.com/TS-mfon/muxflow)

</details>

None combined an address derived from an arbitrary contract call, a target that needs no change, a trigger open to anyone with the call, and a refund. This does not prove that there is none: GitHub indexes the code of few recent repositories, and private or later ones were not seen.
