# @lyricsflip-toolkit/server

A NestJS module for staked head-to-head matches: wager state machine, server-only settlement,
crash-safe reconciliation and SEP-10 wallet linking, on top of the
[`pvp-escrow`](../../contracts/pvp-escrow) contract.

## Install into a NestJS app

NestJS, TypeORM and the Stellar SDK are peer dependencies, so the module shares your app's copies:

```bash
npm install @lyricsflip-toolkit/server @nestjs/common @nestjs/core @nestjs/typeorm typeorm \
  reflect-metadata @stellar/stellar-sdk
```

`@nestjs/swagger` is optional.

```ts
import { TypeOrmModule } from '@nestjs/typeorm';
import { PVP_ENTITIES, PVP_MIGRATIONS, PvpSettlementModule } from '@lyricsflip-toolkit/server';

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: process.env.DATABASE_URL,
      entities: [...yourEntities, ...PVP_ENTITIES],
      migrations: [...yourMigrations, ...PVP_MIGRATIONS],
    }),
    PvpSettlementModule.forRoot({
      mode: 'mock', // or 'stellar' with the `stellar` options below
      authenticate: (req) => verifyYourSessionAndReturnPlayerId(req), // null = 401
      sep10: { signingSecret, homeDomain: 'api.example.com', networkPassphrase },
      onEvent: (event) => { /* e.g. start the match on 'wager.staked' */ },
    }),
  ],
})
export class AppModule {}
```

`forRootAsync({ imports, inject, useFactory })` works the same way. The module is global, and it
exports `WagerService`, `WalletLinkService` and `Sep10Service`.

## Options

| Option | Default | Meaning |
|---|---|---|
| `mode` | — | `mock` (pots in `pvp_mock_pots`, no tokens move) or `stellar` |
| `stellar.network` | — | `testnet`, `futurenet`, `local` or `public` |
| `stellar.rpcUrl`, `stellar.networkPassphrase` | — | Soroban RPC endpoint and network |
| `stellar.escrowContractId`, `stellar.tokenContractId` | — | Deployed `pvp-escrow` and stake token |
| `stellar.resolverSecret` | — | The escrow's resolver key (S...). One of this or `resolverSecretProvider` is required. Static: parsed once at boot, so it cannot be rotated without a restart. |
| `stellar.resolverSecretProvider` | — | `() => Promise<string>`: fetched before each resolver call and cached for `resolverSecretCacheTtlMs`, so the key can be rotated without a restart. |
| `stellar.resolverSecretCacheTtlMs` | 60,000 | How long a `resolverSecretProvider` result is trusted |
| `stellar.custodyMode` | `non-custodial` | `custodial` signs stakes with `custodialPlayerSecret(playerId)`. Refused on `public`. |
| `stellar.stakeTxTimeoutSeconds` | 300 | How long a player has to sign their stake |
| `stellar.confirmTimeoutSeconds` | 30 | Polling before a submission is reported `pending` |
| `stellar.configCheck` | `fail` | At boot, compare the contract's `get_config` with this server: its resolver must be our key and `tokenContractId` on its token allowlist. `fail` refuses to boot on a mismatch, `warn` only logs (during a rotation), `off` skips it. The admin address is logged. |
| `stellar.feeSponsorSecret` | — | Fee account (S...) that pays players' stake fees through a fee-bump, so players need the stake token but no XLM. The player's inner transaction is still checked with `assertIsStake`; client-built fee-bumps are refused. |
| `stellar.feeSponsorship` | 1 XLM / 100 XLM / 20 | Limits for sponsorship: `maxFeePerStakeStroops`, `dailyBudgetStroops` (per UTC day), `maxStakesPerPlayerPerDay`. Per process. |
| `sep10.signingSecret`, `sep10.homeDomain` | — | Stable SEP-10 server key and domain |
| `sep45.webAuthContractId`, `sep45.rpcUrl` | — | Enables wallet linking for contract accounts (`C...`, passkey wallets) through SEP-45, reusing the `sep10` key and domain. The signing key's account must exist on the network. `POST /wallet/challenge` and `/wallet/verify` pick SEP-10 or SEP-45 from the address type; SEP-45 verify takes `authorizationEntries`. |
| `sep45.challengeLedgers` | 60 | Ledgers a SEP-45 challenge (and the wallet's signature) stays valid |
| `authenticate(request)` | — | Returns the player id or `null`. Player ids are never read from bodies. |
| `potTimeoutLedgers` | 17,280 (~1 day) | Ledgers until players may reclaim stakes (60–518,400) |
| `acceptWindowSeconds` | 900 | Pending wagers older than this are cancelled |
| `stakeWindowSeconds` | 900 | Accepted wagers not fully staked by then are refunded |
| `reconcile.enabled` / `intervalSeconds` / `minAgeSeconds` / `maxAttempts` | true / 60 / 60 / 8 | Background sweeper |
| `reconcile.baseDelayMs` / `maxDelayMs` | 30,000 / 900,000 | Backoff between retries of a settlement |
| `reconcile.concurrency` / `timeBudgetSeconds` | 4 / 50 | Wagers reconciled in parallel, and how long one sweep may keep picking up work |
| `onEvent(event)` | — | Called for each wager event (see below) |
| `authorizeOperator(request)` | — | Returns an operator id or `null`. Guards the `/ops` routes; without it they refuse everyone. |
| `legacyWagerListArray` | false | `GET /wagers` returns a plain array instead of `{ items, nextCursor }`. Removed in the next release. |
| `controllers` | true | Mount the HTTP routes below |

Invalid combinations (stellar mode without its settings, custodial on `public`, a timeout outside the
contract's limits) throw at boot.

## `WagerService` (server only)

| Method | What it does |
|---|---|
| `create({ matchId, playerAId, playerBId, stakeAmount })` | Records a proposal. No pot, no stake request. `stakeAmount` is a stroop string. |
| `accept(wagerId, playerId)` | Player two accepts; the pot is opened. The only path to `awaiting_stakes`. |
| `decline(wagerId, playerId)` / `cancel(wagerId, playerId)` | Ends a pending wager as `cancelled`. |
| `buildStakeTransaction(wagerId, playerId)` | Unsigned stake XDR for the wallet, or `null` if no signature is needed |
| `submitStake(wagerId, playerId, signedXdr \| null)` | Checks and submits a stake; `staked` once the pot holds both |
| `settle(wagerId, { winnerId } \| { draw: true })` | Records the intent, then pays out or refunds. Idempotent. |
| `settleMatch(matchId, result)` | `settle` by your match id |
| `abort(wagerId, reason)` | Refunds whatever was staked, or cancels an unaccepted wager |
| `reconcile(wagerId)` | Moves a wager to its true state by reading the pot. The sweeper calls this. |
| `buildClaimRefundTransaction(wagerId, playerId)` / `submitClaimRefund(wagerId, playerId, signedXdr \| null)` | After the pot deadline, a player takes their stake back |
| `listFailed()`, `retrySettlement`, `forceRefund`, `markResolvedManually`, `auditTrail(wagerId, { limit?, cursor? })` | Operator tooling, see below; `auditTrail` returns `{ items, nextCursor }`, oldest first |
| `findById`, `findByMatchId`, `getForPlayer` | Reads |
| `listForPlayer(playerId, { status?, matchId?, limit?, cursor? })` | `{ items, nextCursor }`, newest first |

## HTTP routes

Player routes need `authenticate` to return a player id. None of them creates or settles a wager, or
refunds anything but the caller's own stake after the pot deadline.

| Route | Purpose |
|---|---|
| `GET /wagers` | The player's wagers, [paged and filtered](#listing-wagers) |
| `GET /wagers/:id` | One wager (players of it only) |
| `POST /wagers/:id/accept` · `/decline` · `/cancel` | Player two accepts or declines; either player cancels before acceptance |
| `POST /wagers/:id/stake-transaction` | `{ transaction: { transactionXdr, networkPassphrase } \| null }` |
| `POST /wagers/:id/stake` | `{ signedTransactionXdr? }` |
| `POST /wagers/:id/claim-refund-transaction` | After the pot deadline: `{ transaction }` for the player to sign (`null` in mock mode). 400 before it. |
| `POST /wagers/:id/claim-refund` | `{ signedTransactionXdr? }` |
| `GET /wallet` | The player's linked wallet |
| `POST /wallet/challenge` · `/wallet/verify` | SEP-10 link a wallet to the signed-in player |
| `GET /wager/resolver-address` | The resolver public key the server signs with right now (stellar mode only) — see the runbook below |

## Listing wagers

`GET /wagers?status=staked&status=settling&matchId=m-1&limit=50&cursor=…`

All parameters are optional. `status` may repeat, `limit` is 1–100 (default 50), and the response is
`{ items, nextCursor }`, ordered newest first by `(createdAt, id)`. Pass `nextCursor` back as `cursor`
until it is `null`. `matchId` matches at most one wager.

## Reclaiming a stake

Once a pot's `deadline_ledger` has passed, each player may take their own stake back with the
contract's `claim_refund`. The two `claim-refund` routes build and relay that transaction; the player
signs it and pays its fee (fee sponsorship covers stakes only). When the last stake is returned, the
wager becomes `refunded`.

The server is a convenience, not a requirement: the same transaction can be built straight from the
SDK with `PvpEscrowClient.buildClaimRefund`, with no server at all. See the
[SDK example](../sdk/README.md#example-a-player-reclaims-their-stake-after-a-timeout).

## Operator tooling for failed wagers

A `failed` wager needs a person. Set `authorizeOperator` to a check that only your staff pass:

```ts
authorizeOperator: (req) => verifyStaffSession(req), // operator id, or null = 403
```

| Route | CLI | What it does |
|---|---|---|
| `GET /ops/wagers/failed` | `pvp-ops list` | Up to 100 failed wagers, oldest first, with `failureReason` and the pot |
| `POST /ops/wagers/:id/retry-settlement` `{ reason }` | `pvp-ops retry <id> --reason …` | Back to `settling` with the recorded intent, then reconciles |
| `POST /ops/wagers/:id/force-refund` `{ reason }` | `pvp-ops refund <id> --reason …` | Drops the intent and refunds the stakes in the pot |
| `POST /ops/wagers/:id/mark-resolved` `{ txHash, reason }` | `pvp-ops resolve <id> <txHash> --reason …` | Closes a wager whose pot you already settled by hand |
| `GET /ops/wagers/:id/audit` | `pvp-ops audit <id> [--limit N] [--cursor C]` | The actions taken on the wager, oldest first, [paged](#audit-history) |

```bash
export PVP_OPS_URL=https://api.example.com PVP_OPS_TOKEN=<operator token>
npx pvp-ops list
```

Every action reads the pot first and answers 409 if the pot disagrees: players or stake that don't
match the wager, no pot, a paid-out pot for a refund, a refunded or short pot for a payout, or an
unsettled pot for `mark-resolved`. Applied **and** refused actions are written to `pvp_wager_audit`
(operator, time, action, reason, and the wager and pot as they were).

Limits: the contract's `get_pot` doesn't name the winner, so in stellar mode check on-chain who a
resolved pot paid before `mark-resolved`. A `txHash` the RPC node no longer remembers is accepted and
recorded with `txVerified: false`. A wager whose pot never opened has nothing to act on and stays
`failed`.

### Audit history

`GET /ops/wagers/:id/audit?limit=50&cursor=…` returns `{ items, nextCursor }`. `limit` is 1–100
(default 50). Items are ordered oldest first by `(createdAt, id)`, so actions recorded at the same
time still come back in a repeatable order. Pass `nextCursor` back as `cursor` to continue right
after the final action of the previous page; `nextCursor` is `null` when the history is exhausted.
The `pvp-ops audit <id>` command accepts `--limit <1-100>` and `--cursor <cursor>` for the same
continuation. `WagerService.auditTrail` has the same shape and options.

## Rotating the resolver key

The contract's `set_resolver(new_address)` lets the admin rotate the on-chain
resolver. If the old secret is compromised, every settlement call between that
rotation and a server restart would still be signed with the compromised key.
A `stellar.resolverSecretProvider` bounds that window to
`resolverSecretCacheTtlMs` (60 s by default) instead of the process lifetime.

1. Generate the replacement resolver key and fund it, as for the original.
2. **Update the secrets manager first** so `resolverSecretProvider` returns the
   new secret. Within one TTL every instance signs with the new key. Until the
   contract is updated (step 3) those resolver calls fail with an auth error —
   nothing moves on-chain, and the wager reconciler retries them. Doing it in
   this order is what closes the window in which a compromised key is still in
   use; the cost is a short spell of failing settlements, bounded by the TTL.
3. Wait out one TTL so every instance has re-read the secret.
4. Call `set_resolver(new_address)` on the contract as the admin. From this
   point the contract enforces the new resolver and settlement resumes.
5. Confirm the live server matches the chain:

   ```bash
   curl -H 'Authorization: Bearer <operator token>' https://api.example.com/wager/resolver-address
   # {"resolverAddress":"G..."} — compare with the contract's get_config
   ```

   A mismatch means an instance has not re-read the secret yet; check that the
   secrets manager value is the new key and that the TTL has elapsed.
6. Only once every instance reports the new address, delete the old secret.

`GET /wager/resolver-address` sits behind the same guard as the other routes, so
someone must be authenticated to read it. The value is public either way — it is
readable on-chain via `get_config` — so the route never leaks a secret.

## Events

`onEvent` receives `{ type, wager }`, where `type` is one of `wager.created`, `wager.accepted`,
`wager.staked`, `wager.won`, `wager.refunded`, `wager.cancelled` or `wager.failed`.

`onEvent` is called inline, right after the status change commits. Errors it throws are logged and
ignored. Delivery is not durable: if the process dies in between, the event is lost, so a game should
also be able to recover from the wager's status.

## Error codes

Client responses never contain raw XDR, RPC URLs or downstream SDK messages; full details are logged
server-side with the wager id. Failures are mapped to stable codes:

| Code | Meaning |
|---|---|
| `STAKE_REJECTED` | The escrow rejected the stake |
| `INSUFFICIENT_BALANCE` | The player's balance is too low to stake |
| `POT_EXPIRED` | The pot's deadline has passed |
| `INVALID_ENVELOPE` | The signed stake transaction was unreadable or not this stake |
| `STAKE_BUILD_FAILED` | The stake transaction could not be built |
| `CLAIM_BUILD_FAILED` / `CLAIM_REJECTED` / `INVALID_CLAIM_ENVELOPE` | A refund claim could not be built, was refused, or was not this claim |

## Tables

`pvp_wagers`, `pvp_wager_audit`, `pvp_wallet_links`, `pvp_sep10_redeemed`, `pvp_mock_pots` and
`pvp_wager_events` (currently unused), created by
`PVP_MIGRATIONS` (PostgreSQL 13+).

## Tests

```bash
npm test -w @lyricsflip-toolkit/server                   # Postgres (PVP_TEST_DATABASE_URL)
npm run test:integration -w @lyricsflip-toolkit/server   # + local Stellar network on :8000
```

## Read replicas: read-your-writes is required

The toolkit decides what to do next from the row it has just written (a
conditional `UPDATE`, then a read). With TypeORM `replication` configured, plain
`find`/`findOne`/`count` calls outside a transaction go to a replica, which can
lag and hand back the old status. That could, for example, submit a settlement
for a wager that has already moved on.

So every read in `WagerService` and `WalletLinkService` goes to the primary
through `primaryRepository()` (exported from this package). Use it in your own
code for anything on the settlement path:

```ts
import { primaryRepository } from '@lyricsflip-toolkit/server';

this.sessions = primaryRepository(sessionsRepository); // reads use a 'master' QueryRunner
```

Without replication `primaryRepository()` returns the repository unchanged.

**Which endpoints may use the replica:** only read-only, lag-tolerant ones,
where a few seconds of staleness is harmless and nothing is decided from the
result. In the reference game server that means leaderboards, lyric lists,
open-room listings and match history. Wager state, wallet links, challenges and
live game sessions (including settlement) must read the primary.
