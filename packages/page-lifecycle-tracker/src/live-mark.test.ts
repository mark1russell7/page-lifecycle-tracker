import { describe, expect, it, vi } from "vitest";
import {
  classifyStaleMark,
  cleanPath,
  parseLiveMark,
  startLiveMark,
  type LiveMark,
  type LiveMarkOptions,
  type StaleMarkContext,
} from "./live-mark.ts";
import { createPageLifecycle } from "./shared.ts";
import {
  createFakeChannelHub,
  createFakeClock,
  createFakeEventTarget,
  createFakeStorage,
  flushMicrotasks,
  type FakeChannel,
  type FakeStorage,
} from "./test-fakes.ts";

const BEAT = 5_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function createWorld(extra: Partial<LiveMarkOptions> = {}) {
  const clock = createFakeClock();
  const local = createFakeStorage();
  const hub = createFakeChannelHub();
  let count = 0;

  function openPage(session: FakeStorage, init: { wasDiscarded?: boolean; visibility?: "visible" | "hidden" } = {}) {
    const document = Object.assign(createFakeEventTarget(), {
      visibilityState: init.visibility ?? "visible",
      hasFocus: () => true,
      wasDiscarded: init.wasDiscarded ?? false,
    });
    const window = createFakeEventTarget();
    const lifecycle = createPageLifecycle({ document, window, clock: { now: () => 1 }, logger: { log: () => {} } });
    const timers = clock.createTimers();
    const channels: FakeChannel[] = [];
    const handle = startLiveMark({
      document,
      window,
      lifecycle,
      localStorage: local,
      sessionStorage: session,
      timers,
      now: () => clock.now(),
      openChannel: (name) => {
        const channel = hub.open(name);
        channels.push(channel);
        return channel;
      },
      randomId: () => `load-${++count}`,
      path: () => "/plan/7?token=secret#zoom",
      ...extra,
    });
    if (!handle) throw new Error("no handle");
    const page = {
      document,
      window,
      lifecycle,
      timers,
      channels,
      handle,
      hide() {
        document.visibilityState = "hidden";
        document.dispatch("visibilitychange", { type: "visibilitychange" });
      },
      show() {
        document.visibilityState = "visible";
        document.dispatch("visibilitychange", { type: "visibilitychange" });
      },
      freeze() {
        document.dispatch("freeze", { type: "freeze" });
        page.pause(true);
      },
      resume() {
        page.pause(false);
        document.dispatch("resume", { type: "resume" });
      },
      pagehide(persisted: boolean) {
        window.dispatch("pagehide", { type: "pagehide", persisted });
        if (persisted) page.pause(true);
      },
      pageshow() {
        page.pause(false);
        document.visibilityState = "visible";
        window.dispatch("pageshow", { type: "pageshow", persisted: true });
      },
      /** The page dies with no event: a crash, a discard or an eviction from the cache. */
      die() {
        timers.clearAll();
        for (const channel of channels) channel.muted = true;
      },
      pause(paused: boolean) {
        timers.paused = paused;
        for (const channel of channels) channel.muted = paused;
      },
    };
    return page;
  }

  async function collect(page: ReturnType<typeof openPage>) {
    const pending = page.handle.collectStale();
    await flushMicrotasks();
    clock.advance(extra.pingTimeoutMs ?? BEAT);
    return pending;
  }

  const markOf = (id: string): LiveMark | undefined => {
    const text = local.getItem(`plt.live.mark:${id}`);
    return text === null ? undefined : parseLiveMark(text);
  };

  return { clock, local, hub, openPage, collect, markOf };
}

describe("startLiveMark", () => {
  it("registers nothing where there is no DOM", () => {
    expect(startLiveMark()).toBeUndefined();
  });

  it("registers nothing where there is no localStorage", () => {
    vi.stubGlobal("localStorage", undefined);
    const document = Object.assign(createFakeEventTarget(), { visibilityState: "visible" });
    const window = createFakeEventTarget();
    const handle = startLiveMark({ document, window, timers: createFakeClock().createTimers() });
    expect(handle).toBeUndefined();
    expect(document.listeners()).toEqual([]);
    expect(window.listeners()).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("writes the mark at the start, with the path and no query string or hash", () => {
    const world = createWorld();
    const page = world.openPage(createFakeStorage());
    expect(world.markOf(page.handle.loadId)).toEqual({
      v: 1,
      id: "load-1",
      path: "/plan/7",
      start: world.clock.now(),
      beat: world.clock.now(),
      state: "visible",
    });
  });

  it("writes a clean sample and only the kinds of the actions", () => {
    const world = createWorld({
      sample: () => ({ heapMb: 120.5, domNodes: 4_000, "bad key": 1, nan: Number.NaN }),
      maxActions: 2,
    });
    const page = world.openPage(createFakeStorage());
    page.handle.action("zoom");
    page.handle.action("my password is hunter2");
    page.handle.action("pan");
    page.handle.action("zoom");
    page.handle.beat();
    const mark = world.markOf(page.handle.loadId);
    expect(mark?.sample).toEqual({ heapMb: 120.5, domNodes: 4_000 });
    expect(mark?.actions).toEqual(["pan", "zoom"]);
  });

  it("ignores a sample function that throws", () => {
    const world = createWorld({
      sample: () => {
        throw new Error("no heap");
      },
    });
    const page = world.openPage(createFakeStorage());
    expect(world.markOf(page.handle.loadId)?.sample).toBeUndefined();
  });

  it("writes a new beat at each interval", () => {
    const world = createWorld();
    const page = world.openPage(createFakeStorage());
    const first = world.markOf(page.handle.loadId)?.beat ?? 0;
    world.clock.advance(BEAT);
    expect(world.markOf(page.handle.loadId)?.beat).toBe(first + BEAT);
  });

  it("writes the state at visibilitychange, freeze, resume, pagehide and pageshow", () => {
    const world = createWorld();
    const session = createFakeStorage();
    const page = world.openPage(session);
    const id = page.handle.loadId;
    page.hide();
    expect(world.markOf(id)?.state).toBe("hidden");
    page.freeze();
    expect(world.markOf(id)?.state).toBe("frozen");
    expect(world.markOf(id)?.bfcache).toBeUndefined();
    page.resume();
    expect(world.markOf(id)?.state).toBe("hidden");
    page.show();
    page.pagehide(true);
    expect(world.markOf(id)).toMatchObject({ state: "frozen", bfcache: true });

    // A different page of the tab loads, and then the back button restores the first page
    session.setItem("plt.live.tab", "load-other");
    page.pageshow();
    expect(world.markOf(id)?.state).toBe("visible");
    expect(world.markOf(id)?.bfcache).toBeUndefined();
    expect(session.getItem("plt.live.tab")).toBe(id);
  });

  it("removes the mark and stops at a pagehide without persisted", () => {
    const world = createWorld();
    const page = world.openPage(createFakeStorage());
    page.pagehide(false);
    expect(world.markOf(page.handle.loadId)).toBeUndefined();
    expect(page.channels[0]?.closed).toBe(true);
    world.clock.advance(10 * BEAT);
    expect(world.markOf(page.handle.loadId)).toBeUndefined();
  });

  it("keeps the id of the last load of the tab in sessionStorage", () => {
    const world = createWorld();
    const session = createFakeStorage();
    const first = world.openPage(session);
    expect(first.handle.previousLoadId).toBeUndefined();
    first.pagehide(false);
    const second = world.openPage(session);
    expect(second.handle.previousLoadId).toBe(first.handle.loadId);
    expect(session.getItem("plt.live.tab")).toBe(second.handle.loadId);
  });

  it("unrefs its timers and its channel, so that they keep no process alive", () => {
    const unrefs: string[] = [];
    const handleOf = (name: string) => ({ unref: () => unrefs.push(name) });
    const channel = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      close: vi.fn(),
      unref: () => unrefs.push("channel"),
    };
    const local = createFakeStorage();
    local.setItem("plt.live.mark:old", JSON.stringify({ v: 1, id: "old", path: "/", start: 0, beat: 0, state: "visible" }));
    const handle = startLiveMark({
      document: Object.assign(createFakeEventTarget(), { visibilityState: "visible" }),
      window: createFakeEventTarget(),
      lifecycle: createPageLifecycle({
        document: Object.assign(createFakeEventTarget(), { visibilityState: "visible" }),
        window: createFakeEventTarget(),
      }),
      localStorage: local,
      timers: { setInterval: () => handleOf("interval"), clearInterval: vi.fn(), setTimeout: () => handleOf("timeout") },
      openChannel: () => channel,
      now: () => 10 * HOUR,
    });
    void handle?.collectStale();
    expect(unrefs.sort()).toEqual(["channel", "interval", "timeout"]);
  });

  it("does not throw when the storage is blocked", async () => {
    const world = createWorld();
    world.local.broken = true;
    const page = world.openPage(createFakeStorage());
    world.clock.advance(BEAT);
    await expect(world.collect(page)).resolves.toEqual([]);
    page.pagehide(false);
  });
});

describe("classifyStaleMark", () => {
  const context: StaleMarkContext = {
    now: 10 * HOUR,
    previousLoadId: "previous",
    wasDiscarded: false,
    visibleStaleMs: 3 * BEAT,
    hiddenStaleMs: 15 * MINUTE,
    frozenStaleMs: 24 * HOUR,
  };
  const mark = (fields: Partial<LiveMark>): LiveMark => ({
    v: 1,
    id: "other",
    path: "/",
    start: 0,
    beat: context.now - 1_000,
    state: "visible",
    ...fields,
  });

  it("gives a discard with the basis wasDiscarded for the same tab after a discard", () => {
    expect(classifyStaleMark(mark({ id: "previous", state: "hidden" }), { ...context, wasDiscarded: true })).toEqual({
      action: "report",
      verdict: "discard",
      basis: "wasDiscarded",
    });
  });

  it("gives a crash with the basis same-tab for a visible mark of the same tab", () => {
    expect(classifyStaleMark(mark({ id: "previous" }), context)).toEqual({ action: "report", verdict: "crash", basis: "same-tab" });
  });

  it("keeps a fresh mark of a different tab", () => {
    expect(classifyStaleMark(mark({ beat: context.now - 3 * BEAT }), context)).toEqual({ action: "keep" });
  });

  it("checks a visible mark of a different tab after 3 beats", () => {
    expect(classifyStaleMark(mark({ beat: context.now - 3 * BEAT - 1 }), context)).toEqual({
      action: "check",
      verdict: "crash",
      basis: "other-tab",
    });
  });

  it("checks a hidden mark of a different tab only after a long age", () => {
    expect(classifyStaleMark(mark({ state: "hidden", beat: context.now - 10 * MINUTE }), context)).toEqual({ action: "keep" });
    expect(classifyStaleMark(mark({ state: "hidden", beat: context.now - 16 * MINUTE }), context)).toMatchObject({
      action: "check",
      verdict: "crash",
    });
  });

  it("checks a frozen mark of a different tab only after a day, as a discard", () => {
    expect(classifyStaleMark(mark({ state: "frozen", beat: context.now - 2 * HOUR }), context)).toEqual({ action: "keep" });
    expect(classifyStaleMark(mark({ state: "frozen", beat: 0 }), { ...context, now: 25 * HOUR })).toMatchObject({
      action: "check",
      verdict: "discard",
    });
  });

  it("keeps a mark of the back/forward cache, and clears it with no report when it is old", () => {
    const cached = mark({ id: "previous", state: "frozen", bfcache: true });
    expect(classifyStaleMark(cached, context)).toEqual({ action: "keep" });
    expect(classifyStaleMark({ ...cached, beat: 0 }, { ...context, now: 25 * HOUR })).toEqual({ action: "clear" });
  });

  it("keeps a mark from the future, after a change of the wall clock", () => {
    expect(classifyStaleMark(mark({ beat: context.now + HOUR }), context)).toEqual({ action: "keep" });
  });
});

describe("collectStale", () => {
  it("reports a crash of a visible page when the same tab loads again", async () => {
    const world = createWorld();
    const session = createFakeStorage();
    const first = world.openPage(session);
    first.handle.action("zoom");
    world.clock.advance(BEAT);
    first.die();
    world.clock.advance(2_000);
    const second = world.openPage(session);
    const reports = await world.collect(second);
    expect(reports).toEqual([
      {
        verdict: "crash",
        basis: "same-tab",
        mark: expect.objectContaining({ id: first.handle.loadId, state: "visible", actions: ["zoom"] }),
        age: 2_000,
      },
    ]);
    expect(world.markOf(first.handle.loadId)).toBeUndefined();
    await expect(world.collect(second)).resolves.toEqual([]);
  });

  it("reports a discard when the browser discarded the tab", async () => {
    const world = createWorld();
    const session = createFakeStorage();
    const first = world.openPage(session);
    first.hide();
    first.die();
    world.clock.advance(HOUR);
    const second = world.openPage(session, { wasDiscarded: true });
    const reports = await world.collect(second);
    expect(reports).toMatchObject([{ verdict: "discard", basis: "wasDiscarded", mark: { state: "hidden" } }]);
  });

  it("reports a crash of a different tab after 3 beats and a ping with no answer", async () => {
    const world = createWorld();
    const crashed = world.openPage(createFakeStorage());
    crashed.die();
    const other = world.openPage(createFakeStorage());
    world.clock.advance(2 * BEAT);
    expect(await world.collect(other)).toEqual([]);
    expect(world.markOf(crashed.handle.loadId)?.claim).toBeUndefined();
    world.clock.advance(2 * BEAT);
    const reports = await world.collect(other);
    expect(reports).toMatchObject([{ verdict: "crash", basis: "other-tab", mark: { id: crashed.handle.loadId } }]);
    expect(reports[0]?.mark.claim).toBeUndefined();
    expect(world.markOf(crashed.handle.loadId)).toBeUndefined();
  });

  it("does not report a different tab that answers the ping, also when its beats stopped", async () => {
    const world = createWorld();
    const busy = world.openPage(createFakeStorage());
    busy.timers.paused = true; // The timers are late, but the channel operates
    const other = world.openPage(createFakeStorage());
    world.clock.advance(5 * BEAT);
    expect(await world.collect(other)).toEqual([]);
    expect(world.markOf(busy.handle.loadId)).toBeDefined();
    expect(world.markOf(busy.handle.loadId)?.claim).toBeUndefined();
  });

  it("reports a hung tab, and the tab writes no mark again after it continues", async () => {
    const world = createWorld();
    const hung = world.openPage(createFakeStorage());
    hung.pause(true);
    const other = world.openPage(createFakeStorage());
    world.clock.advance(5 * BEAT);
    expect(await world.collect(other)).toMatchObject([{ verdict: "crash", basis: "other-tab" }]);
    hung.pause(false);
    world.clock.advance(BEAT);
    expect(hung.handle.isTaken()).toBe(true);
    expect(world.markOf(hung.handle.loadId)).toBeUndefined();
    hung.hide();
    expect(world.markOf(hung.handle.loadId)).toBeUndefined();
  });

  it("reports a hidden mark of a different tab only after a long age", async () => {
    const world = createWorld();
    const crashed = world.openPage(createFakeStorage());
    crashed.hide();
    crashed.die();
    const other = world.openPage(createFakeStorage());
    world.clock.advance(10 * MINUTE);
    expect(await world.collect(other)).toEqual([]);
    world.clock.advance(10 * MINUTE);
    expect(await world.collect(other)).toMatchObject([{ verdict: "crash", basis: "other-tab", mark: { state: "hidden" } }]);
  });

  it("reports a frozen mark of a different tab only after a day, as a discard", async () => {
    const world = createWorld();
    const frozen = world.openPage(createFakeStorage());
    frozen.hide();
    frozen.freeze();
    const other = world.openPage(createFakeStorage());
    world.clock.advance(3 * HOUR);
    expect(await world.collect(other)).toEqual([]);
    world.clock.advance(22 * HOUR);
    expect(await world.collect(other)).toMatchObject([{ verdict: "discard", basis: "other-tab", mark: { state: "frozen" } }]);
  });

  it("clears an old mark of the back/forward cache with no report", async () => {
    const world = createWorld();
    const session = createFakeStorage();
    const cached = world.openPage(session);
    cached.pagehide(true);
    const next = world.openPage(session);
    expect(await world.collect(next)).toEqual([]);
    expect(world.markOf(cached.handle.loadId)).toBeDefined();
    world.clock.advance(25 * HOUR);
    expect(await world.collect(next)).toEqual([]);
    expect(world.markOf(cached.handle.loadId)).toBeUndefined();
  });

  it("gives a mark to one classifier only when two loads examine it at the same time", async () => {
    const world = createWorld();
    const crashed = world.openPage(createFakeStorage());
    crashed.die();
    const first = world.openPage(createFakeStorage());
    const second = world.openPage(createFakeStorage());
    world.clock.advance(4 * BEAT);
    const pendingFirst = first.handle.collectStale();
    const pendingSecond = second.handle.collectStale();
    await flushMicrotasks();
    world.clock.advance(BEAT);
    const reports = [...(await pendingFirst), ...(await pendingSecond)];
    expect(reports.map((report) => report.mark.id)).toEqual([crashed.handle.loadId]);
  });

  it("does not report a mark that a different load claimed during the wait", async () => {
    const world = createWorld();
    const crashed = world.openPage(createFakeStorage());
    crashed.die();
    const page = world.openPage(createFakeStorage());
    world.clock.advance(4 * BEAT);
    const pending = page.handle.collectStale();
    const key = `plt.live.mark:${crashed.handle.loadId}`;
    const claimed = parseLiveMark(world.local.getItem(key) ?? "");
    expect(claimed?.claim).toBe(page.handle.loadId);
    world.local.setItem(key, JSON.stringify({ ...claimed, claim: "load-elsewhere" }));
    await flushMicrotasks();
    world.clock.advance(BEAT);
    expect(await pending).toEqual([]);
    expect(world.markOf(crashed.handle.loadId)?.claim).toBe("load-elsewhere");
  });

  it("counts the answer to a ping when the owner cannot write its mark", async () => {
    const world = createWorld();
    let full = false;
    const quota = {
      get length() {
        return world.local.length;
      },
      key: (index: number) => world.local.key(index),
      getItem: (key: string) => world.local.getItem(key),
      setItem: (key: string, value: string) => {
        if (full) throw new Error("QuotaExceededError");
        world.local.setItem(key, value);
      },
      removeItem: (key: string) => world.local.removeItem(key),
    };
    const busy = world.openPage(createFakeStorage());
    busy.die(); // No beats and no answers from this one
    const other = world.openPage(createFakeStorage());
    // A live page whose storage is full: it answers, but its writes fail
    const live = startLiveMark({
      document: Object.assign(createFakeEventTarget(), { visibilityState: "visible" }),
      window: createFakeEventTarget(),
      lifecycle: createPageLifecycle({
        document: Object.assign(createFakeEventTarget(), { visibilityState: "visible" }),
        window: createFakeEventTarget(),
      }),
      localStorage: quota,
      timers: world.clock.createTimers(),
      now: () => world.clock.now(),
      openChannel: (name) => world.hub.open(name),
      randomId: () => "load-full",
    });
    full = true;
    world.clock.advance(4 * BEAT);
    const reports = await world.collect(other);
    expect(reports.map((report) => report.mark.id)).toEqual([busy.handle.loadId]);
    expect(world.markOf("load-full")?.claim).toBeUndefined();
    live?.stop();
  });

  it("removes a value that is not a mark", async () => {
    const world = createWorld();
    world.local.setItem("plt.live.mark:junk", "{not json");
    const page = world.openPage(createFakeStorage());
    expect(await world.collect(page)).toEqual([]);
    expect(world.local.getItem("plt.live.mark:junk")).toBeNull();
  });
});

describe("parseLiveMark and cleanPath", () => {
  it("refuses a value of a different format", () => {
    expect(parseLiveMark("null")).toBeUndefined();
    expect(parseLiveMark(JSON.stringify({ v: 2, id: "a", path: "/", start: 0, beat: 0, state: "visible" }))).toBeUndefined();
    expect(parseLiveMark(JSON.stringify({ v: 1, id: "a", path: "/", start: 0, beat: 0, state: "gone" }))).toBeUndefined();
  });

  it("removes the query string and the hash", () => {
    expect(cleanPath("/a/b?x=1#y")).toBe("/a/b");
    expect(cleanPath("/a#y?x")).toBe("/a");
    expect(cleanPath("x".repeat(300))).toHaveLength(256);
  });
});
