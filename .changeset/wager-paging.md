---
'@lyricsflip-toolkit/server': minor
---

**Breaking:** `GET /wagers` returns `{ items, nextCursor }` and `WagerService.listForPlayer` takes a
query object and returns a page. Filter with `status`, `matchId`, `limit` (max 100) and `cursor`. Set
`legacyWagerListArray: true` to keep the plain array over HTTP for one more release. Run the new
migrations.
