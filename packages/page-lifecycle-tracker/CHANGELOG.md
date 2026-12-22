# page-lifecycle-tracker

## 0.1.5

### Patch Changes

- abb9878: The package comes from a build with newer versions of the build tools. The API report now includes the type `LiveMarkTrace`, which the package had before.

## 0.1.4

### Patch Changes

- 74ffdf0: The live mark can hold the ids of the last active trace. The new option `trace` of `startLiveMark()` gives them, and the report of a crash, a discard or a hang has them in `mark.trace`. The option is optional, and a mark without it does not change. Before 1.0.0, a new feature is a patch.

## 0.1.3

### Patch Changes

- 0a13328: The new entry `page-lifecycle-tracker/live-mark` keeps a live mark of each load in `localStorage`. At the next load, `collectStale()` gives a verdict, a basis and a probe for each stale mark: a crash, a discard or a hang. Where the browser has Web Locks, a lock of each load tells if the load is alive, and a claim lock gives each mark one report at most. A load that continues after a report writes its mark again with `revived`.
