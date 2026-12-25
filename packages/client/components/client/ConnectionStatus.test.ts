/**
 * @vitest-environment jsdom
 *
 * Unit tests for the connection status drawn while the client connects for the first time,
 * or reconnects before it has loaded once.
 *
 * The lifecycle owns the backoff; the status only reads it. It draws which state the client is
 * in, how many attempts have been made, when the next retry is scheduled, which endpoint it is
 * talking to, the last error the socket recorded, and a manual retry while one makes sense.
 * The countdown re-reads the clock once a second, so a test drives the clock forward and reads
 * the rendered line back.
 *
 * `useClientLifecycle`, `useInstance` and the three UI primitives are mocked, and the real
 * `ConnectionStatus` renders into jsdom. The lifecycle accessors are plain functions over a
 * record a test mutates, so a test can put the client in any state without building one.
 */
import { render } from "solid-js/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ConnectionStatus } from "./ConnectionStatus";

/**
 * The probe components read `props` outside a tracked scope on purpose: they exist to be
 * found in the rendered output, not to react to their props.
 */
/* eslint-disable solid/reactivity */

/**
 * The connection states `ConnectionStatus` branches on, spelled the way the lifecycle does.
 */
type Phase =
  | "Connecting"
  | "Connected"
  | "Disconnected"
  | "Reconnecting"
  | "Offline";

/**
 * Lifecycle state a test drives. `retry` records how often the manual button was pressed, and
 * moves the client into `Reconnecting` the way the lifecycle does.
 */
const state = vi.hoisted(() => ({
  attempts: 0,
  canRetry: false,
  lastError: undefined as unknown,
  nextRetry: 0,
  phase: "Connecting" as Phase,
  retries: 0,
}));

vi.mock("./Controller", () => ({
  State: {
    Connecting: "Connecting",
    Connected: "Connected",
    Disconnected: "Disconnected",
    Reconnecting: "Reconnecting",
    Offline: "Offline",
  },
}));

vi.mock("./index", () => ({
  useClientLifecycle: () => ({
    lifecycle: {
      attempts: () => state.attempts,
      canRetry: () => state.canRetry,
      lastError: () => state.lastError,
      nextRetry: () => state.nextRetry,
      retry: () => {
        state.retries += 1;
        state.phase = "Reconnecting";
        state.nextRetry = 0;
      },
      state: () => state.phase,
    },
  }),
}));

vi.mock("@revolt/instance", () => ({
  useInstance: () => ({ apiUrl: "https://api.example.com" }),
}));

vi.mock("@lingui/solid/macro", () => ({
  useLingui: () => ({
    /**
     * The macro is not compiled in tests, so `t` receives the uncompiled tagged-template form:
     * the strings array, then the values it is missing. A message with no placeholders arrives
     * as a single string.
     */
    t: (message: unknown, ...values: unknown[]) => {
      if (Array.isArray(message)) {
        return message.reduce((text, part, index) =>
          index === 0
            ? String(part)
            : String(text) + String(values[index - 1]) + String(part),
        );
      }

      return String(message).replace(/\{(\d+)\}/g, (_, index) =>
        String(values[Number(index)] ?? ""),
      );
    },
  }),
}));

/**
 * The probe reads `props.children` through a getter, the way the real `Text` does: an eagerly
 * read child would be a plain string by the time it reached the DOM, and the countdown would
 * never move.
 */
vi.mock("@revolt/ui", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    Button: (props: { children?: unknown; onPress?: () => void }) =>
      h(
        "button",
        { "data-probe": "retry", onClick: props.onPress },
        props.children,
      ),
    CircularProgress: () => h("span", { "data-probe": "spinner" }),
    Text: (props: { children?: unknown }) =>
      h("span", { "data-probe": "text" }, () => props.children),
  };
});

/**
 * Disposer of every render, so a status left holding a pending retry does not leak the interval
 * that keeps it company.
 */
const disposers: Array<() => void> = [];

/**
 * Render the status into a container and return what it drew, as the text of each element it
 * labelled a piece of content.
 */
function renderStatus() {
  const container = document.createElement("div");
  document.body.append(container);
  disposers.push(render(() => ConnectionStatus(), container));

  const labelled = () => [
    ...container.querySelectorAll<HTMLElement>('[data-probe="text"]'),
  ];

  return {
    container,
    texts: () => labelled().map((element) => element.textContent),
    title: () => labelled()[0]?.textContent,
    retry: () => container.querySelector<HTMLElement>('[data-probe="retry"]'),
  };
}

afterEach(() => {
  state.attempts = 0;
  state.canRetry = false;
  state.lastError = undefined;
  state.nextRetry = 0;
  state.phase = "Connecting";
  state.retries = 0;
  while (disposers.length > 0) disposers.pop()!();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("the state it names", () => {
  test("a connection being opened says it is connecting", () => {
    const { title } = renderStatus();

    expect(title()).toBe("Connecting");
  });

  test("a retry in progress says it is reconnecting", () => {
    state.phase = "Reconnecting";
    const { title } = renderStatus();

    expect(title()).toBe("Reconnecting");
  });

  test("a dropped connection says it could not connect", () => {
    state.phase = "Disconnected";
    const { title } = renderStatus();

    expect(title()).toBe("Couldn't connect to the server.");
  });

  test("the browser going offline says so", () => {
    state.phase = "Offline";
    const { title } = renderStatus();

    expect(title()).toBe("You are offline.");
  });
});

describe("the detail it draws", () => {
  test("a dropped connection names the endpoint and the recorded error", () => {
    state.phase = "Disconnected";
    state.lastError = "socket error";

    const { texts } = renderStatus();

    expect(texts()).toEqual([
      "Couldn't connect to the server.",
      "https://api.example.com",
      "socket error",
    ]);
  });

  test("a token in the error never reaches the screen", () => {
    state.phase = "Disconnected";
    state.lastError = {
      type: "socket",
      data: {
        message: "GET https://api.example.com/socket?access_token=abc123",
      },
    };

    const { container } = renderStatus();

    expect(container.textContent).toContain("access_token=[redacted]");
    expect(container.textContent).not.toContain("abc123");
  });

  test("a connection that recorded nothing draws no error line", () => {
    state.phase = "Connecting";

    const { texts } = renderStatus();

    expect(texts()).toEqual(["Connecting", "https://api.example.com"]);
  });
});

describe("the retry countdown", () => {
  test("it counts the seconds left until the next attempt", () => {
    vi.useFakeTimers();

    state.phase = "Disconnected";
    state.attempts = 1;
    state.nextRetry = Date.now() + 2000;

    const { texts } = renderStatus();
    expect(texts()).toContain("Retrying in 2s (attempt 1).");

    vi.advanceTimersByTime(1000);
    expect(texts()).toContain("Retrying in 1s (attempt 1).");

    vi.advanceTimersByTime(1000);
    expect(texts()).not.toContain("Retrying in 1s (attempt 1).");
  });

  test("it reads the clock only while a retry is pending", () => {
    vi.useFakeTimers();

    state.nextRetry = 0;
    renderStatus();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the manual retry", () => {
  test("it appears when the client is waiting to retry", () => {
    state.phase = "Disconnected";
    state.canRetry = true;

    const { retry } = renderStatus();

    expect(retry()?.textContent).toBe("Retry now");
  });

  test("it is absent while a connection is being opened", () => {
    state.phase = "Connecting";
    const { retry } = renderStatus();

    expect(retry()).toBe(null);
  });

  test("pressing it reconnects without waiting the backoff out", () => {
    state.phase = "Disconnected";
    state.canRetry = true;
    state.nextRetry = Date.now() + 800;

    const { retry } = renderStatus();
    retry()!.click();

    expect(state.retries).toBe(1);
    expect(state.phase).toBe("Reconnecting");
    expect(state.nextRetry).toBe(0);
  });
});
