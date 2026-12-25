import { defineConfig, type Plugin } from "vite";

/** The only servers the page talks to: testnet's RPC server and its faucet. */
const SERVERS = "https://soroban-testnet.stellar.org https://friendbot.stellar.org";

/**
 * GitHub Pages cannot send headers, so the policy travels in the page. The
 * development server needs inline styles and a socket: only the build has it.
 */
const contentSecurityPolicy: Plugin = {
  name: "content-security-policy",
  apply: "build",
  transformIndexHtml: {
    // Last, to be read before the scripts and styles Vite adds.
    order: "post",
    handler: () => [
      {
        tag: "meta",
        attrs: {
          "http-equiv": "Content-Security-Policy",
          content: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src ${SERVERS}; base-uri 'none'; form-action 'none'`,
        },
        injectTo: "head-prepend",
      },
    ],
  },
};

export default defineConfig({
  // Relative, so that the same files work under /Sendrun/ and anywhere else.
  base: "./",
  // One copy only: two copies of the Stellar library refuse each other's values.
  resolve: { dedupe: ["@stellar/stellar-sdk"] },
  build: { target: "es2023", chunkSizeWarningLimit: 1_500 },
  plugins: [contentSecurityPolicy],
});
