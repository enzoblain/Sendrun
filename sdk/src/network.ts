import { Asset, Networks } from "@stellar/stellar-sdk";

/** A token the SDK knows, so that its name cannot be imitated. */
export interface KnownToken {
  readonly address: string;
  readonly symbol: string;
  readonly decimals: number;
}

/** Everything that changes from one network to another. */
export interface Network {
  readonly passphrase: string;
  readonly rpcUrl: string;
  /** The Sendrun factory, part of every address. */
  readonly factory: string;
  /**
   * Contract that pays an address and triggers it in one simulation
   * (`soroban/rehearsal`). It is only ever simulated.
   */
  readonly rehearsal: string;
  /**
   * Public accounts holding a lot of XLM. Simulations are made in the name of
   * the first one that holds enough; nothing is ever signed or sent for it.
   */
  readonly xlmHolders: readonly string[];
  readonly tokens: Readonly<Record<string, KnownToken>>;
}

const passphrase = Networks.TESTNET;
/** Account of Circle that issues the test USDC, for a trustline. */
export const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/** Stellar testnet, with Circle's test USDC. */
export const TESTNET = {
  passphrase,
  rpcUrl: "https://soroban-testnet.stellar.org",
  factory: "CCJDGGP5B64VUOG37ZHYCOXPUN7CZX7WTK6Y4WXA45IMMFWWG72R3DRJ",
  rehearsal: "CBC2HJMS43LSYN24VPVXXA53WIRGMF4BKWAGSZXCTMX4TADDDMABSW7Q",
  xlmHolders: [
    // The faucet, then the account every testnet starts with.
    "GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR",
    "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H",
  ],
  tokens: {
    XLM: { address: Asset.native().contractId(passphrase), symbol: "XLM", decimals: 7 },
    USDC: {
      address: new Asset("USDC", USDC_ISSUER).contractId(passphrase),
      symbol: "USDC",
      decimals: 7,
    },
  },
} as const satisfies Network;

/** Page of a testnet transaction in a public explorer. */
export const transactionUrl = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;
