# contracts

A Cargo workspace of Soroban smart contracts for lyricsflip-toolkit. The `soroban-sdk` version
(27.0.6) and release profile are pinned once in [`Cargo.toml`](Cargo.toml).

The LyricsFlip game and NFT contracts live in
[`Stellar-songifi/lyricsflip`](https://github.com/Stellar-songifi/lyricsflip).

## `pvp-escrow`

One pot per head-to-head match, keyed by the game server's session UUID (its 16 raw bytes).

| Function | Who signs | What it does |
|---|---|---|
| `__constructor(admin, resolver, token)` | admin | Runs once, inside the deploy transaction. `token` is the first allowed stake token. There is no `initialize` to front-run. |
| `open_pot(session_id, player_a, player_b, token, stake_amount, timeout_ledgers)` | resolver | Creates a pot in `token`, which must be on the allowlist. `stake_amount` must be between 1 and `MAX_STAKE_AMOUNT` (`i128::MAX / 2`), and `timeout_ledgers` between 60 (~5 min) and 518,400 (~30 days). |
| `stake(session_id, player)` | player | Moves `stake_amount` from `player` into escrow. Refused after the deadline. |
| `resolve(session_id, winner)` | resolver | Pays both stakes to `winner`, who must be one of the pot's two players. Needs both stakes in. |
| `refund(session_id)` | resolver | Returns each stake that was made to whoever made it. |
| `claim_refund(session_id, player)` | player | After the deadline, returns `player`'s own stake. No resolver needed. |
| `set_resolver(resolver)` | admin | Rotates the resolver. |
| `allow_token(token)` | admin | Adds a stake token to the allowlist (at most `MAX_ALLOWED_TOKENS`, 20). |
| `disallow_token(token)` | admin | Blocks new pots in `token`. Pots already open in it carry on. |
| `pause()` / `unpause()` | admin | Stops, or restores, `open_pot` and `stake`. Settlement and refunds keep working. |
| `is_paused()` | anyone | Whether new pots and stakes are refused. |
| `upgrade(new_wasm_hash)` | admin | Replaces the contract code: see [`pvp-escrow/docs/upgrade.md`](pvp-escrow/docs/upgrade.md). |
| `propose_admin(new_admin)` | admin | Step 1 of an admin hand-over: records a candidate. The current admin keeps all authority. |
| `accept_admin()` | the proposed admin | Step 2: the candidate signs and becomes admin. |
| `pending_admin()` | anyone | The candidate waiting to accept, if any. |
| `set_fee(fee_bps, fee_recipient)` | admin | Platform fee on resolved pots, at most `MAX_FEE_BPS` (1,000 = 10%). `0` turns it off. |
| `get_pot(session_id)` / `get_config()` | — | Reads state. |

Pot status goes `Open → Staked → Resolved | Refunded`.

### Invariants

- The resolver can only pay a player who staked in that pot, and only when both stakes are in.
- Refunds, from `refund` or `claim_refund`, only ever return a stake to the address that made it.
- If the game server disappears, each player can reclaim their own stake once the pot's deadline has
  passed. Once anyone has claimed, `resolve` is refused for that pot.
- The resolver and admin are read from contract storage and never taken from arguments.
- A pot's token is fixed when it is opened: every stake, payout, fee and refund of that pot uses it.

Trust assumptions and known limitations are in
[`pvp-escrow/docs/threat-model.md`](pvp-escrow/docs/threat-model.md).

### Events

| Event | Topics | Data |
|---|---|---|
| `PotOpened` | `session_id` | `player_a`, `player_b`, `token`, `stake_amount`, `deadline_ledger` |
| `Staked` | `session_id` | `player`, `stake_amount` |
| `Resolved` | `session_id` | `winner`, `payout` |
| `Refunded` | `session_id` | `player_a_amount`, `player_b_amount` |
| `Claimed` | `session_id` | `player`, `amount` |
| `RoleChanged` | `role` (`resolver` or `admin`) | `address` |
| `TokenAllowed` / `TokenDisallowed` | — | `token` |

Every event that moves funds carries the amount, so an indexer can reconstruct flows from the log
alone instead of reading the `Pot` struct: `Staked.stake_amount`, `Refunded.player_a_amount` /
`Refunded.player_b_amount` and `Claimed.amount`. In a `Refunded` event an amount is `0` for a player
who never staked (or who already reclaimed their stake with `claim_refund`).

## Prerequisites

- Rust — version pinned in [`.tool-versions`](../.tool-versions) at the repo root
- The `wasm32v1-none` target: `rustup target add wasm32v1-none`
- The [Stellar CLI](https://developers.stellar.org/docs/tools/stellar-cli)

## Build and test

```bash
cd contracts
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo test
stellar contract build        # or: cargo build --target wasm32v1-none --release
```

The Wasm lands in `target/wasm32v1-none/release/pvp_escrow.wasm`.

## Deploy (testnet)

```bash
stellar keys generate deployer --network testnet --fund
NETWORK=testnet ADMIN=deployer RESOLVER=<resolver G... address> TOKEN=<stake token C... id> \
  scripts/deploy-pvp-escrow.sh
```

The script refuses any network other than `testnet`, `local` and `futurenet`. The stake token is a
Soroban token contract or a classic asset's Stellar Asset Contract (`stellar contract asset deploy`).
It is the first entry on the allowlist; add more with `allow_token`.

## SDK drift check

CI generates TypeScript bindings from the built Wasm and compares them with the SDK's hand-written
error codes and types. To run it locally, from `contracts/`:

```bash
stellar contract bindings typescript --wasm target/wasm32v1-none/release/pvp_escrow.wasm \
  --output-dir target/pvp-bindings --overwrite
node scripts/check-sdk-bindings.mjs target/pvp-bindings/src/index.ts
```
