/**
 * Regression tests for what the lifecycle remembers about a failed connection.
 *
 * The backoff schedule already lived in the controller; these tests pin the metadata around it:
 * how many attempts have been made since the last good connection, when the next one is
 * scheduled, the last error the socket recorded before it dropped, whether a manual retry makes
 * sense, and what a manual retry does to the schedule. They also pin the two places a failure
 * ends up instead — a permanent error that sends the client to `/login`, and a disconnect that
 * happens before the first load.
 *
 * The controller is the real one; the client, the instance and the application state are fakes
 * that record connections and let a test emit socket events. `Math.random` is pinned so the
 * backoff lands on a whole number of milliseconds, and the clock is fake so a test can wait the
 * schedule out or check it never fires again.
 */
import { createRoot } from "solid-js";

import { ConnectionState } from "@stoat/lib";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { State as ApplicationState } from "@revolt/state";
import type Instance from "../instance/Instance";
import ClientController, { State } from "./Controller";

/**
 * What the fakes record across a test: where a transition sent the browser, and how many times
 * the client was told to connect.
 */
const harness = vi.hoisted(() => ({
  connects: 0,
  nav: [] as string[],
}));

/**
 * The root every controller was built in, so a test can tear it down with its signals.
 */
const roots: Array<() => void> = [];

vi.mock("@lingui/core/macro", () => ({ t: (message: unknown) => message }));

vi.mock("@solidjs/router", () => ({
  useNavigate: () => (path: string) => harness.nav.push(path),
}));

vi.mock("@revolt/i18n", () => ({
  useError: () => (error: unknown) => String(error),
}));

/**
 * The `@revolt/ui` barrel drags in `solid-forms`, which resolves `fast-deep-equal/es6` through a
 * directory import the test runner does not support. The controller only wants `useSnackbar`.
 */
vi.mock("@revolt/ui", () => ({
  useSnackbar: () => ({ show: () => undefined }),
}));

vi.mock("./NotificationsController", () => ({
  killServiceWorkerSubscription: () => undefined,
}));

vi.mock("detect-browser", () => ({ detect: () => undefined }));

vi.mock("@stoat/lib", () => ({
  API: { API: class {} },
  ConnectionState: { Idle: 0, Connecting: 1, Connected: 2, Disconnected: 3 },
}));

/**
 * An event bus: what the controller subscribes to, and what a test fires into it.
 */
function createBus() {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();

  return {
    on(event: string, handler: (...args: unknown[]) => void) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    emit(event: string, ...args: unknown[]) {
      for (const handler of handlers.get(event) ?? []) handler(...args);
    },
  };
}

/**
 * A client the controller can be handed: the socket bus it listens for drops on, the client bus
 * it listens for readiness on, the options object it configures, and the methods it calls.
 */
function createClient() {
  const events = Object.assign(createBus(), {
    lastError: undefined as unknown,
  });
  const client = createBus();

  return {
    events,
    on: client.on,
    emit: client.emit,
    options: {} as Record<string, unknown>,
    api: { get: () => Promise.resolve({ onboarding: false }) },
    initConfig: () => Promise.resolve(),
    useExistingSession: () => undefined,
    connect: () => {
      harness.connects += 1;
    },
    dispose: () => undefined,
    logout: () => undefined,
  };
}

/**
 * One client and one controller, wired together the way the constructor does it. The controller
 * is built inside a root, the way `ClientContext` builds it, so its signals are disposable.
 */
function create() {
  const client = createClient();
  const instance = {
    apiUrl: "https://api.example.com",
    client,
    newClient: () => client,
  };

  const state = {
    auth: {
      globalError: undefined,
      getSession: () => ({ userId: "user", token: "token" }),
      markValid: () => undefined,
    },
    hydrate: () => Promise.resolve(),
    notifications: {
      isMuted: () => false,
      isChannelMuted: () => false,
    },
  };

  let controller!: ClientController;
  roots.push(
    createRoot((dispose) => {
      controller = new ClientController(
        state as unknown as ApplicationState,
        instance as unknown as Instance,
        () => undefined,
      );
      return dispose;
    }),
  );

  return { client, controller };
}

/**
 * Let the promises the constructor started settle.
 */
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

/**
 * A controller that has loaded once: constructed, hydrated, and told the socket is ready.
 */
async function boot() {
  const started = create();
  await flush();
  started.client.emit("ready");
  await flush();
  return started;
}

/**
 * The socket recording an error and announcing it dropped.
 */
function drop(client: ReturnType<typeof createClient>, error: unknown) {
  client.events.lastError = error;
  client.events.emit("state", ConnectionState.Disconnected);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("location", { hash: "" });
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  while (roots.length > 0) roots.pop()!();
  harness.nav.length = 0;
  harness.connects = 0;
});

describe("the backoff it schedules", () => {
  test("a dropped connection records the error and schedules the next attempt", async () => {
    const { client, controller } = await boot();
    const lifecycle = controller.lifecycle;

    expect(lifecycle.loadedOnce()).toBe(true);

    const before = Date.now();
    drop(client, "socket died");

    expect(lifecycle.state()).toBe(State.Disconnected);
    expect(lifecycle.attempts()).toBe(1);
    expect(lifecycle.lastError()).toBe("socket died");
    expect(lifecycle.nextRetry()).toBe(before + 800);
    expect(lifecycle.canRetry()).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  test("the schedule fires, and the next failure backs off further", async () => {
    const { client, controller } = await boot();
    const lifecycle = controller.lifecycle;

    drop(client, "socket died");
    await vi.advanceTimersByTimeAsync(800);

    expect(lifecycle.state()).toBe(State.Reconnecting);
    expect(harness.connects).toBe(2);
    expect(lifecycle.nextRetry()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    drop(client, "socket died again");

    expect(lifecycle.attempts()).toBe(2);
    expect(lifecycle.nextRetry()).toBe(Date.now() + 2400);
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe("the manual retry", () => {
  test("it reconnects now and leaves the schedule alone", async () => {
    const { client, controller } = await boot();
    const lifecycle = controller.lifecycle;

    drop(client, "socket died");
    lifecycle.retry();

    expect(lifecycle.state()).toBe(State.Reconnecting);
    expect(lifecycle.nextRetry()).toBe(0);
    expect(lifecycle.canRetry()).toBe(false);
    expect(harness.connects).toBe(2);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(harness.connects).toBe(2);
  });

  test("a connection that comes back clears what the failure recorded", async () => {
    const { client, controller } = await boot();
    const lifecycle = controller.lifecycle;

    drop(client, "socket died");
    lifecycle.retry();
    client.emit("ready");
    await flush();

    expect(lifecycle.state()).toBe(State.Connected);
    expect(lifecycle.attempts()).toBe(0);
    expect(lifecycle.nextRetry()).toBe(0);
    expect(lifecycle.lastError()).toBe(undefined);
    expect(lifecycle.loadedOnce()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the browser going offline", () => {
  test("a drop while offline stops the backoff and waits for the browser", async () => {
    vi.stubGlobal("navigator", { onLine: false });

    const { client, controller } = await boot();
    const lifecycle = controller.lifecycle;

    drop(client, "socket died");

    expect(lifecycle.state()).toBe(State.Offline);
    expect(lifecycle.attempts()).toBe(1);
    expect(lifecycle.canRetry()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    lifecycle.retry();
    expect(lifecycle.state()).toBe(State.Reconnecting);
  });
});

describe("the failures that end the client", () => {
  test("a permanent error sends the browser to the login screen", async () => {
    const { controller } = await boot();
    const lifecycle = controller.lifecycle;

    lifecycle.showError({ type: "AuthorizationFailed" });

    expect(lifecycle.state()).toBe(State.Error);
    expect(lifecycle.permanentError).toEqual({ type: "AuthorizationFailed" });
    expect(harness.nav).toEqual(["/login"]);
  });

  test("a disconnect before the first load is permanent", async () => {
    const { client, controller } = create();
    await flush();
    const lifecycle = controller.lifecycle;

    expect(lifecycle.loadedOnce()).toBe(false);
    drop(client, { message: "socket died" });

    expect(lifecycle.state()).toBe(State.Error);
    expect(lifecycle.lastError()).toEqual({ message: "socket died" });
    expect(lifecycle.permanentError).toEqual({ type: "SocketError" });
    expect(harness.nav).toEqual(["/login"]);
  });
});
