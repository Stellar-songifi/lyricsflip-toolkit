---
'@lyricsflip-toolkit/server': minor
---

Operator tooling for `failed` wagers: `listFailed`, `retrySettlement`, `forceRefund` and
`markResolvedManually`, `/ops/wagers` routes behind the `authorizeOperator` option, the `pvp-ops`
CLI and a `pvp_wager_audit` table.

NestJS, TypeORM and `@stellar/stellar-sdk` are peer dependencies. `onEvent` is called inline after
each status change; the unfinished outbox options (`outbox`, `synchronousEmit`) are removed.
