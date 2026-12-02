# page-lifecycle-tracker

## 0.1.3

### Patch Changes

- 0a13328: The new entry `page-lifecycle-tracker/live-mark` keeps a live mark of each load in `localStorage`. At the next load, `collectStale()` gives a verdict, a basis and a probe for each stale mark: a crash, a discard or a hang. Where the browser has Web Locks, a lock of each load tells if the load is alive, and a claim lock gives each mark one report at most. A load that continues after a report writes its mark again with `revived`.
