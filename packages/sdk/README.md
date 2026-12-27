# @lyricsflip-toolkit/sdk

TypeScript client for the [`pvp-escrow`](../../contracts/pvp-escrow) Soroban contract, plus amount
helpers that keep stakes as stroop strings and never floats. It runs in Node (22.12+) and React Native.

## Install

```bash
npm install @lyricsflip-toolkit/sdk
```

**[API reference](docs/api/README.md)**: every public class, function and type, generated from
the source with TypeDoc. Regenerate it with `npm run docs -w @lyricsflip-toolkit/sdk` and commit
the result; CI fails on TypeDoc warnings or a stale copy.

## What's in it

| Export | What it does |
|---|---|
| `PvpEscrowClient` | One method per contract call. `openPot` (which takes the pot's stake `token`), `resolve` and `refund` sign with the resolver key and submit. `buildStake` and `buildClaimRefund` return a prepared transaction for a player's wallet to sign. |
| `PvpEscrowClient#assertIsStake` / `assertIsClaimRefund` | Throws unless a signed envelope is exactly `stake(potId, player)` (or `claim_refund(potId, player)`) on this contract. Run it on anything a client sends back. |
| `PvpEscrowClient#getPot` / `getConfig` | Read contract state (free simulations). `getPot` returns `null` for an unknown pot. |
| `SorobanRpc` | Builds, simulates, submits and polls. Every submission ends as `confirmed`, `pending` (outcome unknown: reconcile, don't retry blindly) or `failed` (definitely changed nothing). |
| `toStroops`, `fromStroops`, `assertPositiveStroops`, ... | Amounts as decimal strings of base units (1 token = 10,000,000 stroops). They throw `InvalidAmountError` on floats, too many decimals, or values outside i128. |
| `toBaseUnits`, `fromBaseUnits` | The same conversions at an explicit token precision, for allowed tokens that don't use seven decimals. See [Token precision](#token-precision). |
| `potIdToScVal` | Encodes a UUID as the contract's 16-byte pot key. |
| `PvpEscrowError` | The contract's error codes, for use with `isContractError(err, code)`. |
| `isContractError` | Matches a failed simulation against a contract error code, decoded from its diagnostic events. If there are none, it matches the message and logs a warning. |
| `decodePvpEscrowEvents`, `PvpEscrowClient#getEvents` | Typed `PotOpened`, `Staked`, `Resolved`, `Refunded`, `Claimed` and `RoleChanged` events from a `getTransaction` result or a transaction hash. |

## Token precision

`toStroops` and `fromStroops` assume seven decimals, which is right for Stellar classic assets and their
Stellar Asset Contracts. The contract accepts several token addresses, and a Soroban token can use another
scale, so pass the token's precision explicitly when it may differ:

```ts
toBaseUnits('1.25', 2); // '125'
toBaseUnits('1.25', 7); // '12500000' (same as toStroops('1.25'))
fromBaseUnits('125', 2); // '1.25'
toBaseUnits('1.255', 2); // throws InvalidAmountError: never rounds
```

The SDK does not look precision up. The client supplies it from the token's metadata: read the SEP-41
`decimals()` of the token contract once (a free simulation) and cache it per token address, or hard-code it
for tokens your app allows. Precision must be a whole number from 0 to `MAX_TOKEN_DECIMALS` (38). Math is on
strings and `bigint`, never floats, and every result stays inside i128.

## `SorobanRpc` options

| Option | Default | What it does |
|---|---|---|
| `rpcUrl` | — | Soroban RPC endpoint, or an array of them in order of preference. An `http://` URL also sets `allowHttp`. |
| `endpointCooldownMs` | `30_000` | How long an endpoint that just failed is tried only as a last resort. |
| `networkPassphrase` | — | Network the transactions are built for. |
| `maxFee` | `10_000_000n` | Fee ceiling per operation, in stroops. |
| `timeoutSeconds` | `60` | Seconds a built transaction stays valid — the ledger validity window. |
| **`httpTimeoutMs`** | **`15_000`** | **Per-request HTTP timeout, in milliseconds. `0` disables it.** |
| `pollAttempts` | `30` | Polls (about one per second) before a submission is called `pending`. Override per call: `submit(tx, 90)`, `waitFor(hash, 90)`. |
| `tryAgainAttempts` | `5` | Resubmissions when the network queue is full. |
| `logger` | `console` | Receives the SDK's warnings. |
| `onFeeFallback` | — | Called before building with a fallback inclusion fee. Throw to abort. |

## Inclusion fee fallback

The inclusion fee is the p90 of recent Soroban fees. If `getFeeStats` fails or reports a
non-positive p90, `SorobanRpc` logs a warning and uses the last good p90, or the 100-stroop minimum
if it never had one. The resulting `Submission` carries `feeFallback`. To retry later instead of
submitting, throw from `onFeeFallback`; nothing has been sent at that point. `feeFallback` only
follows transaction objects this client built, not an envelope re-read with `fromXdr`.

## Events

```ts
const result = await escrow.resolve(resolver, potId, winner, { events: true });
const resolved = result.events?.find((e) => e.type === 'Resolved');

// Or later, from a hash (one `getTransaction` request):
const events = await escrow.getEvents(hash);
```

`httpTimeoutMs` bounds the HTTP request itself, not the transaction. Without it a
slow or unresponsive RPC node never answers, so `buildInvocation`, `read`,
`sendTransaction` and `getTransaction` all hang indefinitely — in the settlement
path that holds the request handler open and the wager never reaches the
reconciler. When it fires, the in-flight fetch is cancelled through
`AbortController`, so the socket is released rather than abandoned.

A timed-out `sendTransaction` is reported as `pending`, never `failed`: the
request may have reached the network before the local timeout fired, so the
outcome is unknown and has to be reconciled.

```ts
const rpc = new SorobanRpc({
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  httpTimeoutMs: 1_000, // give up on a silent node after a second
});
```


### Failover

```ts
const rpc = new SorobanRpc({
  rpcUrl: ['https://rpc-primary.example.com', 'https://rpc-backup.example.com'],
  networkPassphrase: 'Test SDF Network ; September 2015',
  httpTimeoutMs: 5_000, // how long a silent endpoint costs before the next is tried
});
```

A timeout, refused connection, HTTP 5xx, 408 or 429 moves the request to the next
endpoint and rests the failed one for `endpointCooldownMs`. An error the node
*answers* with, such as a failed simulation, is not retried. If one endpoint never
answered a submission and another rejects it, the result is `pending`, not
`failed`: the first may have accepted it.

## Example: a player reclaims their stake after a timeout

If the game server disappears, each player can take their own stake back once the pot's deadline
ledger has passed. No server is needed:

```ts
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { PvpEscrowClient, SorobanRpc } from '@lyricsflip-toolkit/sdk';

const rpc = new SorobanRpc({
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
});
const escrow = new PvpEscrowClient(rpc, ESCROW_CONTRACT_ID);

const pot = await escrow.getPot(wagerId);
const tx = await escrow.buildClaimRefund(wagerId, myAddress);
// Sign in the player's wallet. With a local keypair:
const result = await rpc.signAndSubmit(tx, [Keypair.fromSecret(mySecret)]);
console.log(result.status); // 'confirmed'
```

A server built on [`@lyricsflip-toolkit/server`](../server) offers the same transaction through
`POST /wagers/:id/claim-refund-transaction`, as a convenience while it is up.

## React Native

The SDK itself uses no Node APIs: no `Buffer`, `crypto` or `process`. `test/no-node-globals.spec.ts`
runs the built SDK with `Buffer` deleted to check this. `@stellar/stellar-sdk` 17's core (`base`,
`rpc`, `contract`) doesn't use `Buffer` either, but it does rely on web APIs that React Native's
Hermes runtime doesn't fully provide. Import these polyfills once, before anything imports
`@stellar/stellar-sdk`:

```ts
// index.js / app entry, first lines
import 'react-native-get-random-values'; // crypto.getRandomValues: Keypair.random(), noble hashes
import 'react-native-url-polyfill/auto'; // full URL / URLSearchParams: the RPC fetch client builds URLs
```

| API | Needed by | Provided by Hermes? | Polyfill |
|---|---|---|---|
| `crypto.getRandomValues` | random keys, nonces | No | `react-native-get-random-values` |
| `URL`, `URLSearchParams` | RPC HTTP client | Partly (many properties throw) | `react-native-url-polyfill` |
| `TextEncoder` | XDR strings | Yes (RN 0.74+) | — |
| `TextDecoder` | XDR strings | Check your RN version | `fast-text-encoding` if `typeof TextDecoder === 'undefined'` |
| `fetch`, `AbortController` | RPC HTTP client | Yes | — |
| `BigInt` | amounts | Yes | — |
| `Buffer` | not needed | — | — |

`apps/mobile` uses exactly this setup. See [`docs/mobile.md`](../../docs/mobile.md).

## Module formats

The build emits CommonJS (`dist/`) and ES modules (`dist/esm/`); the `exports` map picks one for
`require` or `import`. React Native resolves to the CommonJS build.

## Tests

```bash
npm test -w @lyricsflip-toolkit/sdk
```

The types and error codes mirror the contract and are checked against it in CI; see
[the decision on generated bindings](docs/generated-bindings.md).
