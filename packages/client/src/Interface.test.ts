/**
 * @vitest-environment jsdom
 *
 * Regression tests for what the content area shows when the connection drops after the app has
 * already loaded. `loadedOnce` alone used to keep the app content on screen for the rest of the
 * session, so a mid-session disconnect left the interface looking healthy with nothing but the
 * titlebar to hint otherwise. The gate is now `loadedOnce() && !isDisconnected()`, which hands
 * the screen to the connection status for as long as the client is connecting, disconnected,
 * reconnecting or offline, and gives the app content back on its own when the connection does.
 *
 * The interface is the real one; everything it composes is a probe, and the lifecycle accessors
 * are signals, so a test can move the client between states and watch the interface react the way
 * it does in the browser.
 */
import { createSignal, JSX } from "solid-js";
import { default as h } from "solid-js/h";
import { render } from "solid-js/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import Interface from "./Interface";

/**
 * The probes read `props` outside a tracked scope on purpose: they exist to be found in the
 * rendered output, not to react to their props.
 */
/* eslint-disable solid/reactivity */

/**
 * The connection states the interface branches on, spelled the way the lifecycle does.
 */
type Phase =
  | "Connecting"
  | "Connected"
  | "Disconnected"
  | "Reconnecting"
  | "Offline";

/**
 * The lifecycle the interface reads. A test drives it between phases, and between loaded and not
 * loaded, to see which branch the interface draws.
 */
const [phase, setPhase] = createSignal<Phase>("Connected");
const [loadedOnce, setLoadedOnce] = createSignal(true);
const [loggedIn, setLoggedIn] = createSignal(true);

/**
 * Where the interface asked the application state to go while it was not logged in.
 */
const paths: string[] = [];

/**
 * The layout store the interface reads and writes, backed by a signal so a write re-runs a
 * tracking effect the way the real store's proxy does. The tests drive `MEMBER_SIDEBAR` between
 * collapsed and open to watch the auto-collapse effect react the way it does in the browser.
 */
function createSidebarState() {
  const [sections, setSections] = createSignal<Record<string, boolean>>({
    PRIMARY_SIDEBAR: true,
    MEMBER_SIDEBAR: true,
  });
  return {
    getSectionState: (key: string) => sections()[key],
    setSectionState: (key: string, value: boolean) =>
      setSections((current) => ({ ...current, [key]: value })),
    setLastActivePath: (path: string) => paths.push(path),
    pushRecentChannel: () => undefined,
  };
}

vi.mock("@revolt/client", () => ({
  useClient: () => ({}),
  useClientLifecycle: () => ({
    isLoggedIn: loggedIn,
    isSwapping: () => false,
    lifecycle: { state: phase, loadedOnce },
  }),
}));

vi.mock("@revolt/client/ConnectionStatus", () => ({
  ConnectionStatus: () => h("div", { "data-probe": "status" }),
}));

vi.mock("@revolt/client/Controller", () => ({
  State: {
    Connecting: "Connecting",
    Connected: "Connected",
    Disconnected: "Disconnected",
    Reconnecting: "Reconnecting",
    Offline: "Offline",
  },
}));

vi.mock("@revolt/client/NotificationsWorker", () => ({
  NotificationsWorker: () => h("span", { "data-probe": "notifications" }),
}));

vi.mock("@revolt/common", () => ({
  useDevice: () => ({ layout: () => "desktop" }),
}));

vi.mock("@revolt/modal", () => ({
  useModals: () => ({
    openModal: () => undefined,
    modals: [],
    remove: () => undefined,
  }),
}));

vi.mock("@revolt/routing", () => ({
  Navigate: () => h("span", { "data-probe": "navigate", href: "/login" }),
  paramsFromPathname: () => ({}),
  useBeforeLeave: () => undefined,
  useLocation: () => ({ pathname: "/channels/1" }),
}));

/**
 * The application state the interface writes to while it sorts out the session.
 */
const sidebarState = createSidebarState();
const application = {
  auth: {
    setNextPath: (path: string) => paths.push(path),
  },
  layout: sidebarState,
  setAppDrawer: () => undefined,
};

vi.mock("@revolt/state", () => ({ useState: () => application }));

vi.mock("@revolt/state/stores/Layout", () => ({
  LAYOUT_SECTIONS: {
    PRIMARY_SIDEBAR: "PRIMARY_SIDEBAR",
    MEMBER_SIDEBAR: "MEMBER_SIDEBAR",
  },
}));

vi.mock("@revolt/ui", () => ({
  useSnackbar: () => ({ show: () => undefined }),
}));

vi.mock("@lingui/solid/macro", () => ({
  useLingui: () => ({ t: (message: unknown) => String(message) }),
}));

vi.mock("@revolt/keybinds", () => ({
  Keybind: () => h("div", { "data-probe": "keybind" }),
  KeybindAction: { QUICK_SWITCH: "quick_switch" },
}));

vi.mock("@revolt/app", () => ({
  ChannelContextMenu: () => h("span", { "data-probe": "channel-menu" }),
  ServerContextMenu: () => h("span", { "data-probe": "server-menu" }),
}));

vi.mock("@revolt/app/interface/channels/text/MessageCache", () => ({
  MessageCache: (props: { children?: unknown }) =>
    h("div", { "data-probe": "messages" }, () => props.children),
}));

vi.mock("@revolt/app/interface/desktop/Titlebar", () => ({
  Titlebar: () => h("header", { "data-probe": "titlebar" }),
}));

vi.mock("@stoat/lib", () => ({ Server: class {} }));

vi.mock("../components/ui/components/navigation/SlideDrawer", () => ({
  SlideDrawer: class {
    enabled = false;
    delete() {}
  },
}));

vi.mock("./interface/Sidebar", () => ({
  Sidebar: () => h("nav", { "data-probe": "sidebar" }),
}));

/**
 * The service worker registration the interface asks about, answered with no update pending.
 */
vi.mock("./serviceWorkerInterface", () => ({ pendingUpdate: () => false }));

/**
 * The viewport width the interface measures on mount and on every resize. jsdom
 * defaults to 1024; the tests set it before rendering so the collapse effect sees
 * the width it needs to decide.
 */
function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
}

/**
 * Every render, so a test can tear the interface down with its effects.
 */
const disposers: Array<() => void> = [];

/**
 * The app content the interface draws around. A probe, so a test can tell whether the content
 * area survived the connection it sits behind.
 */
function appContent(): JSX.Element {
  const content = document.createElement("div");
  content.setAttribute("data-probe", "content");
  content.textContent = "app content";

  return content;
}

/**
 * Render the interface around a piece of app content and return what it drew.
 */
function renderInterface() {
  const container = document.createElement("div");
  document.body.append(container);
  disposers.push(
    render(() => Interface({ children: appContent() }), container),
  );

  return {
    container,
    app: () => container.querySelector<HTMLElement>('[data-probe="content"]'),
    status: () => container.querySelector<HTMLElement>('[data-probe="status"]'),
    navigate: () =>
      container.querySelector<HTMLElement>('[data-probe="navigate"]'),
    resize: () => window.dispatchEvent(new Event("resize")),
  };
}

afterEach(() => {
  setPhase("Connected");
  setLoadedOnce(true);
  setLoggedIn(true);
  paths.length = 0;
  while (disposers.length > 0) disposers.pop()!();
  document.body.replaceChildren();
  // Reset the sidebar state so the next test starts from a clean slate.
  sidebarState.setSectionState("PRIMARY_SIDEBAR", true);
  sidebarState.setSectionState("MEMBER_SIDEBAR", true);
});

describe("what the content area shows", () => {
  test("a loaded client whose connection is up keeps its content", () => {
    const { app, status } = renderInterface();

    expect(app()).not.toBe(null);
    expect(status()).toBe(null);
  });

  test("a disconnect after the first load hands the screen to the status", () => {
    setPhase("Disconnected");

    const { app, status } = renderInterface();

    expect(status()).not.toBe(null);
    expect(app()).toBe(null);
  });

  test("the browser going offline hands the screen to the status", () => {
    setPhase("Offline");

    const { app, status } = renderInterface();

    expect(status()).not.toBe(null);
    expect(app()).toBe(null);
  });

  test("a retry in progress hands the screen to the status", () => {
    setPhase("Reconnecting");

    const { app, status } = renderInterface();

    expect(status()).not.toBe(null);
    expect(app()).toBe(null);
  });

  test("the connection coming back gives the content area back", () => {
    setPhase("Disconnected");

    const { app, status } = renderInterface();
    expect(status()).not.toBe(null);

    setPhase("Connected");

    expect(app()).not.toBe(null);
    expect(status()).toBe(null);
  });

  test("the first load shows the status until the client is ready", () => {
    setLoadedOnce(false);
    setPhase("Connecting");

    const { app, status } = renderInterface();

    expect(status()).not.toBe(null);
    expect(app()).toBe(null);
  });

  test("a client that has not logged in is sent to the login screen", () => {
    setLoggedIn(false);

    const { navigate, status } = renderInterface();

    expect(navigate()).not.toBe(null);
    expect(status()).toBe(null);
    expect(paths).toContain("/channels/1");
  });
});

describe("the narrow-viewport member-list collapse", () => {
  test("a wide viewport leaves the member list open", () => {
    setViewportWidth(1180);
    renderInterface();
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(true);
  });

  test("a narrow viewport collapses the member list and keeps the channel sidebar", () => {
    setViewportWidth(960);
    renderInterface();
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(false);
    expect(sidebarState.getSectionState("PRIMARY_SIDEBAR")).toBe(true);
  });

  test("one pixel under the threshold collapses", () => {
    setViewportWidth(1099);
    renderInterface();
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(false);
  });

  test("a manual re-open at a narrow viewport stays open", () => {
    setViewportWidth(960);
    renderInterface();
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(false);

    // The user clicks the header toggle at a narrow viewport: the write must not
    // re-run the effect and collapse it straight back down.
    sidebarState.setSectionState("MEMBER_SIDEBAR", true);

    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(true);
  });

  test("crossing back to wide re-opens only what the effect collapsed", () => {
    setViewportWidth(960);
    const { resize } = renderInterface();
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(false);

    // Manually re-open the member list at a narrow viewport (the header toggle)
    sidebarState.setSectionState("MEMBER_SIDEBAR", true);

    // Cross back to wide
    setViewportWidth(1180);
    resize();

    // The effect collapsed it before, so it opens it back — but the user
    // manually opened it, so the flag should not force it open again.
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(true);
  });

  test("crossing back to wide leaves a manual collapse alone", () => {
    setViewportWidth(960);
    const { resize } = renderInterface();
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(false);

    // Cross back to wide
    setViewportWidth(1180);
    resize();
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(true);

    // Manually collapse at wide
    sidebarState.setSectionState("MEMBER_SIDEBAR", false);
    setViewportWidth(960);
    resize();
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(false);

    // Cross back to wide — the effect should NOT re-open because the user
    // manually collapsed it, not the effect.
    setViewportWidth(1180);
    resize();
    expect(sidebarState.getSectionState("MEMBER_SIDEBAR")).toBe(false);
  });
});
