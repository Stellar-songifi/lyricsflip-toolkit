---
'@lyricsflip-toolkit/server': patch
---

Reconcile attempts are now claimed conditionally on the attempt version a worker loaded. Overlapping manual and background checks on the same attempt produce one schedule and one follow-up settlement submission, and a late worker never overwrites a terminal state.
