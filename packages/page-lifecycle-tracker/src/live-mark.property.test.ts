import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { startLiveMark, type LiveMarkHandle, type StaleMarkReport } from "./live-mark.ts";
import { createPageLifecycle } from "./shared.ts";
import {
  createFakeChannelHub,
  createFakeClock,
  createFakeEventTarget,
  createFakeLocks,
  createFakeStorage,
  flushMicrotasks,
  type FakeChannel,
  type FakeLockClient,
  type FakeStorage,
  type FakeTimers,
} from "./test-fakes.ts";

const BEAT = 5_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MAX_TABS = 3;

type Fate = "alive" | "terminated" | "crashed" | "discarded" | "evicted";

type Page = {
  id: string;
  document: ReturnType<typeof createFakeEventTarget> & { visibilityState: string; wasDiscarded: boolean };
  window: ReturnType<typeof createFakeEventTarget>;
  timers: FakeTimers;
  channels: FakeChannel[];
  lockClient: FakeLockClient | undefined;
  handle: LiveMarkHandle;
  /** The calls of `onRevived`. */
  revivals: number;
  fate: Fate;
  frozen: boolean;
  /** A main-thread hang: no timers and no messages, with no event. */
  hung: boolean;
  wasHung: boolean;
  /** True when the page hung while it was visible. Only such a page can get a hang report. */
  wasHungVisible: boolean;
};

type Tab = { session: FakeStorage; page: Page | undefined; cache: Page[]; discarded: boolean };

const TAB_KINDS = ["hide", "show", "freeze", "resume", "hang", "unhang", "crash", "discard", "reload", "collect", "evict", "close"] as const;
type TabKind = (typeof TAB_KINDS)[number];

type Step =
  | { kind: TabKind; tab: number }
  | { kind: "pagehide"; tab: number; persisted: boolean }
  | { kind: "pageshow"; tab: number; persisted: boolean }
  | { kind: "advance"; ms: number }
  | { kind: "open" };

const tabIndex = fc.nat({ max: MAX_TABS - 1 });
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ kind: fc.constantFrom(...TAB_KINDS), tab: tabIndex }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("pagehide" as const), tab: tabIndex, persisted: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("pageshow" as const), tab: tabIndex, persisted: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("advance" as const), ms: fc.integer({ min: 1, max: 10 * MINUTE }) }) },
  { weight: 1, arbitrary: fc.constant({ kind: "open" as const }) },
);

/** The world of the property: tabs of one origin with one shared `localStorage`, clock and channel hub. */
function createWorld(withLocks: boolean) {
  const locks = withLocks ? createFakeLocks() : undefined;
  const clock = createFakeClock();
  const local = createFakeStorage();
  const hub = createFakeChannelHub();
  const tabs: Tab[] = [];
  const pages: Page[] = [];
  const reports: StaleMarkReport[] = [];
  let count = 0;

  function load(tab: Tab, wasDiscarded = false): Page {
    const document = Object.assign(createFakeEventTarget(), { visibilityState: "visible", hasFocus: () => true, wasDiscarded });
    const window = createFakeEventTarget();
    const lifecycle = createPageLifecycle({ document, window, clock: { now: () => 1 }, logger: { log: () => {} } });
    const timers = clock.createTimers();
    const channels: FakeChannel[] = [];
    const lockClient = locks?.client();
    const counter = { revivals: 0 };
    const handle = startLiveMark({
      document,
      window,
      lifecycle,
      localStorage: local,
      sessionStorage: tab.session,
      timers,
      now: () => clock.now(),
      openChannel: (name) => {
        const channel = hub.open(name);
        channels.push(channel);
        return channel;
      },
      randomId: () => `load-${++count}`,
      path: () => "/",
      locks: lockClient ?? null,
      onRevived: () => {
        counter.revivals++;
      },
    });
    if (!handle) throw new Error("no handle");
    const page: Page = {
      id: handle.loadId,
      document,
      window,
      timers,
      channels,
      lockClient,
      handle,
      get revivals() {
        return counter.revivals;
      },
      fate: "alive",
      frozen: false,
      hung: false,
      wasHung: false,
      wasHungVisible: false,
    };
    pages.push(page);
    tab.page = page;
    return page;
  }

  const pause = (page: Page, paused: boolean): void => {
    page.frozen = paused;
    page.timers.paused = paused || page.hung;
    for (const channel of page.channels) channel.muted = paused || page.hung;
  };

  const kill = (page: Page, fate: Fate): void => {
    page.fate = fate;
    page.timers.clearAll();
    for (const channel of page.channels) channel.muted = true;
    // The browser releases the locks of a page that dies
    page.lockClient?.releaseAll();
  };

  const hang = (page: Page, hung: boolean): void => {
    page.hung = hung;
    if (hung) page.wasHung = true;
    if (hung && page.document.visibilityState === "visible") page.wasHungVisible = true;
    page.timers.paused = hung || page.frozen;
    for (const channel of page.channels) channel.muted = hung || page.frozen;
  };

  async function collect(page: Page): Promise<void> {
    const pending = page.handle.collectStale();
    await flushMicrotasks();
    clock.advance(BEAT);
    reports.push(...(await pending));
  }

  /** The current page of a tab ends: into the back/forward cache, or terminated. */
  function leave(tab: Tab, persisted: boolean): void {
    const page = tab.page;
    if (!page || page.fate !== "alive") return;
    hang(page, false);
    if (page.frozen) {
      pause(page, false);
      page.document.dispatch("resume", { type: "resume" });
    }
    page.window.dispatch("pagehide", { type: "pagehide", persisted });
    if (persisted) {
      pause(page, true);
      tab.cache.push(page);
    } else {
      page.fate = "terminated";
      page.timers.clearAll();
      page.lockClient?.releaseAll();
    }
    tab.page = undefined;
  }

  async function open(): Promise<void> {
    if (tabs.length >= MAX_TABS) return;
    const tab: Tab = { session: createFakeStorage(), page: undefined, cache: [], discarded: false };
    tabs.push(tab);
    await collect(load(tab));
  }

  async function run(s: Step): Promise<void> {
    if (s.kind === "advance") return clock.advance(s.ms);
    if (s.kind === "open") return open();
    const tab = tabs[s.tab % Math.max(1, tabs.length)];
    if (!tab) return open();
    const page = tab.page?.fate === "alive" ? tab.page : undefined;
    switch (s.kind) {
      case "hide":
        if (page && !page.frozen && !page.hung && page.document.visibilityState === "visible") {
          page.document.visibilityState = "hidden";
          page.document.dispatch("visibilitychange", { type: "visibilitychange" });
        }
        return;
      case "show":
        if (page && !page.frozen && !page.hung && page.document.visibilityState === "hidden") {
          page.document.visibilityState = "visible";
          page.document.dispatch("visibilitychange", { type: "visibilitychange" });
        }
        return;
      case "freeze":
        if (page && !page.frozen && !page.hung && page.document.visibilityState === "hidden") {
          page.document.dispatch("freeze", { type: "freeze" });
          pause(page, true);
        }
        return;
      case "resume":
        if (page?.frozen) {
          pause(page, false);
          page.document.dispatch("resume", { type: "resume" });
        }
        return;
      case "hang":
        if (page && !page.frozen) hang(page, true);
        return;
      case "unhang":
        if (page?.hung) hang(page, false);
        return;
      case "crash":
        if (page) {
          kill(page, "crashed");
          tab.page = undefined;
        }
        return;
      case "discard":
        if (page && page.document.visibilityState === "hidden") {
          kill(page, "discarded");
          tab.page = undefined;
          tab.discarded = true;
        }
        return;
      case "reload": {
        const wasDiscarded = !page && tab.discarded;
        leave(tab, false);
        tab.discarded = false;
        await collect(load(tab, wasDiscarded));
        return;
      }
      case "collect":
        if (page && !page.frozen && !page.hung) await collect(page);
        return;
      case "evict": {
        const cached = tab.cache.shift();
        if (cached) kill(cached, "evicted");
        return;
      }
      case "close":
        leave(tab, false);
        for (const cached of tab.cache.splice(0)) kill(cached, "evicted");
        tabs.splice(tabs.indexOf(tab), 1);
        return;
      case "pagehide":
        // A navigation to a different page of the origin in the same tab
        if (!page) return;
        leave(tab, s.persisted);
        await collect(load(tab));
        return;
      case "pageshow": {
        // The back button: the current page ends, and a page of the cache comes back
        const cached = tab.cache.pop();
        if (!cached) return;
        leave(tab, s.persisted);
        tab.discarded = false;
        pause(cached, false);
        cached.document.visibilityState = "visible";
        cached.window.dispatch("pageshow", { type: "pageshow", persisted: true });
        tab.page = cached;
        // The page takes its lock again
        await flushMicrotasks();
        return;
      }
    }
  }

  /** The end of the sequence: each live page ends cleanly, the cache empties, and a new tab examines the marks a day later. */
  async function finish(): Promise<void> {
    // A hang ends, and each live page writes its mark one more time
    for (const tab of tabs) if (tab.page?.fate === "alive") hang(tab.page, false);
    clock.advance(BEAT);
    for (const tab of [...tabs]) {
      leave(tab, false);
      for (const cached of tab.cache.splice(0)) kill(cached, "evicted");
    }
    tabs.length = 0;
    clock.advance(48 * HOUR);
    await open();
    leave(tabs[0]!, false);
  }

  return { local, pages, reports, run, finish };
}

describe("the live mark of each load (property)", () => {
  it("is cleared or reported exactly once for each episode, with and without Web Locks", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.array(step, { minLength: 20, maxLength: 60 }), async (withLocks, steps) => {
        const world = createWorld(withLocks);
        for (const s of steps) await world.run(s);
        await world.finish();

        const creates = new Map<string, number>();
        const open = new Set<string>();
        for (const change of world.local.changes) {
          if (!change.key.startsWith("plt.live.mark:")) continue;
          const id = change.key.slice("plt.live.mark:".length);
          // Each mark appears, and then goes, before it appears again
          if (change.type === "create") {
            expect(open.has(id), id).toBe(false);
            open.add(id);
            creates.set(id, (creates.get(id) ?? 0) + 1);
          }
          if (change.type === "remove") {
            expect(open.has(id), id).toBe(true);
            open.delete(id);
          }
        }
        expect([...open]).toEqual([]);
        const reported = new Map<string, StaleMarkReport[]>();
        for (const report of world.reports) reported.set(report.mark.id, [...(reported.get(report.mark.id) ?? []), report]);

        for (const page of world.pages) {
          expect(page.fate).not.toBe("alive");
          const own = reported.get(page.id) ?? [];
          const hangs = own.filter((report) => report.verdict === "hang");
          const ends = own.filter((report) => report.verdict !== "hang");
          const died = page.fate === "crashed" || page.fate === "discarded";
          const label = `${page.id} ${page.fate} locks=${withLocks}`;
          // A clean end and an eviction from the cache are not reports. A crash and a discard are
          if (withLocks) {
            // The lock tells that a hung load is alive: no false report, and no revival
            expect(creates.get(page.id), label).toBe(1);
            expect(ends, label).toHaveLength(died ? 1 : 0);
            expect(page.revivals, label).toBe(0);
            // A hidden or frozen load that holds its lock is alive and idle. Only a visible hang gets a report
            if (hangs.length > 0) expect(page.wasHungVisible, label).toBe(true);
          } else {
            // A long hang looks like a crash. The load tells about each false report with a revival
            expect(hangs, label).toEqual([]);
            expect(ends.length, label).toBe(page.revivals + (died ? 1 : 0));
            expect(creates.get(page.id) ?? 0, label).toBeLessThanOrEqual(1 + page.revivals);
            if (page.revivals > 0) expect(page.wasHung && page.handle.isRevived(), label).toBe(true);
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});
