---
'@lyricsflip-toolkit/server': minor
---

**Breaking:** audit history is now paged. `WagerService.auditTrail` and `GET /ops/wagers/:id/audit` return `{ items, nextCursor }`, ordered oldest first by `(createdAt, id)`, with `limit` 1–100 (default 50) and a `cursor` from the previous page. `pvp-ops audit` accepts `--limit` and `--cursor`. Run the new migration for the `(wagerId, createdAt, id)` index.
