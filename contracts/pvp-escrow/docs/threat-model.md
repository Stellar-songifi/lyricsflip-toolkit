# pvp-escrow: threat model and known limitations

The scope document for a security review of the `pvp-escrow` contract, version
0.3.0. It is meant to be usable without reading the source first.

> **Unaudited.** Do not hold more than test amounts on mainnet until the review
> in [Review gate](#review-gate) is done.

## Scope

| In scope | Out of scope |
|---|---|
| `contracts/pvp-escrow/src/lib.rs` | The game server, SDK and apps (see the [toolkit threat model](../../../docs/threat-model.md)) |
| The release build profile in `contracts/Cargo.toml` | `contracts/test-fixtures/` (test only) |
| Deployment and upgrade procedure ([upgrade.md](upgrade.md)) | The Soroban host, `soroban-sdk` and the Stellar network |

## What the contract does

It escrows equal stakes from two players for a match decided off-chain. A pot is
keyed by a 16-byte `session_id` and holds one token.

```
open_pot ──> Open ──(both stake)──> Staked ──resolve──> Resolved
               │                      │
               └──────── refund, or claim_refund of every stake ──> Refunded
```

Each pot has a `deadline_ledger`. After it, no more stakes are accepted and each
player may take their own stake back.

## Assets

- Token balances the contract holds for unsettled pots.
- Control of the contract: its code, admin, resolver, fee and token allowlist.

## Actors and authority

Every state-changing entry point requires an authorisation. The admin and
resolver are read from storage, never from arguments.

| Entry point | Required authorisation | Effect |
|---|---|---|
| `__constructor(admin, resolver, token)` | `admin` argument | Runs once, at deployment. |
| `set_resolver` | admin | Replaces the resolver immediately, for existing pots too. |
| `propose_admin` | admin | Records a candidate. No authority moves. |
| `accept_admin` | proposed admin | Candidate becomes admin. |
| `set_fee` | admin | Sets the fee (0–10%) and recipient. |
| `allow_token`, `disallow_token` | admin | Edits the allowlist (at most 20 tokens). |
| `pause`, `unpause` | admin | Blocks or restores `open_pot` and `stake`. |
| `upgrade` | admin | Replaces the contract code immediately. |
| `open_pot` | resolver | Creates a pot. Moves no funds. |
| `resolve` | resolver | Pays a fully staked pot to one of its players, less the fee. |
| `refund` | resolver | Returns every stake in a pot to its owner. |
| `stake` | the `player` argument, who must be in the pot | Moves that player's stake in. |
| `claim_refund` | the `player` argument, who must be in the pot | After the deadline, returns that player's stake. |
| `get_pot`, `get_config`, `is_paused`, `pending_admin` | none | Read only. They may extend storage lifetime. |

### Admin

Fully trusted. **The contract does not defend against a malicious or
compromised admin.**

- **Can:** everything in the table marked admin. In particular it can upgrade to
  code that transfers every balance anywhere, or make itself the resolver and
  settle every fully staked pot for a player it controls (it can only choose
  between the pot's two players unless it upgrades).
- **Cannot,** while the current code runs: call `stake` or `claim_refund` for a
  player, or pay a pot to an address outside it (other than the fee).

### Resolver

A hot key held by the game server. **Assumed compromisable.**

- **Can:** open pots naming any two addresses and any allowed token; resolve a
  fully staked pot in favour of either player, including the wrong one, before
  or after the deadline; refund any unsettled pot at any time.
- **Cannot:** pay anyone but the pot's two players (and the admin-set fee
  recipient); resolve a pot missing a stake; settle a pot twice; move a
  player's tokens into escrow; change a pot's players, amount or token; use any
  admin function.

### Player A and player B

Untrusted, and symmetric.

- **Can:** stake into their own pot before its deadline, once; after the
  deadline, reclaim their own stake while the pot is unsettled. No resolver or
  server is needed to reclaim.
- **Cannot:** choose a winner; reclaim before the deadline; touch the other
  player's stake; withdraw after the pot is resolved or refunded.

### Anyone

- **Can:** read state; deploy a separate copy of the contract under their own
  admin.
- **Cannot:** change the state of this deployment's pots or settings, apart from
  extending storage lifetime through reads.

## Properties to verify

1. A stake leaves the contract only to the player who made it, or through
   `resolve` to a player of that pot and the fee recipient.
2. `payout + fee` equals `2 × stake_amount`, and `fee` is at most 10% of it.
3. A pot's status only moves forward; no pot pays out more than it took in.
4. Pots never use each other's funds, whether or not they share a token.
5. Without the resolver, a player can always recover their stake after the
   deadline, provided the token transfers (see limitations).
6. Doubling a stake cannot overflow: `open_pot` bounds `stake_amount` to
   `i128::MAX / 2`, and `resolve` also uses `checked_mul`.

Properties 1–3 are exercised by `src/proptest_model.rs` over a single token with
small stakes.

The contract updates pot state after its token transfers. It relies on the
Soroban host refusing reentrant calls.

## Explicitly out-of-scope trust assumptions

These are accepted, not defended against.

- **A malicious admin.** See above. Mitigation is operational: use a multisig.
  There is no timelock on `upgrade`, `set_resolver` or `set_fee`.
- **A malicious or faulty token contract.** An allowed token's code decides what
  a "transfer" does: it can report success without moving funds, take a
  transfer fee, rebase, freeze addresses or always fail. The contract records
  the nominal amount and does not check balances. With a token that delivers
  less than the nominal amount, pots in that token can draw on each other's
  funds. Pots in other tokens use other balances. The admin must vet each token
  before `allow_token`.
- **A resolver opening pots for non-real players,** or for matches that never
  happened, or with unfair amounts. No funds move without each player's own
  `stake` authorisation, so players (and their wallets) must check the pot's
  opponent, token and amount before signing. The `stake` arguments name only the
  pot and the player; the token and amount appear in the nested `transfer`
  authorisation and in `get_pot`.
- **A dishonest match result.** The winner is decided off-chain and the contract
  cannot check it.

## Known limitations

| Limitation | Consequence |
|---|---|
| The losing player can wait out the resolver | If `resolve` hasn't landed by the deadline, either player may `claim_refund`, after which `resolve` is refused for good. Choose a timeout comfortably longer than a match plus settlement delays. |
| The resolver can resolve after the deadline | A late `resolve` and a `claim_refund` race; whichever is applied first wins. |
| Fee is read at `resolve` time | The admin can change the fee (up to 10%) on pots that are already staked. |
| Fee recipient must be able to receive every allowed token | For classic assets it needs a trustline per asset. Otherwise `resolve` fails for those pots whenever a fee is due. |
| Very large stakes with a fee | `resolve` computes `pot_total × fee_bps` in `i128`. Above `i128::MAX / (2 × fee_bps)` per stake it returns `InvalidStakeAmount` until the fee is lowered or removed; refunds still work. |
| `refund` is all-or-nothing | If a transfer to one player fails (removed trustline, frozen account), neither is refunded. Each player can still `claim_refund` after the deadline. |
| A player who cannot receive the token | Their `claim_refund`, or a `resolve` in their favour, fails until they can. |
| `disallow_token` only affects new pots | Open pots in that token can still be staked and settled. `pause` stops stakes in every token. |
| `pause` does not stop settlement | `resolve`, `refund` and `claim_refund` always run. It does not contain a stolen resolver key: rotate it with `set_resolver`. |
| One token per pot | Both players stake the same token and amount. |
| Archived storage | Pot entries are extended to about 45 days on access. An untouched older entry must be restored before use; funds are not lost. |
| Upgrading from 0.2.x | Storage is incompatible. 0.3.0 needs a new deployment and a drain, not `upgrade`. |

No longer limitations: there is now a pause (#73), a two-step admin transfer
(#72) and support for several stake tokens per deployment (#81). All three are
in scope for review.

## Review gate

**No mainnet deployment beyond test amounts until a security review against this
document is complete.**

Status: **not yet scheduled.**

- [ ] Reviewer (external firm, or an internal reviewer who did not write the code):
- [ ] Review date:
- [ ] Commit and Wasm sha256 reviewed:
- [ ] Findings recorded, and each one fixed or accepted:
- [ ] Admin of the mainnet deployment is a multisig:

Review this document again whenever an entry point, authorisation rule or stored
type changes.
