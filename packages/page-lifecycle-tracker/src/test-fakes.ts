type Listener = (event?: unknown) => void;

type Registration = { type: string; listener: Listener; capture: boolean };

/** A fake event target that records its listeners. */
export type FakeEventTarget = {
  addEventListener(type: string, listener: Listener, options?: { capture?: boolean }): void;
  removeEventListener(type: string, listener: Listener, options?: { capture?: boolean }): void;
  /** This method sends the event to the capture listeners first, as a browser does at the target. */
  dispatch(type: string, event?: unknown): void;
  listeners(): Registration[];
};

/** This function makes a fake event target for the tests. */
export function createFakeEventTarget(): FakeEventTarget {
  const listeners: Registration[] = [];
  return {
    addEventListener(type, listener, options) {
      listeners.push({ type, listener, capture: options?.capture === true });
    },
    removeEventListener(type, listener, options) {
      const index = listeners.findIndex((l) => l.type === type && l.listener === listener && l.capture === (options?.capture === true));
      if (index >= 0) listeners.splice(index, 1);
    },
    dispatch(type, event) {
      const matching = listeners.filter((l) => l.type === type);
      for (const l of [...matching.filter((m) => m.capture), ...matching.filter((m) => !m.capture)]) l.listener(event);
    },
    listeners() {
      return [...listeners];
    },
  };
}

/** A change of a fake storage: a key that appears or a key that goes. */
export type StorageChange = { type: "create" | "update" | "remove"; key: string; value?: string };

/** A fake `localStorage` or `sessionStorage` that records each change of its keys. */
export type FakeStorage = {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  entries(): Map<string, string>;
  changes: StorageChange[];
  /** When true, each call throws, as a blocked storage does. */
  broken: boolean;
};

/** This function makes a fake storage. */
export function createFakeStorage(): FakeStorage {
  const map = new Map<string, string>();
  const storage: FakeStorage = {
    changes: [],
    broken: false,
    get length() {
      if (storage.broken) throw new Error("blocked");
      return map.size;
    },
    key(index) {
      if (storage.broken) throw new Error("blocked");
      return [...map.keys()][index] ?? null;
    },
    getItem(key) {
      if (storage.broken) throw new Error("blocked");
      return map.get(key) ?? null;
    },
    setItem(key, value) {
      if (storage.broken) throw new Error("blocked");
      storage.changes.push({ type: map.has(key) ? "update" : "create", key, value });
      map.set(key, String(value));
    },
    removeItem(key) {
      if (storage.broken) throw new Error("blocked");
      if (map.delete(key)) storage.changes.push({ type: "remove", key });
    },
    entries: () => new Map(map),
  };
  return storage;
}

/** The timers of one fake page. A paused page operates no timers, as a frozen page. */
export type FakeTimers = {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  setTimeout(callback: () => void, ms: number): unknown;
  paused: boolean;
  /** This method removes all timers of the page, as at the end of a dead page. */
  clearAll(): void;
};

/** A fake wall clock for many pages. */
export type FakeClock = {
  now(): number;
  /** This method moves the time forward and starts each due timer of each page that is not paused. */
  advance(ms: number): void;
  createTimers(): FakeTimers;
};

type FakeTimer = { id: number; at: number; every: number | undefined; callback: () => void; owner: FakeTimers };

/** This function makes a fake clock that starts at `start`. */
export function createFakeClock(start = 1_700_000_000_000): FakeClock {
  let time = start;
  let nextId = 1;
  const timers = new Map<number, FakeTimer>();
  const add = (owner: FakeTimers, callback: () => void, ms: number, every: number | undefined): number => {
    const id = nextId++;
    timers.set(id, { id, at: time + Math.max(0, ms), every, callback, owner });
    return id;
  };
  return {
    now: () => time,
    advance(ms) {
      const target = time + ms;
      for (;;) {
        let due: FakeTimer | undefined;
        for (const timer of timers.values()) {
          if (timer.owner.paused || timer.at > target) continue;
          if (!due || timer.at < due.at) due = timer;
        }
        if (!due) break;
        time = Math.max(time, due.at);
        if (due.every === undefined) timers.delete(due.id);
        else due.at = Math.max(due.at + due.every, time + due.every);
        due.callback();
      }
      time = target;
    },
    createTimers() {
      const owner: FakeTimers = {
        paused: false,
        setInterval: (callback, ms) => add(owner, callback, ms, Math.max(1, ms)),
        clearInterval: (handle) => {
          timers.delete(handle as number);
        },
        setTimeout: (callback, ms) => add(owner, callback, ms, undefined),
        clearAll: () => {
          for (const timer of [...timers.values()]) if (timer.owner === owner) timers.delete(timer.id);
        },
      };
      return owner;
    },
  };
}

type ChannelListener = (event: { data?: unknown }) => void;

/** A fake `BroadcastChannel`. A muted channel gets no messages, as a frozen page. */
export type FakeChannel = {
  readonly name: string;
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: ChannelListener): void;
  removeEventListener(type: "message", listener: ChannelListener): void;
  close(): void;
  muted: boolean;
  closed: boolean;
};

/** The channels of one origin. A message goes to each other open channel of the same name, in a microtask. */
export type FakeChannelHub = {
  open(name: string): FakeChannel;
  sent: unknown[];
};

/** This function makes a fake hub of channels. */
export function createFakeChannelHub(): FakeChannelHub {
  const channels = new Set<FakeChannel>();
  const hub: FakeChannelHub = {
    sent: [],
    open(name) {
      const listeners = new Set<ChannelListener>();
      const channel: FakeChannel = {
        name,
        muted: false,
        closed: false,
        postMessage(message) {
          if (channel.closed) throw new Error("closed");
          hub.sent.push(message);
          const data: unknown = JSON.parse(JSON.stringify(message));
          for (const other of channels) {
            if (other === channel || other.name !== name) continue;
            void Promise.resolve().then(() => {
              if (!other.closed && !other.muted) (other as unknown as { deliver(data: unknown): void }).deliver(data);
            });
          }
        },
        addEventListener: (_type, listener) => listeners.add(listener),
        removeEventListener: (_type, listener) => listeners.delete(listener),
        close() {
          channel.closed = true;
          channels.delete(channel);
        },
      };
      Object.assign(channel, {
        deliver: (data: unknown) => {
          for (const listener of [...listeners]) listener({ data });
        },
      });
      channels.add(channel);
      return channel;
    },
  };
  return hub;
}

/** This function waits until the queued microtasks are done, for the messages of a fake channel. */
export async function flushMicrotasks(rounds = 30): Promise<void> {
  for (let index = 0; index < rounds; index++) await Promise.resolve();
}

/** The `navigator.locks` of one fake page. */
export type FakeLockClient = {
  request(name: string, options: { ifAvailable?: boolean }, callback: (lock: unknown) => unknown): Promise<unknown>;
  query(): Promise<{ held: Array<{ name: string }> }>;
  /** This method releases each lock of the page, as the browser does when the page dies. */
  releaseAll(): void;
};

/** The Web Locks of one origin. A lock is exclusive. */
export type FakeLocks = {
  client(): FakeLockClient;
  held(): string[];
};

type Holder = { client: FakeLockClient; release: () => void };
type Waiter = { name: string; client: FakeLockClient; grant: () => void };

/** This function makes the fake Web Locks of an origin. */
export function createFakeLocks(): FakeLocks {
  const holders = new Map<string, Holder>();
  const waiters: Waiter[] = [];
  const next = (): void => {
    for (const waiter of [...waiters]) {
      if (holders.has(waiter.name)) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.grant();
    }
  };
  return {
    held: () => [...holders.keys()],
    client() {
      const client: FakeLockClient = {
        request(name, options, callback) {
          return new Promise((resolve, reject) => {
            const grant = (): void => {
              let released = false;
              const release = (): void => {
                if (released) return;
                released = true;
                if (holders.get(name)?.release === release) holders.delete(name);
                next();
              };
              holders.set(name, { client, release });
              Promise.resolve()
                .then(() => callback({ name }))
                .then(
                  (value) => {
                    release();
                    resolve(value);
                  },
                  (error: unknown) => {
                    release();
                    reject(error instanceof Error ? error : new Error(String(error)));
                  },
                );
            };
            if (!holders.has(name)) grant();
            else if (options.ifAvailable) Promise.resolve().then(() => callback(null)).then(resolve, reject);
            else waiters.push({ name, client, grant });
          });
        },
        query: () => Promise.resolve({ held: [...holders.keys()].map((name) => ({ name })) }),
        releaseAll() {
          for (const waiter of [...waiters]) if (waiter.client === client) waiters.splice(waiters.indexOf(waiter), 1);
          for (const holder of [...holders.values()]) if (holder.client === client) holder.release();
        },
      };
      return client;
    },
  };
}
