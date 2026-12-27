<p align="center">
  <img src="assets/LyricsFlipLogo.svg" alt="LyricsFlip" width="120" />
</p>

# lyricsflip-toolkit

[![integration](https://github.com/Stellar-songifi/lyricsflip-toolkit/actions/workflows/integration.yml/badge.svg)](https://github.com/Stellar-songifi/lyricsflip-toolkit/actions/workflows/integration.yml)

**Settlement toolkit for head-to-head games on Stellar.**
Your game server decides who won. A Soroban escrow contract holds both stakes and pays the winner,
and it is built so that even a compromised server can't drain it.
[LyricsFlip](https://github.com/Stellar-songifi/lyricsflip), a lyrics-guessing card game, is the reference game.

> **Status: working, unaudited.** Settlement runs end to end in `mock` mode and against a real Soroban
> network in `stellar` mode, but nothing here has been audited. Do not use it with real value yet.
> The status table below shows what is done and what is planned.

---

## Contents

- [Why this exists](#why-this-exists)
- [What's in the toolkit](#whats-in-the-toolkit)
- [Status](#status)
- [How it works](#how-it-works)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Security model](#security-model)
- [When to use something else](#when-to-use-something-else)
- [Docs](#docs)
- [Contributing](#contributing)
- [History and related repositories](#history-and-related-repositories)

## Why this exists

Most competitive games can't run their gameplay on-chain: it's too fast, too complex, or depends on
off-chain data. But players still want stakes they can trust. That leaves a hard gap between an
off-chain game server that knows the result and on-chain money that must move correctly:

- Who is allowed to declare the winner, and what stops them from paying someone else?
- What happens if the server crashes halfway through a payout?
- What if the server disappears while funds are locked?
- How do you link a player account to exactly one wallet?

lyricsflip-toolkit packages the answers LyricsFlip built for these questions so any Stellar PvP
game can reuse them.

## What's in the toolkit

| Part | What it is |
|---|---|
| `contracts/pvp-escrow` | Soroban contract: one pot per match, keyed by the wager's UUID. The resolver can only pay a player who staked in that pot, and after a timeout players can reclaim their own stakes. |
| `packages/sdk` | TypeScript client for the contract: builds unsigned stake and timeout-claim transactions for the player's wallet, and handles amounts as stroop strings, never floats. Runs in Node and React Native. |
| `packages/server` | NestJS module: wager state machine, server-side settlement, crash-safe reconciliation, SEP-10 wallet linking. |
| `apps/game-server` | The LyricsFlip game backend (lyrics, solo, rooms, head-to-head, daily challenge, XP, push notifications), built on `packages/server`. |
| `apps/mobile` | LyricsFlip for iOS and Android, built with Expo (React Native). |
| `examples/coin-flip` | The smallest possible game using the toolkit. |

## Status

| Item | State |
|---|---|
| Escrow contract: atomic constructor, open pot, stake, resolve, refund | Implemented |
| Contract timeout: players reclaim their own stakes with `claim_refund` | Implemented |
| Wager state machine, explicit accept by player two, SEP-10 wallet linking | Implemented |
| Server-only settlement trigger (no client route settles) | Implemented |
| Crash-safe reconciliation against the pot, with a background sweeper | Implemented |
| Settlement in `mock` mode (pots in Postgres, no tokens move) | Implemented |
| Settlement in `stellar` mode (real Soroban calls, non-custodial and testnet custodial) | Implemented; integration-tested on a local network |
| `packages/sdk` (Node and React Native) and `packages/server` | Implemented |
| Expo mobile app, v1 (testnet device wallet, free test token) | Implemented; bundles for Android, not yet run on a device in CI |
| Passkey smart wallet on mobile | **Planned** — see [`docs/wallet-spike.md`](docs/wallet-spike.md) |
| `examples/coin-flip` | Implemented |
| Security audit | Not started |

## How it works

```
 Player A (wallet)      Player B (wallet)
        │  sign stake XDR      │  sign stake XDR
        ▼                      ▼
 ┌────────────────────────────────────────┐
 │  Your game server + packages/server    │
 │  decides the result, drives the wager  │
 └───────────────┬────────────────────────┘
                 │ open_pot / resolve / refund
                 ▼
 ┌────────────────────────────────────────┐
 │  pvp-escrow (Soroban)                  │
 │  holds both stakes, pays only a player │
 └────────────────────────────────────────┘
```

A wager moves through `pending → awaiting_stakes → staked → settling → won | refunded`, with
`cancelled` for a wager that ends before any money moves and `failed` for anything that needs an operator.

1. **Propose.** Your game server creates a wager for two players with linked wallets. Nothing is
   asked of player two yet.
2. **Accept.** Player two explicitly accepts. Only then does the server open the pot on-chain.
3. **Stake.** Each player signs their own stake transaction in their wallet (non-custodial by default).
   The wager becomes `staked` only when the pot confirms both stakes.
4. **Play.** The game runs off-chain as normal.
5. **Settle.** When the match ends, the server alone calls `resolve` with the winner (or `refund` for a
   draw). There is no client route for this. The contract refuses any winner who is not a player in that pot.
6. **Recover.** The server records what it intends to do (payout to whom, or refund) before it submits
   anything. If it crashes mid-payout, the wager stays in `settling`, and a background reconciler reads
   the pot on-chain and moves the wager to its true final state. It is never marked `refunded` unless a
   refund really happened. The server never makes a network call inside a database transaction, because
   a database rollback can't undo a submitted Stellar transaction.
7. **Escape hatch.** If the server disappears, each player can reclaim their own stake with
   `claim_refund` once the pot's deadline ledger has passed.

## Repository layout

```
lyricsflip-toolkit/
├── contracts/pvp-escrow/   # Soroban escrow contract
├── packages/sdk/           # TypeScript contract client
├── packages/server/        # NestJS settlement module
├── apps/game-server/       # LyricsFlip backend
├── apps/mobile/            # LyricsFlip Expo app
├── examples/coin-flip/     # minimal example game
├── docs/                   # architecture, integration, threat model
└── .github/workflows/      # CI
```

## Getting started

### Prerequisites

- Node.js 22.12+ (`@stellar/stellar-sdk` 17 requires it)
- PostgreSQL 14+ (or Docker Compose, see [Local services](#local-services))
- For contract work: Rust (see `.tool-versions`), the `wasm32v1-none` target, and the
  [Stellar CLI](https://developers.stellar.org/docs/tools/stellar-cli)
- For Stellar integration tests: Docker, to run `stellar/quickstart` locally
- For mobile: the Expo toolchain, and Expo Go or an iOS simulator / Android emulator

### Local services

The repo ships a [`docker-compose.yml`](docker-compose.yml) that mirrors what CI runs, so you don't
have to reconstruct the setup from `.github/workflows/node.yml` and `integration.yml` by hand.

Start Postgres (the same image and version as `node.yml`):

```bash
docker compose up -d
```

This exposes Postgres on `localhost:5432` with user `postgres`, password `postgres` and database
`lyricsflip_test`, which matches the defaults used by `PVP_TEST_DATABASE_URL` and
`E2E_DATABASE_URL`. Point those variables at it (or leave them unset to use the defaults) and
`npm test` / `npm run test:e2e` work with no further setup.

For the Stellar integration tests, also start the local network (the same `stellar/quickstart`
setup as `integration.yml`):

```bash
docker compose --profile stellar up -d
```

This serves the local Stellar RPC on `http://localhost:8000/soroban/rpc` and Horizon on
`http://localhost:8000`, which is what `npm run test:integration -w @lyricsflip-toolkit/server`
expects. Stop everything with `docker compose down` (add `-v` to drop the Postgres volume).

### Use the toolkit in your own game

```bash
npm install @lyricsflip-toolkit/sdk                                     # clients and wallets
npm install @lyricsflip-toolkit/server @nestjs/common @nestjs/core \
  @nestjs/typeorm typeorm reflect-metadata @stellar/stellar-sdk         # NestJS game servers
```

See the [server](packages/server/README.md) and [SDK](packages/sdk/README.md) docs. Releases and
changelogs are managed with [changesets](.changeset/README.md).

### Clone and build

```bash
git clone https://github.com/Stellar-songifi/lyricsflip-toolkit.git
cd lyricsflip-toolkit
npm install
npm run build        # builds packages/sdk and packages/server first; the apps import their dist
```

The default branch is `main`. Branch off it for each change.

### Contracts

```bash
cd contracts
cargo test
stellar contract build
```

### Game server

```bash
cd apps/game-server
cp .env.example .env        # set DB_*, JWT_SECRET, PORT
npm run migration:run       # the game's migrations, then the toolkit's
npm run seed                # optional: sample lyrics
npm run start:dev
```

Settlement defaults to `STELLAR_SETTLEMENT_MODE=mock`, which needs no Stellar setup. The API docs are
served at `/api/docs`.

### Mobile

```bash
cd apps/mobile
cp .env.example .env        # set EXPO_PUBLIC_API_URL to the game server (your LAN IP on a device)
npx expo start
```

### Tests

```bash
npm test                    # unit and database tests (needs Postgres: PVP_TEST_DATABASE_URL)
npm run test:e2e            # game-server end to end (E2E_DATABASE_URL)
npm run test:integration -w @lyricsflip-toolkit/server   # real settlement on a local Stellar network
cd contracts && cargo test
```

Full setup, including env variables and testnet deployment, is in
[`docs/integration-guide.md`](docs/integration-guide.md).

## Security model

- The resolver key can choose a winner, but **only a player who staked in that pot**.
  A compromised server can pick the wrong one of the two players, but can't send funds anywhere else.
- Refunds only return each stake to whoever made it.
- If the server disappears, players reclaim their own stakes after the pot's deadline. Funds can't be
  locked forever.
- The contract is configured in its constructor, inside the deploy transaction, so nobody can
  initialise it first.
- Players sign their own stakes by default, and the server never holds their keys. Every signed
  envelope is checked to be exactly that player's stake for that pot before it is submitted.
- Settlement is triggered only by the server, from results it recorded itself. Player ids always come
  from the authenticated session, never from a request body.
- Custodial mode is refused on Stellar mainnet.

Those protections are against the resolver and the players. **The contract does not protect against
its admin**, who can replace the resolver or the contract code. Auditors should start with the
contract's [threat model and known limitations](contracts/pvp-escrow/docs/threat-model.md).

Read [`docs/threat-model.md`](docs/threat-model.md) for what the toolkit as a whole does and does not protect against.
To report a vulnerability privately, follow [`SECURITY.md`](SECURITY.md).

## When to use something else

If your use case is milestone-based payments, marketplaces or freelance work rather than a
two-player match, a general escrow service may fit better.
See [`docs/alternatives.md`](docs/alternatives.md).

## Docs

- [SDK API reference](packages/sdk/docs/api/README.md): generated from the source of `packages/sdk`.
- [`docs/architecture.md`](docs/architecture.md) — components and the wager lifecycle
- [`docs/integration-guide.md`](docs/integration-guide.md) — add stakes to your own game
- [`docs/threat-model.md`](docs/threat-model.md) — trust assumptions and attack scenarios
- [`contracts/pvp-escrow/docs/threat-model.md`](contracts/pvp-escrow/docs/threat-model.md) — contract audit scope: actors, assumptions, known limitations
- [`SECURITY.md`](SECURITY.md) — supported versions and how to report a vulnerability privately
- [`docs/alternatives.md`](docs/alternatives.md) — other Stellar escrow options
- [`docs/mobile.md`](docs/mobile.md) — the Expo app
- [`docs/wallet-spike.md`](docs/wallet-spike.md) — mobile wallet options (passkeys and others)
- [`contracts/README.md`](contracts/README.md) — contract API, invariants and events
- [`packages/sdk/README.md`](packages/sdk/README.md) — the SDK and React Native polyfills
- [`packages/server/README.md`](packages/server/README.md) — the NestJS module's API
- [`examples/coin-flip/README.md`](examples/coin-flip/README.md) — the smallest integration
- [`docs/design-handoff.md`](docs/design-handoff.md) — LyricsFlip colours and typography

## Contributing

Read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening a pull request. In short: branch off `main`,
keep PRs small, run the tests, and run `cargo fmt` for contract changes.

## History and related repositories

This repository started as a merge of the LyricsFlip monorepo and
[`Lyricsflip_server`](https://github.com/Stellar-songifi/Lyricsflip_server), and has been restructured
into a toolkit. The Stellar RPC wrapper, escrow client, amount helpers, reconciler and daily challenge
were ported from `Lyricsflip_server`. The web frontend and the game and NFT contracts were removed, and
remain in git history and in `lyricsflip`.

- [`lyricsflip`](https://github.com/Stellar-songifi/lyricsflip) — the LyricsFlip web game and its game contracts
- [`Lyricsflip_server`](https://github.com/Stellar-songifi/Lyricsflip_server) — the original standalone server

## License

[MIT](LICENSE) © 2026 LyricsFlip contributors.
