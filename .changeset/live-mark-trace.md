---
"page-lifecycle-tracker": patch
---

The live mark can hold the ids of the last active trace. The new option `trace` of `startLiveMark()` gives them, and the report of a crash, a discard or a hang has them in `mark.trace`. The option is optional, and a mark without it does not change. Before 1.0.0, a new feature is a patch.
