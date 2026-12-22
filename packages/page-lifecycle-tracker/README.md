# page-lifecycle-tracker

[![npm](https://img.shields.io/npm/v/page-lifecycle-tracker)](https://www.npmjs.com/package/page-lifecycle-tracker)
[![CI](https://github.com/mark1russell7/page-lifecycle-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/mark1russell7/page-lifecycle-tracker/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/page-lifecycle-tracker)](https://github.com/mark1russell7/page-lifecycle-tracker/blob/main/LICENSE)

`page-lifecycle-tracker` follows the state of a web page in the [Page Lifecycle API](https://developer.chrome.com/docs/web-platform/page-lifecycle-api): `active`, `passive`, `hidden`, `frozen` and `terminated`. It is for libraries that measure a page and send telemetry, for example real-user monitoring and OpenTelemetry exporters.

The website has a live state diagram of your own tab, guides and the API reference: <https://mark1russell7.github.io/page-lifecycle-tracker/>.

```ts
import { getPageLifecycle } from "page-lifecycle-tracker";

const lifecycle = getPageLifecycle();

lifecycle.subscribe(({ from, to, trigger }) => {
  console.log(`${from} → ${to} (${trigger})`); // active → hidden (visibilitychange)
});
```

## Why this library

- **One tracker for the page.** `getPageLifecycle()` gives the same tracker to each library of the page, also to two copies of the package. Thus the libraries see the same transitions in the same sequence.
- **Monitors before exporters.** A subscriber in the `export` phase starts after all subscribers in the `observe` phase. Thus the final values of the monitors go into the last export of the page, in each browser. Chromium starts the `pagehide` listeners of `window` in the sequence of their registration. An exporter that listens to `pagehide` itself can send the data before the monitors record it.
- **The back/forward cache.** A `pagehide` with `persisted` gives the state `frozen`. A restore (`pageshow` with `persisted`) is always a transition, also when the state does not change.
- **The time of the event.** Each transition has the `timeStamp` of its browser event, not the time at which the script handled it.
- **Marks.** `mark()` and `resolve()` give the transitions of a measurement window. A monitor can discard a sample when the page was hidden or frozen during the window.
- **No dependencies.** The package is small, and it has no side effects at import.

## Install

```sh
npm install page-lifecycle-tracker
```

The package is an ES module. It operates in all browsers that have the `visibilitychange` event.

## Use

### Follow the state

```ts
import { getPageLifecycle, isVisibleState } from "page-lifecycle-tracker";

const lifecycle = getPageLifecycle();
if (!isVisibleState(lifecycle.getState())) pauseAnimations();

const unsubscribe = lifecycle.subscribe(({ to }) => {
  if (isVisibleState(to)) resumeAnimations();
  else pauseAnimations();
});
```

`getState()` reads `document.visibilityState` again at each call. The browser changes `visibilityState` before it sends `visibilitychange`, thus a timer callback between the two also sees the page as hidden.

### Send telemetry at the end of the page

```ts
lifecycle.subscribe(({ to }) => {
  if (to === "hidden" || to === "frozen") exporter.flush();
  if (to === "terminated") exporter.shutdown();
}, { phase: "export" });
```

The `observe` subscribers of the same transition start first, whatever the sequence of the subscriptions.

### Discard the samples of a window with a change of state

```ts
import { summarizeTransitions } from "page-lifecycle-tracker";

const mark = lifecycle.mark();
const start = performance.now();
await measure();
const changes = summarizeTransitions(lifecycle.resolve(mark));
if (changes.wasHidden || changes.wasFrozen) discardSample();
```

Resolve or cancel each mark. The tracker keeps the transitions only while a mark is open.

### Handle an event first

An exporter that must keep its own `pagehide` listener can give the event to the tracker first:

```ts
addEventListener("pagehide", (event) => {
  lifecycle.handle(event); // the subscribers record the end of the page now
  exporter.shutdown();
});
```

The tracker handles each event object one time. Its own listener then ignores the event.

### Find a crash at the next load

A crashed tab sends no telemetry. The entry `page-lifecycle-tracker/live-mark` keeps a live mark of each load in `localStorage`. A clean end removes the mark. Thus the next load finds the mark of a crash or a discard.

```ts
import { startLiveMark } from "page-lifecycle-tracker/live-mark";

const live = startLiveMark({
  sample: () => ({ domNodes: document.getElementsByTagName("*").length }),
  onRevived: (mark) => send({ event: "page.crash.retracted", id: mark.id }),
});
live?.action("zoom"); // a short token, never typed text

for (const { verdict, basis, probe, mark, age } of (await live?.collectStale()) ?? []) {
  send({ event: `page.${verdict}`, basis, probe, id: mark.id, path: mark.path, state: mark.state, age });
}
```

The mark holds the path with no query string and no hash, and the time of the last beat. It also holds the state (`visible`, `hidden` or `frozen`), the sample and the kinds of the last actions.

With the option `trace`, the mark also holds the ids of the last active trace. Thus the report of a crash can link to the trace of the last work of the load:

```ts
import { trace } from "@opentelemetry/api";
import { startLiveMark } from "page-lifecycle-tracker/live-mark";

startLiveMark({ trace: () => trace.getActiveSpan()?.spanContext() });
```

- The live mark reads the function at each write and at each `action()`. It keeps the last valid ids, because a beat of the timer has no active trace.
- An id that is not a valid id of W3C Trace Context does not go into the mark.

| Mark | Verdict | Basis | When |
|---|---|---|---|
| Of the same tab, and `document.wasDiscarded` is true | `discard` | `wasDiscarded` | At once, after a probe |
| Of the same tab, hidden or frozen, in a browser with no `document.wasDiscarded` | `discard` | `inferred` | At once, after a probe |
| Of the same tab, other cases | `crash` | `same-tab` | At once, after a probe |
| Of a different tab, visible | `crash` | `other-tab` | After 3 beats and a probe |
| Of a different tab, hidden | `crash` | `other-tab` | After 15 minutes and a probe |
| Of a different tab, frozen | `discard` | `other-tab` | After 24 hours and a probe |
| Visible, of a load that holds its Web Lock, but does not answer | `hang` | `same-tab` or `other-tab` | One report for each hang. The mark stays |
| Hidden or frozen, of a load that holds its Web Lock | no report | | The load is alive. A suspended or frozen tab answers no ping |
| In the back/forward cache | no report | | Removed after 24 hours |

- Each tab keeps the id of its last load in `sessionStorage`. The `same-tab` evidence is strong. The `other-tab` evidence is weaker.
- A duplicated tab copies `sessionStorage`. Thus the classifier also probes a mark of the same tab, because its load can be alive in the original tab.
- The probe: where the browser has Web Locks, each load holds the lock `plt.live.load:<id>` while it is alive. A free lock tells that the load ended (`probe: "lock"`). Without the lock, the classifier pings the load on a `BroadcastChannel` and waits one beat (`probe: "ping"`).
- A visible load that holds its lock, but does not answer the ping, is a `hang`. The lock of a crashed load can stay held for a short time. Thus for a load of the same tab, the classifier looks again at its next collection. A long hang of the main thread looks like a crash where the browser has no Web Locks.
- Chrome throttles the timers of a hidden tab, and a frozen tab operates no timers. Thus a hidden or frozen mark of a different tab becomes stale only after a long time.
- The classifier removes each mark that it reports as a crash or a discard. A load that continues after a report writes its mark again with `revived: true`, and starts `onRevived`. Send a retraction of the report from it.
- With Web Locks, the classifier takes the lock `plt.live.claim:<key>` for each mark. Thus each mark gets one report at most. Without Web Locks, this is a best effort.
- A held lock can stop the back/forward cache. Thus a load releases its lock at a `pagehide` with `persisted`, and takes it again after the restore.
- `startLiveMark()` gives `undefined` where there is no `document` or no `localStorage`. Its beat timer and its channel do not keep a process alive.

## API

| Export | What it does |
|---|---|
| `getPageLifecycle(options?)` | Gives the shared tracker of the page. The first use makes it with `options`. |
| `createPageLifecycle(options?)` | Makes a new tracker that the page does not share. The defaults are `document`, `globalThis` and `performance`. |
| `PageLifecycle` | The tracker: `getState()`, `subscribe(listener, { phase })`, `mark()`, `resolve(mark)`, `cancel(mark)`, `handle(event)`, `dispose()`. |
| `isVisibleState(state)` | True for `active` and `passive`. |
| `summarizeTransitions(transitions)` | Gives `wasHidden`, `wasFrozen`, `wasTerminated`, `wasRestoredFromBFCache`, `wasFocused`, `wasBlurred` and `transitionCount`. |
| `eventTime(event, now)` | The `timeStamp` of an event, or `now` when the time stamp is not in `performance.now()` time. |
| `resetSharedPageLifecycle()` | Removes and disposes of the shared tracker. Tests use it. |

The entry `page-lifecycle-tracker/live-mark`:

| Export | What it does |
|---|---|
| `startLiveMark(options?)` | Starts the live mark of the load. Gives a handle: `loadId`, `previousLoadId`, `wasDiscarded`, `action(kind)`, `beat()`, `collectStale()`, `isRevived()`, `stop()`. |
| `classifyStaleMark(mark, context)` | Gives the decision about a mark of a different load: `keep`, `clear` or `check`. It has no side effects. |
| `parseLiveMark(text)` | Reads a mark from its JSON text. |
| `cleanPath(path)` | Removes the query string and the hash of a path. |

## The states

| State | Meaning | Triggers into the state |
|---|---|---|
| `active` | The page is visible and has the input focus. | `focus`, `visibilitychange`, `pageshow` |
| `passive` | The page is visible, but another window or frame has the focus. | `blur`, `visibilitychange`, `pageshow` |
| `hidden` | The page is not visible. | `visibilitychange`, `resume` |
| `frozen` | The browser stopped the tasks of the page, or the page is in the back/forward cache. | `freeze`, `pagehide` with `persisted` |
| `terminated` | The page unloads. | `pagehide` without `persisted` |

Only Chromium sends `freeze` and `resume`. In Firefox and Safari, the page becomes `frozen` only at a `pagehide` with `persisted`. The tracker does not listen to `beforeunload` or `unload`, because they can stop the back/forward cache.

## Origin

The tracker comes from [lag](https://github.com/mark1russell7/lag), a library that measures the lag of the main thread in browsers. The tests of lag operate it in Chromium, Firefox, WebKit, Chrome, Safari and Safari on iOS.

## License

MIT
