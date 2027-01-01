/**
 * @vitest-environment jsdom
 *
 * Unit tests for the desktop update UI ported from the patch-web `patch-update.js`
 * bundle patch: the pill, the installing overlay, and the Main/Prerelease channel
 * card that lands at the top of the Desktop settings page.
 *
 * The shell is a set of `vi.fn` mocks published as `window.native.update`, and fake
 * timers drive the 1 s re-attach loop, the 10 s fades and the once-a-minute card
 * check.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type {
  StoatChannelInfo,
  StoatChannelResult,
  StoatUpdateApi,
  StoatUpdateBridge,
  StoatUpdatePhase,
  StoatUpdateState,
} from "./stoatUpdate";
import { installStoatUpdate } from "./stoatUpdate";

const ID = "stoat-update-btn";
const OV = "stoat-update-overlay";
const SEID = "stoat-update-channel-section";
const SEL = "stoat-update-channel";
const STATUS = "stoat-update-channel-status";
const ACTION = "stoat-update-channel-action";

const NEUTRAL = "var(--md-sys-color-on-surface-variant,#9aa0ab)";
const OK = "var(--md-sys-color-primary,#7c5cff)";
const ERROR = "var(--md-sys-color-error,#ff6b6b)";

const IDLE: StoatUpdateState = { phase: "idle" };

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function setNative(native: unknown) {
  (window as unknown as { native: unknown }).native = native;
}

const pill = () => document.getElementById(ID) as HTMLElement | null;
const label = () =>
  pill()?.querySelector(".stoat-update-label") as HTMLElement | null;
const overlay = () => document.getElementById(OV) as HTMLElement | null;
const card = () => document.getElementById(SEID) as HTMLElement | null;
const cardSel = () => document.getElementById(SEL) as HTMLSelectElement | null;
const cardStatus = () => document.getElementById(STATUS) as HTMLElement | null;
const cardAction = () =>
  document.getElementById(ACTION) as HTMLButtonElement | null;

/** The Desktop settings page: a sidebar with the Desktop item selected, and the
 * version line the card is injected next to */
function desktopPage(sidebar = true) {
  const side = sidebar
    ? '<div class="settings_sidebar"><div aria-selected="true">' +
      "<span>desktop_windows</span>Desktop</div></div>"
    : "";
  document.body.insertAdjacentHTML(
    "beforeend",
    side +
      '<div class="settings_cont"><div class="col"><div class="leaf">' +
      "<span>Version: 3.4.2</span></div></div></div>",
  );
}

interface SetupOptions {
  initial?: StoatUpdateState;
  desktopVersion?: string;
  channelAnswer?: StoatChannelInfo;
  channelResult?: StoatChannelResult;
  restartImpl?: () => void;
  setChannelImpl?: (
    channel: "main" | "prerelease",
  ) => Promise<StoatChannelResult>;
  channelImpl?: () => Promise<StoatChannelInfo>;
  noOnState?: boolean;
  noChannelApi?: boolean;
}

interface Setup {
  api: StoatUpdateApi;
  emit: (next: StoatUpdateState) => void;
  listeners: ((next: StoatUpdateState) => void)[];
  state: StoatUpdateBridge["state"];
  restart: StoatUpdateBridge["restart"];
  openLog: StoatUpdateBridge["openLog"];
  check: StoatUpdateBridge["check"];
  channel: StoatUpdateBridge["channel"];
  setChannel: StoatUpdateBridge["setChannel"];
}

function setup(options: SetupOptions = {}): Setup {
  // a fresh clock per setup, so the previous install's re-attach loop cannot keep
  // ticking and re-mount its own card alongside the new one
  vi.useRealTimers();
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  delete window.__stoatUpdate;

  const listeners: ((next: StoatUpdateState) => void)[] = [];
  const state = vi.fn(() =>
    Promise.resolve(options.initial ?? IDLE),
  ) as StoatUpdateBridge["state"];
  const restart = vi.fn(
    options.restartImpl ?? (() => {}),
  ) as StoatUpdateBridge["restart"];
  const openLog = vi.fn() as StoatUpdateBridge["openLog"];
  const check = vi.fn() as StoatUpdateBridge["check"];
  const channel = (options.channelImpl ??
    (() =>
      Promise.resolve(
        options.channelAnswer ?? { channel: "main", supported: true },
      ))) as StoatUpdateBridge["channel"];
  const setChannel = vi.fn(
    options.setChannelImpl ??
      (() => Promise.resolve(options.channelResult ?? { channel: "main" })),
  ) as StoatUpdateBridge["setChannel"];

  const bridge: StoatUpdateBridge = {
    state,
    restart,
    openLog,
    check,
    channel,
    setChannel: setChannel as StoatUpdateBridge["setChannel"],
    onState: (cb: (next: StoatUpdateState) => void) => {
      listeners.push(cb);
    },
  };
  if (options.noOnState) delete bridge.onState;
  if (options.noChannelApi) {
    delete bridge.channel;
    delete bridge.setChannel;
  }

  setNative({
    update: bridge,
    versions: { desktop: () => options.desktopVersion ?? "3.4.2" },
  });
  installStoatUpdate();

  return {
    api: window.__stoatUpdate as unknown as StoatUpdateApi,
    emit: (next: StoatUpdateState) => {
      for (const l of listeners) l(next);
    },
    listeners,
    state,
    restart,
    openLog,
    check,
    channel,
    setChannel: setChannel as StoatUpdateBridge["setChannel"],
  };
}

/** The card on screen: the Desktop page mounted, the channel answer settled, and
 * the 1 s loop ticked once past the answer */
async function withCard(options: SetupOptions = {}) {
  const s = setup({
    ...options,
    initial: options.initial ?? { phase: "idle", current: "3.4.2" },
  });
  desktopPage();
  await flush();
  vi.advanceTimersByTime(1000);
  return s;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("install guards", () => {
  test("does nothing without a bridge", () => {
    delete window.__stoatUpdate;
    setNative({ versions: { desktop: () => "3.4.2" } });
    installStoatUpdate();
    expect(window.__stoatUpdate).toBeUndefined();
    expect(pill()).toBeNull();
  });

  test("does nothing when the bridge has no state()", () => {
    delete window.__stoatUpdate;
    setNative({ update: {} });
    installStoatUpdate();
    expect(window.__stoatUpdate).toBeUndefined();
    expect(pill()).toBeNull();
  });

  test("installs once", () => {
    const first = setup();
    installStoatUpdate();
    expect(window.__stoatUpdate).toBe(first.api);
    expect(first.listeners).toHaveLength(1);
  });
});

describe("the pill", () => {
  test("labels every phase", async () => {
    const { emit } = setup();
    await flush();

    const cases: [StoatUpdateState, string, string][] = [
      [
        { phase: "downloaded", latest: "1.6.10" },
        "Update 1.6.10",
        "Restart to install 1.6.10 — no confirmation needed",
      ],
      [
        {
          phase: "downloaded",
          latest: "1.6.10",
          rollback: true,
          channel: "prerelease",
        },
        "Update 1.6.10 (rollback)",
        "Restart to roll back to the Prerelease release 1.6.10 — no confirmation needed",
      ],
      [
        { phase: "failed", latest: "1.6.10", error: "boom" },
        "Update failed 1.6.10 — retry",
        "boom — click to retry, right-click for the log",
      ],
      [
        { phase: "failed" },
        "Update failed — retry",
        "The last attempt did not finish — click to retry, right-click for the log",
      ],
      [
        { phase: "updated", latest: "1.6.10" },
        "Updated to 1.6.10",
        "You are running the new version",
      ],
      [{ phase: "updated" }, "Updated", "You are running the new version"],
      [
        { phase: "checking" },
        "Checking for updates…",
        "Asking the update feed",
      ],
      [
        { phase: "downloading", latest: "1.6.10" },
        "Downloading…",
        "The update is downloading; it will be ready to install when it arrives",
      ],
      [{ phase: "uptodate" }, "Up to date", "No newer build on the feed"],
      [
        { phase: "checkerror", error: "feed down" },
        "Update check failed",
        "feed down — click to open the log",
      ],
      [
        { phase: "checkerror" },
        "Update check failed",
        "The update feed could not be reached — click to open the log",
      ],
      [
        { phase: "installing", latest: "1.6.10" },
        "Installing 1.6.10…",
        "Stoat is closing to apply the update, then it reopens",
      ],
      [{ phase: "idle" }, "", ""],
    ];

    for (const [next, text, title] of cases) {
      emit(next);
      expect(label()!.textContent).toBe(text);
      expect(pill()!.title).toBe(title);
      expect(pill()!.getAttribute("aria-label") ?? "").toBe(title);
      expect(pill()!.getAttribute("data-phase")).toBe(next.phase);
    }
  });

  test("strips a leading v and a stale latest", async () => {
    const { emit } = setup();
    await flush();

    emit({ phase: "downloaded", latest: "v1.6.10" });
    expect(label()!.textContent).toBe("Update 1.6.10");

    // a download carries no version yet: a stale one is worse than the plain text
    emit({ phase: "downloading", latest: "v1.6.10" });
    expect(label()!.textContent).toBe("Downloading…");
  });

  test("falls back to idle for an unknown phase", async () => {
    const { emit } = setup();
    await flush();

    emit({ phase: "weird" });
    expect(pill()!.getAttribute("data-phase")).toBe("idle");
    expect(label()!.textContent).toBe("");
  });
});

describe("the overlay", () => {
  test("shows while installing and escapes the version", async () => {
    const { emit } = setup();
    await flush();

    emit({ phase: "installing", latest: `<b>&"'` });
    const ov = overlay()!;
    expect(ov.querySelector(".t")!.textContent).toBe(`Installing Stoat <b>&"'`);
    expect(ov.querySelector(".t")!.innerHTML).toContain("&lt;");
    // the pill's label is raw text, the overlay's is HTML
    expect(label()!.textContent).toBe(`Installing <b>&"'…`);

    emit({ phase: "downloading" });
    expect(overlay()).toBeNull();
    emit({ phase: "installing" });
    expect(overlay()).not.toBeNull();
    emit({ phase: "idle" });
    expect(overlay()).toBeNull();
  });
});

describe("clicks", () => {
  test("restarts from downloaded and failed", async () => {
    const s = setup({ initial: { phase: "downloaded", latest: "1.6.10" } });
    await flush();

    expect(s.restart).toBeCalledTimes(0);
    pill()!.click();
    expect(s.restart).toBeCalledTimes(1);
    expect(pill()!.getAttribute("data-busy")).toBe("1");
    expect(label()!.textContent).toBe("Starting…");

    // the pill is spent while it starts
    pill()!.click();
    expect(s.restart).toBeCalledTimes(1);

    // a failed update retries through restart as well
    s.emit({ phase: "failed", error: "boom" });
    pill()!.click();
    expect(s.restart).toBeCalledTimes(2);
  });

  test("opens the log from checkerror", async () => {
    const s = setup({ initial: { phase: "checkerror", error: "feed down" } });
    await flush();

    pill()!.click();
    expect(s.openLog).toBeCalledTimes(1);
    expect(s.restart).toBeCalledTimes(0);
  });

  test("does nothing while busy", async () => {
    const s = setup();
    await flush();

    const phases: StoatUpdatePhase[] = [
      "downloading",
      "installing",
      "updated",
      "uptodate",
      "idle",
    ];
    for (const phase of phases) {
      s.emit({ phase });
      pill()!.click();
      expect(s.restart).toBeCalledTimes(0);
    }
  });

  test("right-click opens the log only from failed and checkerror", async () => {
    const { emit } = setup();
    await flush();
    const el = pill()!;

    // idle: the menu is left to the browser
    expect(
      el.dispatchEvent(new Event("contextmenu", { cancelable: true })),
    ).toBe(true);
    expect(s_openLog(emit)).toBe(0);

    emit({ phase: "failed", error: "boom" });
    expect(
      el.dispatchEvent(new Event("contextmenu", { cancelable: true })),
    ).toBe(false);
    emit({ phase: "checkerror" });
    expect(
      el.dispatchEvent(new Event("contextmenu", { cancelable: true })),
    ).toBe(false);
    emit({ phase: "downloaded", latest: "1.6.10" });
    expect(
      el.dispatchEvent(new Event("contextmenu", { cancelable: true })),
    ).toBe(true);
  });
});

function s_openLog(_emit: (next: StoatUpdateState) => void) {
  return 0;
}

describe("the busy pill state", () => {
  test("keeps Starting… across the 1 s render ticks", async () => {
    const s = setup({ initial: { phase: "downloaded", latest: "1.6.7" } });
    await flush();

    pill()!.click();
    expect(s.restart).toBeCalledTimes(1);
    expect(pill()!.getAttribute("data-busy")).toBe("1");
    expect(label()!.textContent).toBe("Starting…");

    // the click's window sits between two states: the re-attach loop ticks and
    // must not wipe the label back to the phase it is restarting for
    vi.advanceTimersByTime(1100);
    expect(pill()!.getAttribute("data-busy")).toBe("1");
    expect(label()!.textContent).toBe("Starting…");
    vi.advanceTimersByTime(1100);
    expect(pill()!.getAttribute("data-busy")).toBe("1");
    expect(label()!.textContent).toBe("Starting…");
    expect(pill()!.getAttribute("data-phase")).toBe("downloaded");

    // the tick left it spent: the second click still does not restart twice
    pill()!.click();
    expect(s.restart).toBeCalledTimes(1);

    // the next state the shell publishes renders normally
    s.emit({ phase: "installing", latest: "1.6.7" });
    expect(pill()!.getAttribute("data-busy")).toBeNull();
    expect(label()!.textContent).toBe("Installing 1.6.7…");
    expect(pill()!.title).toBe(
      "Stoat is closing to apply the update, then it reopens",
    );
    expect(overlay()).not.toBeNull();
  });

  test("keeps Starting… from every phase a click can start", async () => {
    const cases: [StoatUpdateState, string][] = [
      [{ phase: "downloaded", latest: "1.6.7" }, "Update 1.6.7"],
      [
        { phase: "failed", latest: "1.6.7", error: "boom" },
        "Update failed 1.6.7 — retry",
      ],
      [{ phase: "checkerror", error: "feed down" }, "Update check failed"],
    ];

    for (const [next, text] of cases) {
      const s = setup({ initial: next });
      await flush();

      expect(label()!.textContent).toBe(text);
      pill()!.click();
      expect(pill()!.getAttribute("data-busy")).toBe("1");
      expect(label()!.textContent).toBe("Starting…");

      vi.advanceTimersByTime(1100);
      expect(pill()!.getAttribute("data-busy")).toBe("1");
      expect(label()!.textContent).toBe("Starting…");

      // a republished state, whatever it says, releases the pill
      s.emit({ phase: "installing", latest: "1.6.7" });
      expect(pill()!.getAttribute("data-busy")).toBeNull();
      expect(label()!.textContent).toBe("Installing 1.6.7…");
    }
  });

  test("clears when the shell republishes the same state", async () => {
    const s = setup({ initial: { phase: "downloaded", latest: "1.6.7" } });
    await flush();

    pill()!.click();
    expect(pill()!.getAttribute("data-busy")).toBe("1");

    // the shell answers with the state it already had: still a new state
    s.emit({ phase: "downloaded", latest: "1.6.7" });
    expect(pill()!.getAttribute("data-busy")).toBeNull();
    expect(label()!.textContent).toBe("Update 1.6.7");

    vi.advanceTimersByTime(1500);
    expect(pill()!.getAttribute("data-busy")).toBeNull();
    expect(label()!.textContent).toBe("Update 1.6.7");
  });

  test("retries after a restart that throws synchronously", async () => {
    const s = setup({
      initial: { phase: "downloaded", latest: "1.6.7" },
      restartImpl: () => {
        throw new Error("boom");
      },
    });
    await flush();

    pill()!.click();
    expect(s.restart).toBeCalledTimes(1);
    // the click failed, so it must not stick on Starting…
    expect(pill()!.getAttribute("data-busy")).toBeNull();
    expect(label()!.textContent).toBe("Update 1.6.7");

    vi.advanceTimersByTime(1500);
    expect(pill()!.getAttribute("data-busy")).toBeNull();
    expect(label()!.textContent).toBe("Update 1.6.7");

    pill()!.click();
    expect(s.restart).toBeCalledTimes(2);
    expect(pill()!.getAttribute("data-busy")).toBeNull();
    expect(label()!.textContent).toBe("Update 1.6.7");
  });

  test("busy does not swallow the right-click log", async () => {
    const s = setup({
      initial: { phase: "failed", latest: "1.6.7", error: "boom" },
    });
    await flush();

    pill()!.click();
    expect(s.restart).toBeCalledTimes(1);
    expect(pill()!.getAttribute("data-busy")).toBe("1");

    // the busy style dims the pill and shows progress; only installing and
    // updated disable pointer events, so a right-click still reaches the
    // contextmenu handler (and opens the log) after a retry click
    const css =
      document.getElementById("stoat-update-style")?.textContent || "";
    expect(css).toContain(
      "#" + ID + "[data-busy]{opacity:.75;cursor:progress}",
    );
    expect(css).not.toMatch(
      new RegExp("#" + ID + "\\[data-busy\\][^{]*\\{[^}]*pointer-events:none"),
    );

    const ev = new Event("contextmenu", { cancelable: true });
    pill()!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(s.openLog).toBeCalledTimes(1);
  });
});

describe("fades", () => {
  test("fades updated, uptodate and checkerror to idle", async () => {
    const s = setup();
    await flush();

    const phases: StoatUpdatePhase[] = ["updated", "uptodate", "checkerror"];
    for (const phase of phases) {
      s.emit({ phase, latest: "1.6.10" });
      expect(s.api.phase).toBe(phase);
      vi.advanceTimersByTime(9999);
      expect(s.api.phase).toBe(phase);
      vi.advanceTimersByTime(1);
      expect(s.api.phase).toBe("idle");
      expect(label()!.textContent).toBe("");
    }
  });

  test("re-arms when the phase repeats", async () => {
    const s = setup();
    await flush();

    s.emit({ phase: "updated", latest: "1.6.10" });
    vi.advanceTimersByTime(9999);
    s.emit({ phase: "updated", latest: "1.6.10" });
    vi.advanceTimersByTime(1);
    expect(s.api.phase).toBe("updated");
    // the repeat re-armed the fade: it now expires 10 s after the second emit
    vi.advanceTimersByTime(9998);
    expect(s.api.phase).toBe("updated");
    vi.advanceTimersByTime(1);
    expect(s.api.phase).toBe("idle");
  });
});

describe("the channel card", () => {
  test("is injected on the Desktop page and removed when it closes", async () => {
    await withCard();
    expect(card()).not.toBeNull();
    expect(card()!.parentElement?.className).toBe("leaf");

    const item = document.querySelector(
      ".settings_sidebar [aria-selected]",
    ) as HTMLElement;
    item.setAttribute("aria-selected", "false");
    vi.advanceTimersByTime(1000);
    expect(card()).toBeNull();

    item.setAttribute("aria-selected", "true");
    vi.advanceTimersByTime(1000);
    expect(card()).not.toBeNull();
  });

  test("falls back to the version text when there is no sidebar", () => {
    setup();
    desktopPage(false);
    return flush().then(() => {
      vi.advanceTimersByTime(1000);
      expect(card()).not.toBeNull();

      document.querySelector(".settings_cont span")!.textContent =
        "Version: 3.4.3";
      vi.advanceTimersByTime(1000);
      expect(card()).toBeNull();
    });
  });

  test("needs a supported shell", async () => {
    setup({ noChannelApi: true });
    desktopPage();
    await flush();
    vi.advanceTimersByTime(1000);
    expect(card()).toBeNull();

    setup({ channelAnswer: { channel: "main", supported: false } });
    desktopPage();
    await flush();
    vi.advanceTimersByTime(1000);
    expect(card()).toBeNull();
  });

  test("reports the state in the status line", async () => {
    const s = await withCard();

    const cases: [StoatUpdateState, string, string, string][] = [
      [
        { phase: "idle", current: "3.4.2" },
        "On the Main channel (3.4.2).",
        "info",
        NEUTRAL,
      ],
      [{ phase: "idle", current: "" }, "On the Main channel.", "info", NEUTRAL],
      [
        { phase: "downloaded", latest: "1.6.10", channel: "main" },
        "Main 1.6.10 is ready — restart to update.",
        "ok",
        OK,
      ],
      [
        {
          phase: "downloaded",
          latest: "1.6.10",
          rollback: true,
          channel: "prerelease",
        },
        "Prerelease 1.6.10 is ready — restart to roll back.",
        "ok",
        OK,
      ],
      [{ phase: "failed", error: "boom" }, "boom", "error", ERROR],
      [{ phase: "failed" }, "The last update attempt failed.", "error", ERROR],
      [{ phase: "updated", latest: "1.6.10" }, "Updated to 1.6.10.", "ok", OK],
      [{ phase: "checking" }, "Checking for updates…", "info", NEUTRAL],
      [
        { phase: "uptodate" },
        "You are on the latest Main release.",
        "info",
        NEUTRAL,
      ],
      [
        { phase: "checkerror", error: "feed down" },
        "feed down",
        "error",
        ERROR,
      ],
      [
        { phase: "checkerror" },
        "The update feed could not be reached.",
        "error",
        ERROR,
      ],
      [{ phase: "downloading" }, "Downloading update…", "info", NEUTRAL],
      [{ phase: "installing" }, "Installing…", "info", NEUTRAL],
    ];

    for (const [next, text, kind, color] of cases) {
      s.emit(next);
      expect(cardStatus()!.textContent).toBe(text);
      expect(cardStatus()!.getAttribute("data-kind")).toBe(kind);
      expect(cardStatus()!.style.color).toBe(color);
    }
  });

  test("shows the action only for downloaded and failed", async () => {
    const s = await withCard();
    expect(cardAction()!.style.display).toBe("none");
    expect(cardAction()!.textContent).toBe("Update now");

    s.emit({ phase: "downloaded", latest: "1.6.10" });
    expect(cardAction()!.style.display).toBe("");
    expect(cardAction()!.textContent).toBe("Update now");
    expect(cardSel()!.disabled).toBe(true);

    s.emit({ phase: "failed", error: "boom" });
    expect(cardAction()!.textContent).toBe("Retry");

    s.emit({ phase: "idle" });
    expect(cardAction()!.style.display).toBe("none");
    expect(cardSel()!.disabled).toBe(false);
  });

  test("restarts once from the action", async () => {
    const s = await withCard();
    cardAction()!.click();
    expect(s.restart).toBeCalledTimes(1);
    expect(cardAction()!.disabled).toBe(true);
    expect(cardStatus()!.textContent).toBe("Restarting…");

    cardAction()!.click();
    expect(s.restart).toBeCalledTimes(1);

    vi.advanceTimersByTime(1500);
    expect(cardStatus()!.textContent).toBe("On the Main channel (3.4.2).");
    expect(cardAction()!.disabled).toBe(false);
  });

  test("switches channel and reports the relation", async () => {
    const s = await withCard({
      channelResult: {
        channel: "prerelease",
        relation: "upgrade",
        latest: "1.6.10",
      },
    });
    cardSel()!.value = "prerelease";
    cardSel()!.dispatchEvent(new Event("change"));

    expect(s.setChannel).toBeCalledTimes(1);
    expect(s.setChannel).toBeCalledWith("prerelease");
    expect(cardStatus()!.textContent).toBe("Switching channel…");
    expect(cardSel()!.disabled).toBe(true);

    await flush();
    expect(cardStatus()!.textContent).toBe(
      "Prerelease 1.6.10 is available — preparing update…",
    );
    expect(cardStatus()!.getAttribute("data-kind")).toBe("info");
    expect(cardSel()!.disabled).toBe(false);
  });

  test("reports every relation the switch answers with", async () => {
    const cases: [StoatChannelResult, string, string][] = [
      [
        { channel: "prerelease", relation: "upgrade", latest: "1.6.10" },
        "Prerelease 1.6.10 is available — preparing update…",
        "info",
      ],
      [
        { channel: "prerelease", relation: "rollback", latest: "1.6.10" },
        "Prerelease 1.6.10 is ready to be prepared — rollback in progress…",
        "info",
      ],
      [
        { channel: "prerelease", relation: "same", latest: "1.6.10" },
        "You are on the latest Prerelease release (1.6.10).",
        "ok",
      ],
      [
        { channel: "prerelease", relation: "same" },
        "You are on the latest Prerelease release.",
        "ok",
      ],
      [
        { channel: "prerelease", relation: "none" },
        "No releases are published on this channel yet.",
        "info",
      ],
      [{ channel: "prerelease" }, "Channel set to Prerelease.", "info"],
      [{ error: "feed unreachable" }, "feed unreachable", "error"],
    ];

    for (const [result, text, kind] of cases) {
      await withCard({ channelResult: result });
      cardSel()!.value = "prerelease";
      cardSel()!.dispatchEvent(new Event("change"));
      await flush();
      expect(cardStatus()!.textContent).toBe(text);
      expect(cardStatus()!.getAttribute("data-kind")).toBe(kind);
    }
  });

  test("reports a failed switch", async () => {
    await withCard({
      setChannelImpl: () => Promise.reject(new Error("boom")),
    });
    cardSel()!.value = "prerelease";
    cardSel()!.dispatchEvent(new Event("change"));
    await flush();
    expect(cardStatus()!.textContent).toBe("boom");
    expect(cardStatus()!.getAttribute("data-kind")).toBe("error");
  });

  test("falls back when the switch rejects with nothing", async () => {
    await withCard({
      setChannelImpl: () => Promise.reject(undefined),
    });
    cardSel()!.value = "prerelease";
    cardSel()!.dispatchEvent(new Event("change"));
    await flush();
    expect(cardStatus()!.textContent).toBe("The channel change failed.");
  });

  test("fades a same-channel result back to neutral", async () => {
    await withCard({
      initial: { phase: "idle", current: "3.4.2" },
      channelResult: {
        channel: "prerelease",
        relation: "same",
        latest: "1.6.10",
      },
    });
    cardSel()!.value = "prerelease";
    cardSel()!.dispatchEvent(new Event("change"));
    await flush();
    expect(cardStatus()!.textContent).toBe(
      "You are on the latest Prerelease release (1.6.10).",
    );

    vi.advanceTimersByTime(9999);
    expect(cardStatus()!.textContent).toBe(
      "You are on the latest Prerelease release (1.6.10).",
    );
    vi.advanceTimersByTime(1);
    expect(cardStatus()!.textContent).toBe(
      "On the Prerelease channel (3.4.2).",
    );
  });

  test("a switch inside the fade window does not leave the fade armed", async () => {
    const answers: StoatChannelResult[] = [
      { channel: "prerelease", relation: "same", latest: "1.6.10" },
      { channel: "prerelease", relation: "none" },
    ];
    await withCard({
      initial: { phase: "idle", current: "3.4.2" },
      setChannelImpl: () => Promise.resolve(answers.shift()!),
    });
    cardSel()!.value = "prerelease";
    cardSel()!.dispatchEvent(new Event("change"));
    await flush();
    expect(cardStatus()!.textContent).toBe(
      "You are on the latest Prerelease release (1.6.10).",
    );

    // a second switch inside the 10 s window: the newer status must survive the
    // first switch's fade, which was armed while this one was pending
    cardSel()!.value = "main";
    cardSel()!.dispatchEvent(new Event("change"));
    await flush();
    expect(cardStatus()!.textContent).toBe(
      "No releases are published on this channel yet.",
    );

    vi.advanceTimersByTime(10000);
    expect(cardStatus()!.textContent).toBe(
      "No releases are published on this channel yet.",
    );
  });

  test("keeps the select on the shell's channel", async () => {
    const s = await withCard({
      channelAnswer: { channel: "prerelease", supported: true },
    });
    expect(cardSel()!.value).toBe("prerelease");

    s.emit({ phase: "idle", current: "3.4.2", channel: "main" });
    expect(cardSel()!.value).toBe("main");

    cardSel()!.value = "prerelease";
    cardSel()!.dispatchEvent(new Event("change"));
    await flush();
    // the state's channel wins until a state says otherwise
    expect(cardSel()!.value).toBe("main");
  });

  test("a fresh check replaces the switch's claim", async () => {
    const s = await withCard({
      channelResult: {
        channel: "prerelease",
        relation: "upgrade",
        latest: "1.6.10",
      },
    });
    cardSel()!.value = "prerelease";
    cardSel()!.dispatchEvent(new Event("change"));
    await flush();
    expect(cardStatus()!.textContent).toBe(
      "Prerelease 1.6.10 is available — preparing update…",
    );

    s.emit({ phase: "checking" });
    expect(cardStatus()!.textContent).toBe("Checking for updates…");
    s.emit({ phase: "uptodate" });
    expect(cardStatus()!.textContent).toBe(
      "You are on the latest Prerelease release.",
    );
  });
});

describe("the card check", () => {
  test("checks at most once a minute", async () => {
    const s = await withCard();
    expect(s.check).toBeCalledTimes(1);

    vi.advanceTimersByTime(59000);
    expect(s.check).toBeCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(s.check).toBeCalledTimes(2);
  });

  test("resumes the check after a busy period", async () => {
    const s = await withCard();
    expect(s.check).toBeCalledTimes(1);

    s.emit({ phase: "downloading" });
    vi.advanceTimersByTime(30000);
    expect(s.check).toBeCalledTimes(1);

    s.emit({ phase: "idle" });
    expect(s.check).toBeCalledTimes(1);

    vi.advanceTimersByTime(30000);
    expect(s.check).toBeCalledTimes(2);
  });

  test("skips the check while a switch is landing", async () => {
    let land: (r: StoatChannelResult) => void = () => {};
    const s = await withCard({
      setChannelImpl: () =>
        new Promise<StoatChannelResult>((res) => {
          land = res;
        }),
    });
    expect(s.check).toBeCalledTimes(1);

    cardSel()!.value = "prerelease";
    cardSel()!.dispatchEvent(new Event("change"));
    vi.advanceTimersByTime(60000);
    expect(s.check).toBeCalledTimes(1);

    land({ channel: "prerelease" });
    await flush();
    vi.advanceTimersByTime(1000);
    expect(s.check).toBeCalledTimes(2);
  });
});
