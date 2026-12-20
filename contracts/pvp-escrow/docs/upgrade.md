# Upgrading pvp-escrow

This page is both the decision record (ADR) for how `pvp-escrow` changes after
it holds live pots, and the runbook for shipping a change.

## Decision

**Storage-compatible changes ship in place with `upgrade(new_wasm_hash)`.
Changes that break storage ship as a new deployment, and the old one is
drained.**

| | In place (`upgrade`) | New deployment + drain |
|---|---|---|
| Contract address | unchanged | new; game servers must switch |
| Live pots and balances | stay put and keep working | stay in the old contract until settled |
| Who acts | the admin (ideally a multisig) | operator + game-server config change |
| Allowed when | the new code reads every existing storage entry as written | anything else |

Why in place by default: pots hold player funds, and a fresh deployment means
running two contracts until every old pot is resolved, refunded or reclaimed
(up to 30 days, `MAX_TIMEOUT_LEDGERS`). An in-place upgrade keeps the address,
storage and token balance, so in-flight pots settle normally under the new
code. The cost is trust: the admin can replace the code, so the admin must be a
multisig (see `deploy-contract.yml` and `deployments.json`).

`upgrade` is admin-only, calls `env.deployer().update_current_contract_wasm`
and publishes `Upgraded { new_wasm_hash }`. Pausing (`pause`/`unpause`) is
independent and can be used around an upgrade.

### Storage-compatible means

A change is safe in place only if **all** of these hold:

- [ ] No `#[contracttype]` stored in persistent or instance storage changes
      shape: `Pot`, the values behind `DataKey::*`. No fields added, removed,
      reordered or retyped; no enum variants removed or renumbered.
- [ ] `DataKey` variants are only **added**, never removed, renamed or reordered
      (the variant name is part of the storage key).
- [ ] `Error` codes are only added; existing numbers keep their meaning.
- [ ] Existing entry points keep their names, argument types and auth rules
      (the game server and the SDK call them by name).
- [ ] Event changes are additive, and indexers have been told (see the 0.1.1
      entry in `CHANGELOG.md` for the pattern).
- [ ] TTL constants (`TTL_EXTEND_TO`, `TTL_THRESHOLD`) are not lowered.

If any box can't be ticked, use [a new deployment](#breaking-changes-new-deployment-and-drain).

**0.3.0 is a breaking release** (`Pot` gained `token`, `DataKey::Token` became
`DataKey::Tokens`): move to it with a new deployment and drain, never with
`upgrade`.

## Fee-terms snapshots

`open_pot` snapshots the current fee configuration into a versioned
`PotTerms { version, fee_bps, fee_recipient }` record under the additive
`DataKey::PotTerms(session_id)` key. `resolve` uses that snapshot, so a later
`set_fee` cannot change the payout quoted to players when the pot opened.

- **New pots (version 1):** the terms are fixed at `open_pot`. `get_pot_terms`
  returns the snapshot and the `Resolved` event reports the fee that was
  actually charged.
- **Existing pots (legacy fallback):** pots stored before this change have no
  `PotTerms` key. The `Pot` struct layout is unchanged, so they remain readable.
  `get_pot_terms` returns version `0` with the current configuration, and
  `resolve` uses that current configuration - the same behaviour those pots had
  before. No data migration is needed; the fallback applies automatically until
  the pot settles.
- **In-place upgrade:** additive `DataKey` and a new entry point, with no change
  to existing stored structs, so this can ship with `upgrade` (see the checklist
  above).

## Runbook: in-place upgrade

Variables used below:

```sh
NETWORK=testnet                 # testnet | futurenet | mainnet
ADMIN=<stellar CLI identity of the admin, or the multisig signing flow>
CONTRACT_ID=$(jq -r ".deployments.\"$NETWORK\".contractId" pvp-escrow/deployments.json)
```

## Local upgrade fixture

Fresh-deployment tests start from empty storage, so they cannot show that pots
opened by an earlier release keep working after `upgrade`. The upgrade fixture
does: it deploys a **pinned previous Wasm**, seeds representative in-flight
pots, upgrades the same contract address to the current build, and then drives
those pots to settlement.

### Pinned previous Wasm

The fixture never builds the old contract from a moving branch. It uses one
artifact, recorded in `contracts/pvp-escrow/fixtures/upgrade/previous-wasm.json`:

| Field | Meaning |
|---|---|
| `sourceCommit` | full 40-character commit SHA of the previous release |
| `wasmSha256` | SHA-256 of the exact `.wasm` bytes the fixture deploys |
| `wasmPath` | path of the checked-in artifact, or `null` when it is fetched |
| `fetchUrl` | release asset URL used when the artifact is not checked in |

The artifact is **checked in** at
`contracts/pvp-escrow/fixtures/upgrade/pvp_escrow_previous.wasm` (a few hundred
KB, so it stays in the repo and the fixture runs offline). If the file is
missing, the fixture fetches `fetchUrl` and verifies it against `wasmSha256`
before deploying; a mismatch fails the test rather than silently testing a
different contract. Bumping the pin is a deliberate commit that updates
`sourceCommit`, `wasmSha256` and the artifact together, and the PR must state
which storage-compatibility boxes above the new release ticks.

The fixture asserts the pin before it does anything else:

```sh
sha256sum contracts/pvp-escrow/fixtures/upgrade/pvp_escrow_previous.wasm
# must equal wasmSha256 in previous-wasm.json
```

### Seeded in-flight pots

Before the upgrade, the fixture opens three pots against the pinned Wasm, one
for each state a live deployment can be caught in:

| Scenario | Seeded state | Checked after upgrade |
|---|---|---|
| Open | pot created, no stakes | `get_pot` returns the same participants, token and deadline; a new stake still succeeds |
| Partially funded | pot created, one of two players staked | the existing stake is intact; the second player can still stake |
| Fully funded | pot created, both players staked | `resolve` pays the winner from the existing deposits |

Every scenario also records the pot's participants, token address and deadline
before the upgrade and re-reads them afterwards, so a change that drops or
retypes any of them fails the fixture. The fixture then completes **one payout**
(`resolve` on the fully funded pot) and **one refund** (`refund` or
`claim_refund` on a pot whose deadline has passed) without recreating any
deposit: the token balance moves only through the settlement entry points, and
the fixture asserts the contract balance returns to zero.

Run it with:

```sh
cargo test -p pvp-escrow --test upgrade_fixture
```

### 1. Pre-upgrade checklist

- [ ] The change is merged, reviewed and the storage checklist above is ticked
      in the PR.
- [ ] `CHANGELOG.md` has an entry and `Cargo.toml`'s version is bumped.
- [ ] `cargo test --workspace` and the Wasm-based tests pass
      (`cargo build --target wasm32v1-none --release && cargo test -p pvp-escrow -- --ignored`).
- [ ] The same Wasm has been upgraded on **testnet** first, with a pot opened
      before the upgrade and resolved after it.
- [ ] You know the currently live hash (for rollback):
      `jq -r ".deployments.\"$NETWORK\".wasmHash" pvp-escrow/deployments.json`.
- [ ] Game-server operators are told the time window. Optional: `pause` first
      so no new pots open during the switch (in-flight pots keep settling).

### 2. Build and upload

From a clean checkout of the release commit:

```sh
cd contracts
cargo build --locked --target wasm32v1-none --release -p pvp-escrow
sha256sum target/wasm32v1-none/release/pvp_escrow.wasm   # note it

NEW_HASH=$(stellar contract upload \
  --wasm target/wasm32v1-none/release/pvp_escrow.wasm \
  --source-account "$ADMIN" --network "$NETWORK")
echo "$NEW_HASH"   # must equal the sha256 above
```

Uploading only stores the code; nothing changes yet.

### 3. (Optional) pause

```sh
stellar contract invoke --id "$CONTRACT_ID" --source-account "$ADMIN" --network "$NETWORK" -- pause
```

### 4. Upgrade

```sh
stellar contract invoke --id "$CONTRACT_ID" --source-account "$ADMIN" --network "$NETWORK" \
  -- upgrade --new_wasm_hash "$NEW_HASH"
```

With a multisig admin, build this transaction with `--build-only`, collect the
signatures, and submit it with `stellar tx send`.

### 5. Verify

```sh
stellar contract fetch --id "$CONTRACT_ID" --network "$NETWORK" -o live.wasm
sha256sum live.wasm                                   # == NEW_HASH
stellar contract invoke --id "$CONTRACT_ID" --network "$NETWORK" -- get_config
stellar contract invoke --id "$CONTRACT_ID" --network "$NETWORK" -- is_paused
```

Then read one live pot (`get_pot --session_id <hex>`) and check it decodes.
Unpause if you paused. Update `deployments.json` (`wasmHash`, `commit`,
`deployedAt`) in a PR.

### 6. Rollback

The previous Wasm is still on the network, so rolling back is another upgrade
to the old hash recorded in `deployments.json`:

```sh
stellar contract invoke --id "$CONTRACT_ID" --source-account "$ADMIN" --network "$NETWORK" \
  -- upgrade --new_wasm_hash "$PREVIOUS_HASH"
```

This is only safe if the new code wrote nothing the old code can't read. The
storage checklist (additive changes only) is what guarantees that, so don't
roll back a release that added a stored field the old code doesn't know.

## Breaking changes: new deployment and drain

1. Deploy the new contract with `deploy-contract.yml` and record it.
2. `pause` the **old** contract: no new pots or stakes, while `resolve`,
   `refund` and `claim_refund` keep working.
3. Point the game server (`escrowContractId`) at the new contract for new
   wagers; keep a reconciler on the old one until it is empty.
4. Settle every remaining old pot: resolve or refund through the game server,
   or wait for the deadline so players can `claim_refund`. The old contract's
   token balance must reach 0.
5. Record the old contract as retired in `deployments.json`.

Never move funds between contracts with an admin call: every stake must leave
the old contract through `resolve`, `refund` or `claim_refund`, so it only
ever goes to a player of that pot.
