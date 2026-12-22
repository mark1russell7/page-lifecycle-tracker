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
  createFakeLocks,
  createFakeStorage,
  flushMicrotasks,
  type FakeChannel,
  type FakeLockClient,
  type FakeStorage,
} from "./test-fakes.ts";

const BEAT = 5_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function createWorld(extra: Partial<LiveMarkOptions> = {}, settings: { locks?: boolean } = {}) {
  const locks = settings.locks ? createFakeLocks() : undefined;
  const clock = createFakeClock();
  const local = createFakeStorage();
  const hub = createFakeChannelHub();
  let count = 0;

  function openPage(session: FakeStorage, init: { wasDiscarded?: boolean | "unsupported"; visibility?: "visible" | "hidden" } = {}) {
    const base = { visibilityState: init.visibility ?? "visible", hasFocus: () => true };
    // Only Chromium has document.wasDiscarded
    const document = Object.assign(
      createFakeEventTarget(),
      init.wasDiscarded === "unsupported" ? base : { ...base, wasDiscarded: init.wasDiscarded ?? false },
    );
    const lockClient: FakeLockClient | undefined = locks?.client();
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
      locks: lockClient ?? null,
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
        lockClient?.releaseAll();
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

  return { clock, local, hub, locks, openPage, collect, markOf };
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

  it("keeps the last valid trace, and the report of a crash has it", async () => {
    const [first, second] = ["a".repeat(32), "b".repeat(32)] as const;
    let active: { traceId: string; spanId?: string } | undefined = { traceId: first };
    const world = createWorld({ trace: () => active });
    const session = createFakeStorage();
    const page = world.openPage(session);
    expect(world.markOf(page.handle.loadId)?.trace).toEqual({ traceId: first });
    // The trace of an action stays for the beats of the timer, which have no active trace
    active = { traceId: second, spanId: "c".repeat(16) };
    page.handle.action("zoom");
    active = undefined;
    world.clock.advance(BEAT);
    expect(world.markOf(page.handle.loadId)?.trace).toEqual({ traceId: second, spanId: "c".repeat(16) });
    page.die();
    const next = world.openPage(session);
    expect(await world.collect(next)).toMatchObject([{ verdict: "crash", mark: { trace: { traceId: second, spanId: "c".repeat(16) } } }]);
  });

  it("writes no trace for ids that are not valid, and ignores a trace function that throws", () => {
    const traces: (() => { traceId: string; spanId?: string } | undefined)[] = [
      () => ({ traceId: "0".repeat(32) }),
      () => ({ traceId: "secret text", spanId: "c".repeat(16) }),
      () => {
        throw new Error("no trace");
      },
    ];
    for (const trace of traces) {
      const world = createWorld({ trace });
      expect(world.markOf(world.openPage(createFakeStorage()).handle.loadId)).not.toHaveProperty("trace");
    }
    const world = createWorld({ trace: () => ({ traceId: "a".repeat(32), spanId: "0".repeat(16) }) });
    expect(world.markOf(world.openPage(createFakeStorage()).handle.loadId)?.trace).toEqual({ traceId: "a".repeat(32) });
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

  it("unrefs its interval and its channel, but not the ping timer that a caller waits for", async () => {
    const unrefs: string[] = [];
    let timeouts = 0;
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
      timers: {
        setInterval: () => handleOf("interval"),
        clearInterval: vi.fn(),
        setTimeout: () => {
          timeouts++;
          return handleOf("timeout");
        },
      },
      openChannel: () => channel,
      locks: null,
      now: () => 10 * HOUR,
    });
    void handle?.collectStale();
    await flushMicrotasks();
    expect(timeouts).toBe(1);
    expect(unrefs.sort()).toEqual(["channel", "interval"]);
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

  it("checks a mark of the same tab after a discard as a discard with the basis wasDiscarded", () => {
    expect(classifyStaleMark(mark({ id: "previous", state: "hidden" }), { ...context, wasDiscarded: true })).toEqual({
      action: "check",
      verdict: "discard",
      basis: "wasDiscarded",
    });
  });

  it("checks a mark of the same tab at once as a crash with the basis same-tab", () => {
    expect(classifyStaleMark(mark({ id: "previous" }), context)).toEqual({ action: "check", verdict: "crash", basis: "same-tab" });
    expect(classifyStaleMark(mark({ id: "previous", state: "hidden" }), context)).toEqual({
      action: "check",
      verdict: "crash",
      basis: "same-tab",
    });
  });

  it("infers a discard for a hidden or frozen mark of the same tab where the browser has no wasDiscarded", () => {
    const unsupported = { ...context, wasDiscarded: undefined };
    for (const state of ["hidden", "frozen"] as const) {
      expect(classifyStaleMark(mark({ id: "previous", state }), unsupported)).toEqual({
        action: "check",
        verdict: "discard",
        basis: "inferred",
      });
    }
    expect(classifyStaleMark(mark({ id: "previous" }), unsupported)).toEqual({ action: "check", verdict: "crash", basis: "same-tab" });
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
    // The load did not answer the ping during one beat
    expect(reports).toEqual([
      {
        verdict: "crash",
        basis: "same-tab",
        probe: "ping",
        mark: expect.objectContaining({ id: first.handle.loadId, state: "visible", actions: ["zoom"] }),
        age: 2_000 + BEAT,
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
    expect(reports).toMatchObject([{ verdict: "discard", basis: "wasDiscarded", probe: "ping", mark: { state: "hidden" } }]);
  });

  it("infers a discard of a hidden page where the browser has no wasDiscarded", async () => {
    const world = createWorld();
    const session = createFakeStorage();
    const first = world.openPage(session, { wasDiscarded: "unsupported" });
    expect(first.handle.wasDiscarded).toBeUndefined();
    first.hide();
    first.die();
    world.clock.advance(HOUR);
    const second = world.openPage(session, { wasDiscarded: "unsupported" });
    expect(await world.collect(second)).toMatchObject([{ verdict: "discard", basis: "inferred", mark: { state: "hidden" } }]);

    // A visible page of the same tab is still a crash
    second.die();
    const third = world.openPage(session, { wasDiscarded: "unsupported" });
    expect(await world.collect(third)).toMatchObject([{ verdict: "crash", basis: "same-tab", mark: { id: second.handle.loadId } }]);
  });

  it.each([false, true])("does not report the live original of a duplicated tab (locks: %s)", async (locks) => {
    const world = createWorld({}, { locks });
    const session = createFakeStorage();
    const original = world.openPage(session);
    await flushMicrotasks();
    world.clock.advance(2_000);
    // A duplicated tab copies sessionStorage. Thus its previous load is the live load of the original
    const copy = createFakeStorage();
    for (const [name, value] of session.entries()) copy.setItem(name, value);
    const duplicate = world.openPage(copy);
    expect(duplicate.handle.previousLoadId).toBe(original.handle.loadId);
    expect(await world.collect(duplicate)).toEqual([]);
    expect(world.markOf(original.handle.loadId)).toMatchObject({ id: original.handle.loadId });
    expect(world.markOf(original.handle.loadId)?.claim).toBeUndefined();
    world.clock.advance(BEAT);
    expect(original.handle.isRevived()).toBe(false);
    expect(session.getItem("plt.live.tab")).toBe(original.handle.loadId);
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

  it("writes the mark again with revived when a suspended tab continues after a report, without locks", async () => {
    const revivals: LiveMark[] = [];
    const world = createWorld({ onRevived: (mark) => revivals.push(mark) });
    const suspended = world.openPage(createFakeStorage());
    suspended.pause(true); // A suspend with no freeze event, or a long hang
    const other = world.openPage(createFakeStorage());
    world.clock.advance(5 * BEAT);
    expect(await world.collect(other)).toMatchObject([{ verdict: "crash", basis: "other-tab", probe: "ping" }]);
    expect(world.markOf(suspended.handle.loadId)).toBeUndefined();
    expect(suspended.handle.isRevived()).toBe(false);

    suspended.pause(false);
    world.clock.advance(BEAT);
    expect(suspended.handle.isRevived()).toBe(true);
    expect(world.markOf(suspended.handle.loadId)).toMatchObject({ id: suspended.handle.loadId, revived: true });
    expect(revivals).toMatchObject([{ id: suspended.handle.loadId, revived: true }]);

    // The load continues normally: one revival, and a clean end removes the mark
    suspended.hide();
    world.clock.advance(BEAT);
    expect(world.markOf(suspended.handle.loadId)).toMatchObject({ state: "hidden", revived: true });
    expect(revivals).toHaveLength(1);
    suspended.pagehide(false);
    expect(world.markOf(suspended.handle.loadId)).toBeUndefined();
  });

  it("tells about a revival at the end of a load that a different load reported before its next write", async () => {
    const revivals: LiveMark[] = [];
    const world = createWorld({ onRevived: (mark) => revivals.push(mark) });
    const suspended = world.openPage(createFakeStorage());
    suspended.pause(true);
    const other = world.openPage(createFakeStorage());
    world.clock.advance(5 * BEAT);
    expect(await world.collect(other)).toHaveLength(1);
    suspended.pause(false);
    suspended.pagehide(false);
    expect(revivals).toMatchObject([{ id: suspended.handle.loadId, revived: true }]);
    expect(suspended.handle.isRevived()).toBe(true);
    expect(world.markOf(suspended.handle.loadId)).toBeUndefined();
  });

  it("ignores an onRevived callback that throws", async () => {
    const world = createWorld({
      onRevived: () => {
        throw new Error("no sender");
      },
    });
    const suspended = world.openPage(createFakeStorage());
    suspended.pause(true);
    const other = world.openPage(createFakeStorage());
    world.clock.advance(5 * BEAT);
    await world.collect(other);
    suspended.pause(false);
    world.clock.advance(BEAT);
    expect(world.markOf(suspended.handle.loadId)?.revived).toBe(true);
  });

  it("holds a Web Lock while the load is alive, and releases it in the back/forward cache and at the end", async () => {
    const world = createWorld({}, { locks: true });
    const page = world.openPage(createFakeStorage());
    await flushMicrotasks();
    const name = `plt.live.load:${page.handle.loadId}`;
    expect(world.locks?.held()).toEqual([name]);
    expect(world.markOf(page.handle.loadId)?.lock).toBe(true);

    page.pagehide(true);
    await flushMicrotasks();
    expect(world.locks?.held()).toEqual([]);
    expect(world.markOf(page.handle.loadId)).toMatchObject({ bfcache: true });
    expect(world.markOf(page.handle.loadId)?.lock).toBeUndefined();

    page.pageshow();
    await flushMicrotasks();
    expect(world.locks?.held()).toEqual([name]);
    expect(world.markOf(page.handle.loadId)?.lock).toBe(true);

    page.pagehide(false);
    await flushMicrotasks();
    expect(world.locks?.held()).toEqual([]);
  });

  it("reports a crash at once with the probe lock when the lock of the load is free", async () => {
    const world = createWorld({}, { locks: true });
    const session = createFakeStorage();
    const first = world.openPage(session);
    await flushMicrotasks();
    first.die();
    world.clock.advance(1_000);
    const second = world.openPage(session);
    let reports: unknown;
    void second.handle.collectStale().then((value) => {
      reports = value;
    });
    // No ping, thus no wait for a timer
    await flushMicrotasks();
    expect(reports).toMatchObject([{ verdict: "crash", basis: "same-tab", probe: "lock", age: 1_000 }]);
    expect(world.hub.sent).toEqual([]);
  });

  it("records a hang one time when a load holds its lock but does not answer, and keeps its mark", async () => {
    const world = createWorld({}, { locks: true });
    const hung = world.openPage(createFakeStorage());
    await flushMicrotasks();
    hung.pause(true); // The main thread hangs. The browser keeps the lock
    const other = world.openPage(createFakeStorage());
    world.clock.advance(5 * BEAT);
    const reports = await world.collect(other);
    expect(reports).toMatchObject([{ verdict: "hang", basis: "other-tab", probe: "lock", mark: { id: hung.handle.loadId } }]);
    expect(reports[0]?.mark.hang).toBeUndefined();
    const kept = world.markOf(hung.handle.loadId);
    expect(kept?.hang).toBe(kept?.beat);
    expect(kept?.claim).toBeUndefined();

    // The same hang gets no second report
    world.clock.advance(5 * BEAT);
    expect(await world.collect(other)).toEqual([]);

    // The hang ends: the owner writes its mark, with no hang and no revival
    hung.pause(false);
    world.clock.advance(BEAT);
    expect(world.markOf(hung.handle.loadId)?.hang).toBeUndefined();
    expect(hung.handle.isRevived()).toBe(false);

    // A crash after the hang is a crash
    hung.die();
    world.clock.advance(5 * BEAT);
    expect(await world.collect(other)).toMatchObject([{ verdict: "crash", probe: "lock", mark: { id: hung.handle.loadId } }]);
  });

  it("does not report a hidden load that holds its lock, also after a long pause, and sends no ping", async () => {
    const world = createWorld({}, { locks: true });
    const suspended = world.openPage(createFakeStorage());
    await flushMicrotasks();
    suspended.hide();
    suspended.pause(true); // A suspended background tab: no timers and no messages, but the browser keeps the lock
    const other = world.openPage(createFakeStorage());
    world.clock.advance(20 * MINUTE);
    expect(await world.collect(other)).toEqual([]);
    const kept = world.markOf(suspended.handle.loadId);
    expect(kept).toMatchObject({ state: "hidden", lock: true });
    expect(kept?.claim).toBeUndefined();
    expect(kept?.hang).toBeUndefined();
    expect(world.hub.sent).toEqual([]);
  });

  it("looks again at the next collection before it reports a hang of a load of the same tab", async () => {
    const world = createWorld({}, { locks: true });
    const session = createFakeStorage();
    const original = world.openPage(session);
    await flushMicrotasks();
    original.pause(true); // The original hangs while it is visible
    const copy = createFakeStorage();
    for (const [name, value] of session.entries()) copy.setItem(name, value);
    const duplicate = world.openPage(copy);
    expect(await world.collect(duplicate)).toEqual([]);
    expect(world.hub.sent).toEqual([]);
    expect(await world.collect(duplicate)).toMatchObject([{ verdict: "hang", basis: "same-tab", probe: "lock" }]);
  });

  it("uses the ping when the browser refuses the Web Locks requests", async () => {
    const refused = {
      request: () => Promise.reject(new Error("SecurityError")),
      query: () => Promise.reject(new Error("SecurityError")),
    };
    const world = createWorld({ locks: refused });
    const crashed = world.openPage(createFakeStorage());
    crashed.die();
    const other = world.openPage(createFakeStorage());
    world.clock.advance(4 * BEAT);
    expect(await world.collect(other)).toMatchObject([{ verdict: "crash", probe: "ping", mark: { id: crashed.handle.loadId } }]);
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

  it.each([false, true])("gives a mark to one classifier only when two loads examine it at the same time (locks: %s)", async (locks) => {
    const world = createWorld({}, { locks });
    const crashed = world.openPage(createFakeStorage());
    await flushMicrotasks();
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
    // With locks, the claim lock stops the second classifier before it writes a claim
    const claims = world.local.changes.filter(
      (change) => change.key === `plt.live.mark:${crashed.handle.loadId}` && parseLiveMark(change.value ?? "")?.claim !== undefined,
    );
    expect(claims).toHaveLength(locks ? 1 : 2);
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
      locks: null,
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
