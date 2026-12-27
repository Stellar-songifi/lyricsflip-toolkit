---
'@lyricsflip-toolkit/sdk': minor
'@lyricsflip-toolkit/server': minor
---

Players can reclaim a stuck stake through the server: `POST /wagers/:id/claim-refund-transaction`
and `POST /wagers/:id/claim-refund`. The SDK adds `assertIsClaimRefund`. Custom `EscrowGateway`
implementations must add `buildClaimRefund`, `submitClaimRefund` and `currentLedger`.
