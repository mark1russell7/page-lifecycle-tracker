---
"page-lifecycle-tracker": patch
---

The new entry `page-lifecycle-tracker/live-mark` keeps a live mark of each load in `localStorage`. At the next load, `collectStale()` gives a verdict and a basis for each stale mark: a crash or a discard of the same tab, or the weaker evidence of a different tab.
