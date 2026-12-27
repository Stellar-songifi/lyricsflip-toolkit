# Decision: keep the hand-written client

**Status:** accepted, 2026-11-28 (#82).

## Question

Should `PvpEscrowClient` be replaced by the output of
`stellar contract bindings typescript`?

## Decision

No. Keep the hand-written client and check it against generated bindings in CI.

## Why

- The client does much more than encode calls: it submits resolver calls in
  sequence, builds and verifies player-signed stakes and authorisation entries
  (`assertIsStake`, `assertIsStakeAuth`), and decodes pots into stroop strings.
  Bindings would replace only the encoding and decoding, so most of the file
  would remain as a wrapper around them.
- The generated package exposes `Buffer` and `bigint` types and assigns a global
  `Buffer` in browsers. The SDK also runs on React Native and avoids Node
  globals (`test/no-node-globals.spec.ts`).
- Generated code would have to be committed and regenerated with every contract
  change, or built with the Stellar CLI and the Rust toolchain in every Node
  build.
- The risk that motivated the question, silent drift, is covered by
  `contracts/scripts/check-sdk-bindings.mjs`.

## What the check covers

Error names and codes, the fields and types of `Pot` and `Config`, and
`PotStatus` order. It does **not** cover entry point arguments, events or
constants such as `MAX_FEE_BPS`; those still need review.

## Revisit when

The client gains many more entry points, or argument encoding drifts in a way
tests don't catch.
