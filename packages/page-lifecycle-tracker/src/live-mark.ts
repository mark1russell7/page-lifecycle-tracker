import type { PageLifecycle } from "./page-lifecycle.ts";
import { getPageLifecycle } from "./shared.ts";
import type { LifecycleDocument, LifecycleState, LifecycleWindow, StateTransition } from "./types.ts";

/**
 * The state of a page in its live mark. `visible` is `active` or `passive`.
 * A frozen page operates no timers, and the browser throttles the timers of a
 * hidden page.
 */
export type LiveMarkState = "visible" | "hidden" | "frozen";

/**
 * The trace of the last work of a load, as the ids of W3C Trace Context in
 * lower case. The page that reports a crash uses it to link the report to the
 * trace.
 */
export type LiveMarkTrace = {
  /** The trace id: 32 hex digits. */
  traceId: string;
  /** The span id: 16 hex digits. */
  spanId?: string;
};

/**
 * The live mark of one load of a page. The page writes it in `localStorage`
 * at the start, at each beat and at each change of state. A clean end
 * removes it. Thus a mark that stays after its load ends tells about a crash
 * or a discard.
 */
export type LiveMark = {
  /** The version of the format. */
  v: 1;
  /** The random id of the load. */
  id: string;
  /** The path of the page, with no query string and no hash. */
  path: string;
  /** The wall time of the start of the load, in Unix milliseconds. */
  start: number;
  /** The wall time of the last write, in Unix milliseconds. */
  beat: number;
  state: LiveMarkState;
  /** True when a `pagehide` with `persisted` put the page into the back/forward cache. */
  bfcache?: true;
  /** True when the load holds its Web Lock. Then the lock tells if the load is alive. */
  lock?: true;
  /**
   * True when a different load reported this mark, but the load continued.
   * For example, the main thread hung for a long time, or the browser suspended the tab.
   */
  revived?: true;
  /** The small sample of the caller at the last write, for example the heap size in MB. */
  sample?: Record<string, number>;
  /** The kinds of the last actions, oldest first. A kind is a short token. It is not typed text. */
  actions?: string[];
  /** The last trace that the option `trace` gave. */
  trace?: LiveMarkTrace;
  /** The load id of a page that examines this mark at this time. */
  claim?: string;
  /** The beat of a hang that a different load reported. The next write of the owner removes it. */
  hang?: number;
};

/**
 * The verdict about a stale mark. A `hang` is a load that holds its Web Lock
 * but does not answer. Its mark stays.
 */
export type StaleVerdict = "crash" | "discard" | "hang";

/**
 * The basis of a verdict.
 * - `wasDiscarded`: the same tab loads again, and `document.wasDiscarded` is true.
 * - `same-tab`: the same tab loads again with no discard. This evidence is strong.
 * - `inferred`: the same tab loads again. The browser has no `document.wasDiscarded`, and the page was not visible.
 * - `other-tab`: the mark is of a different tab. This evidence is weaker.
 */
export type StaleBasis = "wasDiscarded" | "same-tab" | "inferred" | "other-tab";

/** The probe that found the end of the load: its Web Lock is free, or it did not answer a ping. */
export type StaleProbe = "lock" | "ping";

/** The report of one stale mark. */
export type StaleMarkReport = {
  verdict: StaleVerdict;
  basis: StaleBasis;
  probe: StaleProbe;
  /** The mark as its load wrote it last. */
  mark: LiveMark;
  /** The time from the last write of the mark to the classification, in milliseconds. */
  age: number;
};

/** The facts of the new load that the classifier uses. */
export type StaleMarkContext = {
  /** The wall time, in Unix milliseconds. */
  now: number;
  /** The id of the last load of this tab, from `sessionStorage`. */
  previousLoadId?: string | undefined;
  /** The value of `document.wasDiscarded` in the new load. It is `undefined` when the browser does not have it. */
  wasDiscarded: boolean | undefined;
  /** The age after which a visible mark of a different tab is stale. */
  visibleStaleMs: number;
  /** The age after which a hidden mark of a different tab is stale. */
  hiddenStaleMs: number;
  /** The age after which a frozen mark, or a mark in the back/forward cache, is stale. */
  frozenStaleMs: number;
};

/**
 * The decision about a mark.
 * - `keep`: the load can be alive. Examine the mark again at a later load.
 * - `clear`: the load ended normally. Remove the mark with no report.
 * - `check`: probe the load. Report the verdict only when the load does not answer.
 */
export type StaleMarkDecision =
  | { action: "keep" }
  | { action: "clear" }
  | { action: "check"; verdict: Exclude<StaleVerdict, "hang">; basis: StaleBasis };

/**
 * This function classifies a mark of a different load. It has no side
 * effects. A mark of the back/forward cache ends normally when the browser
 * removes the page from the cache. Thus an old one gets `clear`.
 *
 * A mark of the same tab gets `check` at once. A duplicated tab copies
 * `sessionStorage`, thus the load of the same tab can be alive in the
 * original tab.
 */
export function classifyStaleMark(mark: LiveMark, context: StaleMarkContext): StaleMarkDecision {
  const age = context.now - mark.beat;
  if (mark.bfcache === true) return age > context.frozenStaleMs ? { action: "clear" } : { action: "keep" };
  if (mark.id === context.previousLoadId) {
    if (context.wasDiscarded === true) return { action: "check", verdict: "discard", basis: "wasDiscarded" };
    if (context.wasDiscarded === undefined && mark.state !== "visible") return { action: "check", verdict: "discard", basis: "inferred" };
    return { action: "check", verdict: "crash", basis: "same-tab" };
  }
  const limit =
    mark.state === "visible" ? context.visibleStaleMs : mark.state === "hidden" ? context.hiddenStaleMs : context.frozenStaleMs;
  if (!(age > limit)) return { action: "keep" };
  // The browser discards frozen tabs. A hidden tab ends with a pagehide event, also when it closes.
  return { action: "check", verdict: mark.state === "frozen" ? "discard" : "crash", basis: "other-tab" };
}

/** The part of `localStorage` that the live mark uses. */
export type LiveMarkStorage = {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/** The part of `sessionStorage` that the live mark uses. */
export type LiveMarkSessionStorage = Pick<LiveMarkStorage, "getItem" | "setItem">;

/** The part of a `BroadcastChannel` that the live mark uses. */
export type LiveMarkChannel = {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data?: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data?: unknown }) => void): void;
  close(): void;
};

/** The part of `navigator.locks` (the Web Locks API) that the live mark uses. */
export type LiveMarkLocks = {
  request(name: string, options: { ifAvailable?: boolean }, callback: (lock: unknown) => unknown): Promise<unknown>;
  query(): Promise<{ held?: ReadonlyArray<{ name?: string }> }>;
};

/** The timer functions that the live mark uses. */
export type LiveMarkTimers = {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(callback: () => void, ms: number): unknown;
};

/** The part of `document` that the live mark uses. */
export type LiveMarkDocument = LifecycleDocument & { wasDiscarded?: boolean };

export type LiveMarkOptions = {
  /** The prefix of the storage keys, the lock names and the name of the channel. The default is `plt.live.`. */
  prefix?: string;
  /** The time between two beats, in milliseconds. The default is 5000. */
  beatMs?: number;
  /** The age after which a hidden mark of a different tab is stale. The default is 15 minutes. */
  hiddenStaleMs?: number;
  /** The age after which a frozen mark is stale. The default is 24 hours. */
  frozenStaleMs?: number;
  /** The time that the classifier waits for the answer to a ping. The default is `beatMs`. */
  pingTimeoutMs?: number;
  /** This function gives the small sample of each write. Keep it fast. */
  sample?: () => Readonly<Record<string, number>> | undefined;
  /** The number of action kinds in the mark. The default is 5. */
  maxActions?: number;
  /**
   * This function gives the ids of the active trace. The live mark reads it at
   * each write and at each action, and it keeps the last valid ids. A beat of
   * the timer has no active trace, so `undefined` does not remove them. Keep
   * it fast.
   */
  trace?: () => { readonly traceId: string; readonly spanId?: string | undefined } | undefined;
  /**
   * The live mark starts this function when a different load reported the
   * mark of this load, but this load continued. Then it writes the mark again
   * with `revived`. A load that ends before its next write starts the
   * function at its end, and writes no mark.
   */
  onRevived?: (mark: LiveMark) => void;
  /** The default is `globalThis.document`. */
  document?: LiveMarkDocument;
  /** The default is `globalThis`. */
  window?: LifecycleWindow;
  /** The default is the shared tracker, `getPageLifecycle()`. */
  lifecycle?: PageLifecycle;
  /** The default is `globalThis.localStorage`. */
  localStorage?: LiveMarkStorage;
  /** The default is `globalThis.sessionStorage`. */
  sessionStorage?: LiveMarkSessionStorage;
  /** The default is `navigator.locks`. Give `null` for no locks. */
  locks?: LiveMarkLocks | null;
  /** This function opens the channel of the pings. The default opens a `BroadcastChannel`. Give `null` for no channel. */
  openChannel?: ((name: string) => LiveMarkChannel) | null;
  /** The default is the timers of `globalThis`. */
  timers?: LiveMarkTimers;
  /** The wall clock, in Unix milliseconds. The default is `Date.now`. */
  now?: () => number;
  /** This function gives the path of the page. The default is `location.pathname`. */
  path?: () => string;
  /** This function gives a new load id. The default is `crypto.randomUUID()`. */
  randomId?: () => string;
};

/** The live mark of the current load, from `startLiveMark`. */
export type LiveMarkHandle = {
  /** The random id of this load. */
  readonly loadId: string;
  /** The id of the last load of this tab, before this load. */
  readonly previousLoadId: string | undefined;
  /** The value of `document.wasDiscarded` at the start. It is `undefined` when the browser does not have it. */
  readonly wasDiscarded: boolean | undefined;
  /** This method records the kind of a user action, for example `zoom`. It ignores a kind that is not a short token. */
  action(kind: string): void;
  /** This method writes the mark at once. */
  beat(): void;
  /**
   * This method classifies the marks of the other loads. It removes each
   * mark that it reports as a crash or a discard. With Web Locks, it reports
   * each mark one time at most. Without them, this is a best effort.
   */
  collectStale(): Promise<StaleMarkReport[]>;
  /** True when a different load reported the mark of this load, and this load wrote it again. */
  isRevived(): boolean;
  /** This method removes the mark and stops the beats. */
  stop(): void;
};

const DEFAULT_PREFIX = "plt.live.";
const DEFAULT_BEAT_MS = 5_000;
const DEFAULT_HIDDEN_STALE_MS = 15 * 60_000;
const DEFAULT_FROZEN_STALE_MS = 24 * 60 * 60_000;
const ACTION_KIND = /^[A-Za-z0-9_.:-]{1,32}$/;
const SAMPLE_KEY = /^[A-Za-z0-9_.-]{1,32}$/;
const TRACE_ID = /^(?!0{32}$)[0-9a-f]{32}$/;
const SPAN_ID = /^(?!0{16}$)[0-9a-f]{16}$/;
const MAX_SAMPLE_KEYS = 8;
const MAX_PATH_LENGTH = 256;
const PING = "plt-live-ping";
const PONG = "plt-live-pong";

type Message = { kind?: unknown; to?: unknown; from?: unknown };

/** This function reads a value, and gives `undefined` when the storage throws. */
function safeGet(storage: Pick<LiveMarkStorage, "getItem">, key: string): string | null | undefined {
  try {
    return storage.getItem(key);
  } catch {
    return undefined;
  }
}

function safeSet(storage: Pick<LiveMarkStorage, "setItem">, key: string, value: string): boolean {
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeRemove(storage: LiveMarkStorage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // The storage is not available. The mark stays for a later load.
  }
}

function keysWithPrefix(storage: LiveMarkStorage, prefix: string): string[] {
  const keys: string[] = [];
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key !== null && key.startsWith(prefix)) keys.push(key);
    }
  } catch {
    // The storage is not available
  }
  return keys;
}

/** This function reads a mark from its JSON text. It gives `undefined` for a text that is not a mark. */
export function parseLiveMark(text: string): LiveMark | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const mark = value as Partial<LiveMark>;
  if (mark.v !== 1 || typeof mark.id !== "string" || typeof mark.path !== "string") return undefined;
  if (typeof mark.beat !== "number" || !Number.isFinite(mark.beat) || typeof mark.start !== "number") return undefined;
  if (mark.state !== "visible" && mark.state !== "hidden" && mark.state !== "frozen") return undefined;
  return mark as LiveMark;
}

/** This function removes the query string and the hash of a path, and limits its length. */
export function cleanPath(path: string): string {
  const end = path.search(/[?#]/);
  return (end >= 0 ? path.slice(0, end) : path).slice(0, MAX_PATH_LENGTH);
}

function markState(state: LifecycleState): LiveMarkState {
  if (state === "hidden") return "hidden";
  if (state === "frozen") return "frozen";
  return "visible";
}

function cleanSample(sample: Readonly<Record<string, number>> | undefined): Record<string, number> | undefined {
  if (!sample) return undefined;
  const result: Record<string, number> = {};
  let count = 0;
  for (const [key, value] of Object.entries(sample)) {
    if (count >= MAX_SAMPLE_KEYS) break;
    if (!SAMPLE_KEY.test(key) || typeof value !== "number" || !Number.isFinite(value)) continue;
    result[key] = value;
    count++;
  }
  return count > 0 ? result : undefined;
}

/** This function gives the valid ids of a trace. It gives `undefined` when the trace id is not valid. */
function cleanTrace(trace: { readonly traceId: string; readonly spanId?: string | undefined } | undefined): LiveMarkTrace | undefined {
  if (!trace || typeof trace.traceId !== "string" || !TRACE_ID.test(trace.traceId)) return undefined;
  const { traceId, spanId } = trace;
  return typeof spanId === "string" && SPAN_ID.test(spanId) ? { traceId, spanId } : { traceId };
}

function unref(handle: unknown): void {
  (handle as { unref?: () => void } | null | undefined)?.unref?.();
}

/** This function gives the mark with no fields of the classifiers. */
function ownFields(mark: LiveMark): LiveMark {
  const own: LiveMark = { ...mark };
  delete own.claim;
  delete own.hang;
  return own;
}

type Globals = {
  document?: LiveMarkDocument;
  localStorage?: LiveMarkStorage;
  sessionStorage?: LiveMarkSessionStorage;
  BroadcastChannel?: new (name: string) => LiveMarkChannel;
  location?: { pathname?: string };
  crypto?: { randomUUID?: () => string };
  navigator?: { locks?: LiveMarkLocks };
} & Partial<LiveMarkTimers>;

/** This function reads a storage of the page. The read throws when the browser blocks the storage. */
function globalStorage<K extends "localStorage" | "sessionStorage">(name: K): Globals[K] | undefined {
  try {
    return (globalThis as Globals)[name];
  } catch {
    return undefined;
  }
}

function defaultRandomId(): string {
  const uuid = (globalThis as Globals).crypto?.randomUUID?.();
  if (uuid) return uuid;
  let id = "";
  for (let index = 0; index < 4; index++) id += Math.floor(Math.random() * 0x1_0000_0000).toString(16).padStart(8, "0");
  return id;
}

function defaultTimers(): LiveMarkTimers | undefined {
  const g = globalThis as Globals;
  if (!g.setInterval || !g.clearInterval || !g.setTimeout) return undefined;
  return {
    setInterval: (callback, ms) => g.setInterval!(callback, ms),
    clearInterval: (handle) => g.clearInterval!(handle),
    setTimeout: (callback, ms) => g.setTimeout!(callback, ms),
  };
}

function defaultChannel(name: string): LiveMarkChannel | undefined {
  const Channel = (globalThis as Globals).BroadcastChannel;
  if (!Channel) return undefined;
  try {
    return new Channel(name);
  } catch {
    return undefined;
  }
}

function defaultLocks(): LiveMarkLocks | undefined {
  try {
    return (globalThis as Globals).navigator?.locks;
  } catch {
    return undefined;
  }
}

/**
 * This function starts the live mark of the current load. It gives
 * `undefined` where there is no `document` or no `localStorage`, and then it
 * registers nothing.
 *
 * The mark records the state at each `visibilitychange`, `freeze`, `resume`
 * and `pageshow`. A `pagehide` with `persisted` keeps the mark, because the
 * page can come back. A `pagehide` without `persisted` removes it. The tab
 * keeps the id of its last load in `sessionStorage`. Thus the next load of
 * the tab finds the mark of a crash.
 *
 * Where the browser has Web Locks, the load holds the lock
 * `<prefix>load:<id>` while it is alive. The load releases it in the
 * back/forward cache.
 *
 * A page starts one live mark. Then it uses `collectStale()` to get the
 * marks of the loads that ended with no clean end.
 */
export function startLiveMark(options: LiveMarkOptions = {}): LiveMarkHandle | undefined {
  const globals = globalThis as Globals;
  const document = options.document ?? globals.document;
  if (!document) return undefined;
  const foundLocal = options.localStorage ?? globalStorage("localStorage");
  const foundTimers = options.timers ?? defaultTimers();
  if (!foundLocal || !foundTimers) return undefined;
  const local: LiveMarkStorage = foundLocal;
  const timers: LiveMarkTimers = foundTimers;

  const session = options.sessionStorage ?? globalStorage("sessionStorage");
  const locks = options.locks === null ? undefined : (options.locks ?? defaultLocks());
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  const markPrefix = `${prefix}mark:`;
  const lockName = (id: string): string => `${prefix}load:${id}`;
  const tabKey = `${prefix}tab`;
  const beatMs = options.beatMs ?? DEFAULT_BEAT_MS;
  const hiddenStaleMs = options.hiddenStaleMs ?? DEFAULT_HIDDEN_STALE_MS;
  const frozenStaleMs = options.frozenStaleMs ?? DEFAULT_FROZEN_STALE_MS;
  const pingTimeoutMs = options.pingTimeoutMs ?? beatMs;
  const maxActions = options.maxActions ?? 5;
  const now = options.now ?? (() => Date.now());
  const readPath = options.path ?? (() => globals.location?.pathname ?? "/");
  const loadId = (options.randomId ?? defaultRandomId)();
  const key = `${markPrefix}${loadId}`;
  // Only Chromium has document.wasDiscarded
  const wasDiscarded = "wasDiscarded" in document ? document.wasDiscarded === true : undefined;

  const storedPrevious = session ? safeGet(session, tabKey) : undefined;
  const previousLoadId = typeof storedPrevious === "string" && storedPrevious !== "" ? storedPrevious : undefined;
  const claimTab = (): void => {
    if (session) safeSet(session, tabKey, loadId);
  };
  claimTab();

  const lifecycle = options.lifecycle ?? getPageLifecycle({ document, ...(options.window ? { window: options.window } : {}) });
  const start = now();
  let state: LiveMarkState = markState(lifecycle.getState());
  let bfcache = false;
  /** True when the last write of this load put `bfcache` in the mark. */
  let wroteBfcache = false;
  let written = false;
  let revived = false;
  let stopped = false;
  let lockHeld = false;
  let lockToken: { release: () => void } | undefined;
  const actions: string[] = [];
  let lastTrace: LiveMarkTrace | undefined;
  const pongs = new Set<string>();
  const checking = new Set<string>();
  /** The beats of the marks of this tab whose lock was held at their first check. */
  const heldOnce = new Set<string>();

  const path = (): string => {
    try {
      return cleanPath(readPath());
    } catch {
      return "/";
    }
  };
  const sample = (): Record<string, number> | undefined => {
    try {
      return cleanSample(options.sample?.());
    } catch {
      return undefined;
    }
  };

  const readTrace = (): LiveMarkTrace | undefined => {
    try {
      lastTrace = cleanTrace(options.trace?.()) ?? lastTrace;
    } catch {
      // An error of the callback does not stop the mark
    }
    return lastTrace;
  };

  /**
   * This function gives true when a different load reported the mark of this
   * load since its last write. An eviction from the cache is not a report.
   */
  const reportedSinceWrite = (): boolean => {
    if (!written || wroteBfcache || safeGet(local, key) !== null) return false;
    revived = true;
    return true;
  };

  const buildMark = (): LiveMark => {
    const mark: LiveMark = { v: 1, id: loadId, path: path(), start, beat: now(), state };
    if (bfcache) mark.bfcache = true;
    if (lockHeld) mark.lock = true;
    if (revived) mark.revived = true;
    const values = sample();
    if (values) mark.sample = values;
    if (actions.length > 0) mark.actions = [...actions];
    const trace = readTrace();
    if (trace) mark.trace = trace;
    return mark;
  };

  const notifyRevived = (mark: LiveMark): void => {
    try {
      options.onRevived?.(mark);
    } catch {
      // An error of the callback does not stop the mark
    }
  };

  const write = (): void => {
    if (stopped) return;
    const revivedNow = reportedSinceWrite();
    const mark = buildMark();
    if (safeSet(local, key, JSON.stringify(mark))) {
      written = true;
      wroteBfcache = bfcache;
    }
    if (revivedNow) notifyRevived(mark);
  };

  const acquireLock = (): void => {
    if (!locks || lockToken || stopped) return;
    let release = (): void => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const token = { release };
    lockToken = token;
    try {
      locks
        .request(lockName(loadId), {}, () => {
          // The load released the lock before the browser granted it
          if (lockToken !== token) return undefined;
          lockHeld = true;
          write();
          return held;
        })
        .catch(() => {
          if (lockToken === token) lockToken = undefined;
        });
    } catch {
      lockToken = undefined;
    }
  };

  const releaseLock = (): void => {
    const token = lockToken;
    lockToken = undefined;
    lockHeld = false;
    token?.release();
  };

  const channel = options.openChannel === null ? undefined : (options.openChannel ?? defaultChannel)(`${prefix}ping`);
  unref(channel);
  const post = (message: unknown): void => {
    if (stopped || !channel) return;
    try {
      channel.postMessage(message);
    } catch {
      // The channel is closed
    }
  };
  const onMessage = (event: { data?: unknown }): void => {
    const message = event.data as Message | null | undefined;
    if (typeof message !== "object" || message === null || message.to !== loadId || typeof message.from !== "string") return;
    if (message.kind === PING) {
      write();
      post({ kind: PONG, to: message.from, from: loadId });
    } else if (message.kind === PONG) {
      pongs.add(message.from);
    }
  };
  channel?.addEventListener("message", onMessage);

  const unsubscribe = lifecycle.subscribe((transition: StateTransition) => {
    if (transition.to === "terminated") {
      stop();
      return;
    }
    // A restore from the back/forward cache: this load is again the current load of the tab
    const restored = bfcache || transition.trigger === "pageshow";
    if (restored) claimTab();
    bfcache = transition.trigger === "pagehide" && transition.to === "frozen";
    // A held lock can stop the back/forward cache. The load takes it again after the restore
    if (bfcache) releaseLock();
    state = markState(transition.to);
    write();
    if (restored && !bfcache) acquireLock();
  });

  const interval = timers.setInterval(write, beatMs);
  unref(interval);

  function stop(): void {
    if (stopped) return;
    // A load that a different load reported can end before its next beat. It tells about the revival at its end
    if (reportedSinceWrite()) notifyRevived(buildMark());
    else if (written) safeRemove(local, key);
    stopped = true;
    releaseLock();
    timers.clearInterval(interval);
    unsubscribe();
    if (channel) {
      channel.removeEventListener("message", onMessage);
      channel.close();
    }
  }

  const report = (mark: LiveMark, verdict: StaleVerdict, basis: StaleBasis, probe: StaleProbe, at: number): StaleMarkReport => ({
    verdict,
    basis,
    probe,
    mark: ownFields(mark),
    age: Math.max(0, at - mark.beat),
  });

  const readMark = (markKey: string): LiveMark | undefined => {
    const text = safeGet(local, markKey);
    return typeof text === "string" ? parseLiveMark(text) : undefined;
  };

  /** This function gives true when a load holds its lock, false when it does not, and `undefined` when it is not known. */
  const lockHeldBy = async (id: string): Promise<boolean | undefined> => {
    if (!locks) return undefined;
    try {
      const snapshot = await locks.query();
      return (snapshot.held ?? []).some((lock) => lock.name === lockName(id));
    } catch {
      return undefined;
    }
  };

  /** This function starts `task` in the claim lock of a mark. It gives `undefined` when a different load holds that lock. */
  const withClaim = async <T>(markKey: string, task: () => Promise<T | undefined>): Promise<T | undefined> => {
    if (!locks) return task();
    let ran = false;
    try {
      let result: T | undefined;
      await locks.request(`${prefix}claim:${markKey}`, { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        ran = true;
        result = await task();
      });
      return result;
    } catch {
      // The browser refused the lock request, for example in an opaque origin
      return ran ? undefined : task();
    }
  };

  const ping = async (id: string): Promise<boolean> => {
    pongs.delete(id);
    post({ kind: PING, to: id, from: loadId });
    // No unref: the caller waits for this timer
    await new Promise<void>((resolve) => timers.setTimeout(resolve, pingTimeoutMs));
    return pongs.delete(id);
  };

  const check = (markKey: string, seen: LiveMark, decision: Extract<StaleMarkDecision, { action: "check" }>): Promise<StaleMarkReport | undefined> =>
    withClaim(markKey, async () => {
      const first = readMark(markKey);
      // The owner removed or wrote its mark, or a different load reported it
      if (!first || first.beat !== seen.beat) return undefined;
      const held = first.lock === true ? await lockHeldBy(first.id) : undefined;
      if (held === true) {
        // A suspended or frozen tab keeps its lock and answers no ping, but it is alive. Only a visible load can hang
        if (first.state !== "visible") return undefined;
        // After a crash, the lock of the last load of this tab can stay held for a short time. The next collection looks again
        const beatKey = `${markKey}@${first.beat}`;
        if (first.id === previousLoadId && !heldOnce.has(beatKey)) {
          heldOnce.add(beatKey);
          return undefined;
        }
      }
      const fresh = readMark(markKey);
      if (!fresh || fresh.beat !== seen.beat) return undefined;
      // The claim keeps the beat. A write of the owner removes the claim and changes the beat
      const claimed: LiveMark = { ...fresh, claim: loadId };
      if (!safeSet(local, markKey, JSON.stringify(claimed))) return undefined;

      const answered = held === false ? false : await ping(first.id);
      const current = readMark(markKey);
      if (!current || current.claim !== loadId) return undefined;
      const unclaimed = ownFields(current);
      if (answered || current.beat !== first.beat) {
        if (current.hang !== undefined) unclaimed.hang = current.hang;
        safeSet(local, markKey, JSON.stringify(unclaimed));
        return undefined;
      }
      const at = now();
      if (held === true) {
        // The load is alive, but it does not answer: a hang. Report each hang one time
        safeSet(local, markKey, JSON.stringify({ ...unclaimed, hang: current.beat }));
        if (current.hang === current.beat) return undefined;
        const basis = current.id === previousLoadId ? "same-tab" : "other-tab";
        return report(current, "hang", basis, "lock", at);
      }
      safeRemove(local, markKey);
      return report(current, decision.verdict, decision.basis, held === false ? "lock" : "ping", at);
    });

  async function collectStale(): Promise<StaleMarkReport[]> {
    const pending: Array<Promise<StaleMarkReport | undefined>> = [];
    const context: StaleMarkContext = {
      now: now(),
      previousLoadId,
      wasDiscarded,
      visibleStaleMs: 3 * beatMs,
      hiddenStaleMs,
      frozenStaleMs,
    };
    for (const markKey of keysWithPrefix(local, markPrefix)) {
      if (markKey === key || checking.has(markKey)) continue;
      const text = safeGet(local, markKey);
      if (typeof text !== "string") continue;
      const mark = parseLiveMark(text);
      if (!mark) {
        safeRemove(local, markKey);
        continue;
      }
      const decision = classifyStaleMark(mark, context);
      if (decision.action === "clear") safeRemove(local, markKey);
      if (decision.action !== "check") continue;
      checking.add(markKey);
      pending.push(
        check(markKey, mark, decision).finally(() => {
          checking.delete(markKey);
        }),
      );
    }
    const results = await Promise.all(pending);
    return results.filter((result): result is StaleMarkReport => result !== undefined);
  }

  write();
  acquireLock();

  return {
    loadId,
    previousLoadId,
    wasDiscarded,
    action(kind: string): void {
      if (typeof kind !== "string" || !ACTION_KIND.test(kind)) return;
      actions.push(kind);
      while (actions.length > maxActions) actions.shift();
      readTrace();
    },
    beat: write,
    collectStale,
    isRevived: () => revived,
    stop,
  };
}
