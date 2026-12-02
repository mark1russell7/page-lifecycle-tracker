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
  /** The small sample of the caller at the last write, for example the heap size in MB. */
  sample?: Record<string, number>;
  /** The kinds of the last actions, oldest first. A kind is a short token. It is not typed text. */
  actions?: string[];
  /** The load id of a page that examines this mark at this time. */
  claim?: string;
};

/** The verdict about a stale mark. */
export type StaleVerdict = "crash" | "discard";

/**
 * The basis of a verdict.
 * - `wasDiscarded`: the same tab loads again, and `document.wasDiscarded` is true.
 * - `same-tab`: the same tab loads again with no discard. This evidence is strong.
 * - `other-tab`: the mark is of a different tab. This evidence is weaker.
 */
export type StaleBasis = "wasDiscarded" | "same-tab" | "other-tab";

/** The report of one stale mark. The classifier gives each mark in one report only. */
export type StaleMarkReport = {
  verdict: StaleVerdict;
  basis: StaleBasis;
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
  /** The value of `document.wasDiscarded` in the new load. */
  wasDiscarded: boolean;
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
 * - `report`: report the mark at once.
 * - `check`: the load of a different tab is possibly alive. Ping it first.
 */
export type StaleMarkDecision =
  | { action: "keep" }
  | { action: "clear" }
  | { action: "report"; verdict: StaleVerdict; basis: StaleBasis }
  | { action: "check"; verdict: StaleVerdict; basis: "other-tab" };

/**
 * This function classifies a mark of a different load. It has no side
 * effects. A mark of the back/forward cache ends normally when the browser
 * removes the page from the cache. Thus an old one gets `clear`.
 */
export function classifyStaleMark(mark: LiveMark, context: StaleMarkContext): StaleMarkDecision {
  const age = context.now - mark.beat;
  if (mark.bfcache === true) return age > context.frozenStaleMs ? { action: "clear" } : { action: "keep" };
  if (mark.id === context.previousLoadId) {
    if (context.wasDiscarded) return { action: "report", verdict: "discard", basis: "wasDiscarded" };
    return { action: "report", verdict: "crash", basis: "same-tab" };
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

/** The timer functions that the live mark uses. */
export type LiveMarkTimers = {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(callback: () => void, ms: number): unknown;
};

/** The part of `document` that the live mark uses. */
export type LiveMarkDocument = LifecycleDocument & { wasDiscarded?: boolean };

export type LiveMarkOptions = {
  /** The prefix of the storage keys and the name of the channel. The default is `plt.live.`. */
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
  /** The value of `document.wasDiscarded` at the start. */
  readonly wasDiscarded: boolean;
  /** This method records the kind of a user action, for example `zoom`. It ignores a kind that is not a short token. */
  action(kind: string): void;
  /** This method writes the mark at once. */
  beat(): void;
  /**
   * This method classifies the marks of the other loads. It removes each
   * mark that it reports. Thus it reports each mark one time only.
   */
  collectStale(): Promise<StaleMarkReport[]>;
  /** True when a different load removed the mark of this load. Then this load writes no mark. */
  isTaken(): boolean;
  /** This method removes the mark and stops the beats. */
  stop(): void;
};

const DEFAULT_PREFIX = "plt.live.";
const DEFAULT_BEAT_MS = 5_000;
const DEFAULT_HIDDEN_STALE_MS = 15 * 60_000;
const DEFAULT_FROZEN_STALE_MS = 24 * 60 * 60_000;
const ACTION_KIND = /^[A-Za-z0-9_.:-]{1,32}$/;
const SAMPLE_KEY = /^[A-Za-z0-9_.-]{1,32}$/;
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

function unref(handle: unknown): void {
  (handle as { unref?: () => void } | null | undefined)?.unref?.();
}

function withoutClaim(mark: LiveMark): LiveMark {
  const { claim: _claim, ...rest } = mark;
  return rest;
}

type Globals = {
  document?: LiveMarkDocument;
  localStorage?: LiveMarkStorage;
  sessionStorage?: LiveMarkSessionStorage;
  BroadcastChannel?: new (name: string) => LiveMarkChannel;
  location?: { pathname?: string };
  crypto?: { randomUUID?: () => string };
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
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  const markPrefix = `${prefix}mark:`;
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
  const wasDiscarded = document.wasDiscarded === true;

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
  let written = false;
  let taken = false;
  let stopped = false;
  const actions: string[] = [];
  const pongs = new Set<string>();
  const checking = new Set<string>();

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

  const write = (): void => {
    if (stopped) return;
    // A different load reported this mark. Do not write it again: each mark gets one report or one removal
    if (written && safeGet(local, key) === null) {
      taken = true;
      shutdown();
      return;
    }
    const mark: LiveMark = { v: 1, id: loadId, path: path(), start, beat: now(), state };
    if (bfcache) mark.bfcache = true;
    const values = sample();
    if (values) mark.sample = values;
    if (actions.length > 0) mark.actions = [...actions];
    if (safeSet(local, key, JSON.stringify(mark))) written = true;
  };

  const channel = options.openChannel === null ? undefined : (options.openChannel ?? defaultChannel)(`${prefix}ping`);
  unref(channel);
  const onMessage = (event: { data?: unknown }): void => {
    const message = event.data as Message | null | undefined;
    if (typeof message !== "object" || message === null || message.to !== loadId || typeof message.from !== "string") return;
    if (message.kind === PING) {
      write();
      if (!stopped) channel?.postMessage({ kind: PONG, to: message.from, from: loadId });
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
    if (bfcache || transition.trigger === "pageshow") claimTab();
    bfcache = transition.trigger === "pagehide" && transition.to === "frozen";
    state = markState(transition.to);
    write();
  });

  const interval = timers.setInterval(write, beatMs);
  unref(interval);

  function shutdown(): void {
    if (stopped) return;
    stopped = true;
    timers.clearInterval(interval);
    unsubscribe();
    if (channel) {
      channel.removeEventListener("message", onMessage);
      channel.close();
    }
  }

  function stop(): void {
    if (stopped) return;
    if (written && !taken) safeRemove(local, key);
    shutdown();
  }

  const report = (mark: LiveMark, verdict: StaleVerdict, basis: StaleBasis, at: number): StaleMarkReport => ({
    verdict,
    basis,
    mark: withoutClaim(mark),
    age: Math.max(0, at - mark.beat),
  });

  async function collectStale(): Promise<StaleMarkReport[]> {
    const reports: StaleMarkReport[] = [];
    const checks: Array<{ markKey: string; mark: LiveMark; verdict: StaleVerdict }> = [];
    const at = now();
    const context: StaleMarkContext = {
      now: at,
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
      if (decision.action === "clear") {
        safeRemove(local, markKey);
      } else if (decision.action === "report") {
        // Remove first: a different load that examines the mark then finds no mark
        safeRemove(local, markKey);
        reports.push(report(mark, decision.verdict, decision.basis, at));
      } else if (decision.action === "check") {
        // The claim keeps the beat. A write of the owner removes the claim and changes the beat
        if (!safeSet(local, markKey, JSON.stringify({ ...mark, claim: loadId }))) continue;
        checking.add(markKey);
        pongs.delete(mark.id);
        checks.push({ markKey, mark, verdict: decision.verdict });
        channel?.postMessage({ kind: PING, to: mark.id, from: loadId });
      }
    }
    if (checks.length === 0) return reports;

    await new Promise<void>((resolve) => unref(timers.setTimeout(resolve, pingTimeoutMs)));
    const end = now();
    for (const { markKey, mark, verdict } of checks) {
      checking.delete(markKey);
      const answered = pongs.delete(mark.id);
      const text = safeGet(local, markKey);
      // The owner removed its mark, or a different load reported it
      if (typeof text !== "string") continue;
      const current = parseLiveMark(text);
      if (!current || current.claim !== loadId) continue;
      if (answered || current.beat !== mark.beat) {
        safeSet(local, markKey, JSON.stringify(withoutClaim(current)));
        continue;
      }
      safeRemove(local, markKey);
      reports.push(report(current, verdict, "other-tab", end));
    }
    return reports;
  }

  write();

  return {
    loadId,
    previousLoadId,
    wasDiscarded,
    action(kind: string): void {
      if (typeof kind !== "string" || !ACTION_KIND.test(kind)) return;
      actions.push(kind);
      while (actions.length > maxActions) actions.shift();
    },
    beat: write,
    collectStale,
    isTaken: () => taken,
    stop,
  };
}
