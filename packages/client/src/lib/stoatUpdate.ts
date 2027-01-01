/**
 * In-app update UI for the desktop shell, ported from the patch-web
 * `patch-update.js` bundle patch.
 *
 * Our fork (stoat-desktop) never opens a dialog. The shell publishes
 * {phase, current, latest, error} through the preload bridge
 * (`window.native.update`) and this module is the whole UI:
 *
 *   downloaded -> "Update 1.6.10"        click: install + restart (no confirm)
 *   installing -> centred "Installing…"   the app then closes and reopens
 *   failed     -> red "Update failed"     click: retry, right-click: open log
 *   updated    -> "Updated to 1.6.10"     green, fades on its own
 *   checking   -> grey "Checking…"        manual check running
 *   downloading-> grey "Downloading…"     package arriving, not clickable
 *   uptodate   -> grey "Up to date"       manual check found nothing, fades
 *   checkerror -> red "Update check failed"  feed unreachable, fades, log in tooltip
 *   idle       -> nothing on screen
 *
 * A click spends the pill: the label becomes "Starting…" and stays there until
 * the shell publishes the next state, so the 1 s re-attach loop cannot render the
 * phase it is restarting for back over it.
 *
 * In a plain browser `window.native.update` does not exist, so installing is a
 * no-op and the web client keeps behaving exactly as before. `index.tsx` imports
 * this module for the side effect, so the entry build carries the UI and the
 * deploy-time `patch-update.js` sees `window.__stoatUpdate` in the bundle and
 * stands aside instead of injecting its own copy. The Desktop settings page still
 * sees the same guarded module — that page owns the bridge, and the channel card
 * lives there too.
 *
 * The bridge also publishes `channel` and `rollback`. A downloaded rollback
 * pill reads "Update 1.7.4 (rollback)", and when the Desktop settings page is
 * open, a channel card is injected at the top of that page offering the
 * Main/Prerelease switch, the shell's answer, and an "Update now" action. While
 * the card is on screen it also asks the shell for a check — once when the
 * Desktop page opens, then at most once a minute — so a release published while
 * the app is open is noticed without a restart. The idle status says which
 * channel you are on; "latest" only ever comes from a fresh check, never from a
 * stale switch.
 */

/** Phase the shell reports, or `"idle"` while nothing is happening */
export type StoatUpdatePhase =
  | "downloaded"
  | "installing"
  | "failed"
  | "updated"
  | "checking"
  | "downloading"
  | "uptodate"
  | "checkerror"
  | "idle";

/** One update state as published by the shell */
export interface StoatUpdateState {
  phase: string;
  current?: string;
  latest?: string;
  error?: string;
  channel?: string;
  rollback?: boolean;
}

/** The shell's answer to `channel()` */
export interface StoatChannelInfo {
  channel: string;
  supported: boolean;
}

/** The shell's answer to `setChannel()` */
export interface StoatChannelResult {
  channel?: string;
  latest?: string;
  relation?: string;
  error?: string;
}

/** The preload-bridge surface `window.native.update` exposes */
export interface StoatUpdateBridge {
  state(): Promise<StoatUpdateState>;
  onState?(cb: (next: StoatUpdateState) => void): void;
  restart(): void;
  openLog?(): void;
  check?(): void;
  channel?(): Promise<StoatChannelInfo>;
  setChannel?(channel: "main" | "prerelease"): Promise<StoatChannelResult>;
}

/** The handle the module publishes as `window.__stoatUpdate` */
export interface StoatUpdateApi {
  refresh(): void;
  readonly phase: StoatUpdatePhase;
  readonly channel: string;
  readonly rollback: boolean;
  element(): HTMLElement | null;
  overlay(): HTMLElement | null;
  section(): HTMLElement | null;
}

declare global {
  interface Window {
    __stoatUpdate?: StoatUpdateApi;
  }
}

export function installStoatUpdate(): void {
  if (window.__stoatUpdate) return;

  const api = window.native?.update as StoatUpdateBridge;
  // browser, or a shell older than the bridge: nothing to do
  if (!api || typeof api.state !== "function") return;

  const ID = "stoat-update-btn";
  const OV = "stoat-update-overlay";
  const FADE_MS = 10000;
  let phase: StoatUpdatePhase = "idle";
  let latest = "";
  let error = "";
  let channel = "";
  let rollback = false;
  let current = "";
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  // the click's window: onClick spends the pill, and it stays spent until the
  // shell publishes a new state, so the 1 s re-attach loop cannot wipe the
  // "Starting…" label back to the phase the click is restarting for
  let pillBusy = false;

  const name = () => (latest ? " " + latest : "");
  const channelWord = (c: string) =>
    c === "prerelease" ? "Prerelease" : "Main";

  function ensureStyle() {
    if (document.getElementById("stoat-update-style")) return;
    const st = document.createElement("style");
    st.id = "stoat-update-style";
    st.textContent =
      "#" +
      ID +
      "{position:fixed;right:16px;bottom:16px;z-index:2147483000;display:none;align-items:center;gap:8px;" +
      "padding:9px 14px;border-radius:9px;border:1px solid rgba(255,255,255,.14);" +
      "background:#2b2d31;color:#fff;font:600 13px/1.2 var(--font-family,system-ui,sans-serif);" +
      "box-shadow:0 6px 20px rgba(0,0,0,.45);cursor:pointer;user-select:none;white-space:nowrap}" +
      "#" +
      ID +
      "[data-phase]:not([data-phase=idle]){display:inline-flex}" +
      "#" +
      ID +
      ":hover{background:#36393f;border-color:rgba(255,255,255,.24)}" +
      "#" +
      ID +
      "[data-busy]{opacity:.75;cursor:progress}" +
      "#" +
      ID +
      "[data-phase=installing],#" +
      ID +
      "[data-phase=updated]{opacity:.75;pointer-events:none}" +
      "#" +
      ID +
      " .stoat-update-dot{width:8px;height:8px;border-radius:50%;background:#3ba55d;flex:0 0 auto}" +
      "#" +
      ID +
      "[data-phase=failed] .stoat-update-dot{background:#ed4245}" +
      "#" +
      ID +
      "[data-phase=installing] .stoat-update-dot{background:#5865f2;animation:stoat-upd-pulse 1s ease-in-out infinite}" +
      "#" +
      ID +
      "[data-phase=checking] .stoat-update-dot,#" +
      ID +
      "[data-phase=downloading] .stoat-update-dot,#" +
      ID +
      "[data-phase=uptodate] .stoat-update-dot{background:#95a5a6}" +
      "#" +
      ID +
      "[data-phase=checking],#" +
      ID +
      "[data-phase=downloading]{pointer-events:none;opacity:.8}" +
      "@keyframes stoat-upd-pulse{0%,100%{opacity:1}50%{opacity:.25}}" +
      "#" +
      OV +
      "{position:fixed;inset:0;z-index:2147483100;display:flex;align-items:center;justify-content:center;" +
      "background:rgba(0,0,0,.6);backdrop-filter:blur(2px);font-family:var(--font-family,system-ui,sans-serif)}" +
      "#" +
      OV +
      " .box{background:#2b2d31;border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:26px 32px;" +
      "box-shadow:0 18px 48px rgba(0,0,0,.55);text-align:center;max-width:420px;color:#fff}" +
      "#" +
      OV +
      " .ring{width:34px;height:34px;margin:0 auto 14px;border-radius:50%;border:3px solid rgba(255,255,255,.18);" +
      "border-top-color:#5865f2;animation:stoat-upd-spin .9s linear infinite}" +
      "@keyframes stoat-upd-spin{to{transform:rotate(360deg)}}" +
      "#" +
      OV +
      " .t{font-size:15px;font-weight:600;margin-bottom:6px}" +
      "#" +
      OV +
      " .s{font-size:12.5px;line-height:1.45;opacity:.72}";
    document.head.append(st);
  }

  function onClick(el: HTMLElement) {
    if (
      phase === "idle" ||
      phase === "installing" ||
      phase === "updated" ||
      phase === "checking" ||
      phase === "downloading" ||
      phase === "uptodate"
    )
      return;
    if (el.hasAttribute("data-busy")) return;
    el.setAttribute("data-busy", "1");
    pillBusy = true;
    const l = el.querySelector(".stoat-update-label");
    if (l) l.textContent = "Starting…";
    try {
      if (phase === "checkerror") {
        if (api.openLog) api.openLog();
      } else api.restart(); // downloaded, failed (restart into the installed build)
    } catch {
      // a bridge that throws synchronously must not break the click: clear the
      // spent pill so the phase label comes back and the next click retries
      // instead of staying on "Starting…" forever
      pillBusy = false;
      try {
        render();
      } catch {
        // the re-attach loop re-renders, so a failed reset is not fatal
      }
    }
  }

  function ensureButton(): HTMLElement {
    ensureStyle();
    const existing = document.getElementById(ID);
    if (existing && existing.isConnected) return existing;
    const el = document.createElement("button");
    el.id = ID;
    el.type = "button";
    el.setAttribute("data-phase", "idle");
    el.innerHTML =
      '<span class="stoat-update-dot"></span><span class="stoat-update-label"></span>';
    el.addEventListener("click", () => onClick(el));
    // right-click on a failed update opens the Squirrel log: the whole point of
    // showing the failure rather than swallowing it
    el.addEventListener("contextmenu", (e: Event) => {
      if (phase !== "failed" && phase !== "checkerror") return;
      e.preventDefault();
      try {
        if (api.openLog) api.openLog();
      } catch {
        // the same best-effort as onClick
      }
    });
    document.body.append(el);
    return el;
  }

  function removeOverlay() {
    const ov = document.getElementById(OV);
    if (ov) ov.remove();
  }

  function showOverlay() {
    ensureStyle();
    if (document.getElementById(OV)) return;
    const ov = document.createElement("div");
    ov.id = OV;
    ov.innerHTML =
      '<div class="box"><div class="ring"></div><div class="t">Installing Stoat' +
      escapeHtml(name()) +
      '</div><div class="s">Stoat closes, the update is applied, then Stoat reopens on the new version.</div></div>';
    document.body.append(ov);
  }

  function escapeHtml(s: string) {
    const ESCAPES: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return String(s).replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
  }

  function render() {
    const el = ensureButton();
    if (!el) return;
    el.setAttribute("data-phase", phase);
    if (pillBusy) el.setAttribute("data-busy", "1");
    else el.removeAttribute("data-busy");
    const label = el.querySelector(".stoat-update-label");

    if (phase === "idle") {
      if (label) label.textContent = "";
      el.title = "";
      el.removeAttribute("aria-label");
      removeOverlay();
      return;
    }
    if (phase === "installing") showOverlay();
    else removeOverlay();

    const text =
      phase === "installing"
        ? "Installing" + name() + "…"
        : phase === "failed"
          ? "Update failed" + name() + " — retry"
          : phase === "updated"
            ? "Updated" + (latest ? " to " + latest : "")
            : phase === "checking"
              ? "Checking for updates…"
              : phase === "downloading"
                ? "Downloading" + name() + "…"
                : phase === "uptodate"
                  ? "Up to date"
                  : phase === "checkerror"
                    ? "Update check failed"
                    : phase === "downloaded" && rollback
                      ? "Update" + name() + " (rollback)"
                      : "Update" + name();
    // a spent pill keeps its "Starting…" label; `text` is what it falls back to
    // once a state arrives
    if (label) label.textContent = pillBusy ? "Starting…" : text;

    const hint =
      phase === "downloaded"
        ? rollback
          ? "Restart to roll back to the " +
            channelWord(channel) +
            " release " +
            latest +
            " — no confirmation needed"
          : "Restart to install" + name() + " — no confirmation needed"
        : phase === "installing"
          ? "Stoat is closing to apply the update, then it reopens"
          : phase === "failed"
            ? (error || "The last attempt did not finish") +
              " — click to retry, right-click for the log"
            : phase === "updated"
              ? "You are running the new version"
              : phase === "checking"
                ? "Asking the update feed"
                : phase === "downloading"
                  ? "The update is downloading; it will be ready to install when it arrives"
                  : phase === "uptodate"
                    ? "No newer build on the feed"
                    : phase === "checkerror"
                      ? (error || "The update feed could not be reached") +
                        " — click to open the log"
                      : "The update is downloading; it will be ready to install when it arrives";
    el.title = hint;
    el.setAttribute("aria-label", hint);
  }

  function apply(next: StoatUpdateState) {
    if (!next) return;
    // a state from the shell is the end of the click's window: whatever the pill
    // said about starting, this phase renders on its own from here
    pillBusy = false;
    // a download has no version yet: Windows' event carries none, and showing a
    // stale one ("Downloading 1.6.29" while 1.6.31 arrives) is worse than the
    // plain text
    latest =
      next.phase === "downloading"
        ? ""
        : String(next.latest || "").replace(/^v/i, "");
    error = String(next.error || "");
    channel = String(next.channel || "");
    rollback = next.rollback === true;
    current = String(next.current || "");
    // a check under way, or an up-to-date answer, replaces whatever "latest"
    // claim a channel switch may have left behind — the card must not keep
    // asserting "latest" from a result that is minutes old
    if (next.phase === "checking" || next.phase === "uptodate")
      lastResult = null;
    phase =
      next.phase === "downloaded" ||
      next.phase === "installing" ||
      next.phase === "failed" ||
      next.phase === "updated" ||
      next.phase === "checking" ||
      next.phase === "downloading" ||
      next.phase === "uptodate" ||
      next.phase === "checkerror"
        ? (next.phase as StoatUpdatePhase)
        : "idle";
    // "Updated to x" is news, not a button: let it fade by itself. Armed here,
    // once per state change — arming it inside render() re-arms it every tick
    // of the 1 s re-attach loop and it would never fire.
    clearTimeout(fadeTimer);
    if (phase === "updated" || phase === "uptodate" || phase === "checkerror") {
      fadeTimer = setTimeout(() => {
        phase = "idle";
        try {
          render();
        } catch {
          // the re-attach loop re-renders, so a failed fade render is not fatal
        }
      }, FADE_MS);
    }
    try {
      render();
    } catch {
      // a render that throws must not stop the section sync below
    }
    try {
      syncSection();
    } catch {
      // and must not stop apply itself
    }
  }

  const SEID = "stoat-update-channel-section";
  const SEL = "stoat-update-channel";
  const STATUS = "stoat-update-channel-status";
  const ACTION = "stoat-update-channel-action";
  let chanInfo: StoatChannelInfo | null = null;
  let chanPending = false;
  let selChannel = "";
  let chanBusy = false;
  let starting = false;
  let lastChannel = "";
  let lastLatest = "";
  let lastRelation = "";
  let lastResult: { text: string; kind: string } | null = null;
  let sameFadeTimer: ReturnType<typeof setTimeout> | undefined;
  let lastCardCheck = 0;

  function loadChannel() {
    if (chanInfo || chanPending) return;
    if (typeof api.channel !== "function") return;
    chanPending = true;
    const settle = (r: StoatChannelInfo | null) => {
      chanPending = false;
      chanInfo = r || { channel: "", supported: false };
      if (!selChannel) selChannel = String((r && r.channel) || "");
    };
    try {
      Promise.resolve(api.channel()).then(settle, () => settle(null));
    } catch {
      settle(null);
    }
  }

  function ensureSectionStyle() {
    if (document.getElementById("stoat-update-channel-style")) return;
    const st = document.createElement("style");
    st.id = "stoat-update-channel-style";
    st.textContent =
      "#" +
      SEID +
      "{margin:0 0 18px;padding:14px 16px;border-radius:12px;" +
      "background:var(--md-sys-color-surface-container-high,#1d1d24);" +
      "color:var(--md-sys-color-on-surface,#e6e6ea);" +
      "font:400 13px/1.4 var(--font-family,system-ui,sans-serif)}" +
      "#" +
      SEID +
      " .suc-title{font-size:14px;font-weight:600;margin-bottom:4px}" +
      "#" +
      SEID +
      " .suc-desc{font-size:12px;opacity:.72;margin-bottom:10px}" +
      "#" +
      SEID +
      " #" +
      SEL +
      "{width:100%;margin-top:10px;padding:8px 10px;border-radius:8px;" +
      "border:1px solid rgba(255,255,255,.18);color:inherit;background:var(--md-sys-color-surface,#2b2d31)}" +
      "#" +
      SEID +
      " #" +
      STATUS +
      "{font-size:12.5px;margin-top:8px;min-height:16px;line-height:1.4}" +
      "#" +
      SEID +
      " #" +
      ACTION +
      "{margin-top:8px;padding:7px 14px;border:none;border-radius:8px;" +
      "color:#fff;font:600 12.5px/1 var(--font-family,system-ui,sans-serif);cursor:pointer;" +
      "background:var(--md-sys-color-primary,#7c5cff)}" +
      "#" +
      SEID +
      " select:disabled,#" +
      SEID +
      " #" +
      ACTION +
      ":disabled{opacity:.5;cursor:default}";
    document.head.append(st);
  }

  function buildSection(): HTMLElement {
    ensureSectionStyle();
    const el = document.createElement("div");
    el.id = SEID;
    el.innerHTML =
      '<div class="suc-title">Update channel</div>' +
      '<div class="suc-desc">Main receives stable releases. Prerelease receives test builds first.</div>' +
      '<select id="' +
      SEL +
      '"><option value="main">Main</option>' +
      '<option value="prerelease">Prerelease</option></select>' +
      '<div id="' +
      STATUS +
      '"></div>' +
      '<button type="button" id="' +
      ACTION +
      '" style="display:none">Update now</button>';
    el.querySelector<HTMLSelectElement>("#" + SEL)?.addEventListener(
      "change",
      (e) => onChannelChange(e),
    );
    el.querySelector<HTMLButtonElement>("#" + ACTION)?.addEventListener(
      "click",
      () => onActionClick(),
    );
    return el;
  }

  function desktopVersion() {
    try {
      const v =
        window.native &&
        window.native.versions &&
        typeof window.native.versions.desktop === "function"
          ? window.native.versions.desktop()
          : "";
      return v ? String(v) : "";
    } catch {
      return "";
    }
  }

  function desktopPageShown() {
    const side = document.querySelector(".settings_sidebar");
    if (side) {
      const items = side.querySelectorAll("[aria-selected]");
      for (const it of items) {
        const txt = it.textContent || "";
        if (txt.includes("desktop_windows") || /\bDesktop\b/.test(txt))
          return it.getAttribute("aria-selected") === "true";
      }
    }
    const cont = document.querySelector(".settings_cont");
    const ver = desktopVersion();
    return !!cont && !!ver && (cont.textContent || "").includes(ver);
  }

  function desktopRoot(cont: Element): Element {
    const col = cont.firstElementChild;
    const ver = desktopVersion();
    if (!ver) return col || cont;
    const nodes = cont.querySelectorAll("*");
    let root: Element | null = null;
    for (const n of nodes) {
      if ((n.textContent || "").includes(ver)) root = n;
    }
    if (root) {
      let node: Element | null = root;
      while (node && node.parentElement && node.parentElement !== col)
        node = node.parentElement;
      if (node && node.parentElement === col) return node;
    }
    return col || cont;
  }

  function syncSection() {
    loadChannel();
    const sec = document.getElementById(SEID);
    const cont = document.querySelector(".settings_cont");
    const supported =
      !!(chanInfo && chanInfo.supported) &&
      typeof api.setChannel === "function";
    if (!cont || !supported || !desktopPageShown()) {
      if (sec) sec.remove();
      return;
    }
    const root = desktopRoot(cont);
    let el = sec && sec.isConnected ? sec : null;
    if (el) {
      if (el.parentElement !== root) root.prepend(el);
    } else {
      el = buildSection();
      root.prepend(el);
    }
    renderSection(el);
    cardCheck();
  }

  // while the channel card is on screen, ask the shell for a check: once when
  // the Desktop page opens, then at most once a minute. Busy periods (a
  // download in flight, a channel switch landing) skip without advancing the
  // throttle, so the check resumes when the card frees up.
  function cardCheck() {
    if (typeof api.check !== "function") return;
    if (
      phase === "downloading" ||
      phase === "downloaded" ||
      phase === "installing"
    )
      return;
    if (chanBusy) return;
    const now = Date.now();
    if (now - lastCardCheck < 60000) return;
    lastCardCheck = now;
    try {
      api.check();
    } catch {
      // a check that throws waits for the next throttle window
    }
  }

  function statusFor(): { text: string; kind: string } {
    if (starting) return { text: "Restarting…", kind: "info" };
    if (chanBusy) return { text: "Switching channel…", kind: "info" };
    const ch = channel || selChannel || "main";
    if (phase === "downloading")
      return lastRelation === "rollback" && lastLatest
        ? {
            text:
              "Preparing rollback to " +
              channelWord(lastChannel) +
              " " +
              lastLatest +
              "…",
            kind: "info",
          }
        : { text: "Downloading update…", kind: "info" };
    if (phase === "installing") return { text: "Installing…", kind: "info" };
    if (phase === "downloaded")
      return rollback
        ? {
            text:
              channelWord(lastChannel || channel || "main") +
              " " +
              latest +
              " is ready — restart to roll back.",
            kind: "ok",
          }
        : {
            text:
              channelWord(ch) + " " + latest + " is ready — restart to update.",
            kind: "ok",
          };
    if (phase === "failed")
      return {
        text: error || "The last update attempt failed.",
        kind: "error",
      };
    if (phase === "updated")
      return { text: "Updated to " + latest + ".", kind: "ok" };
    if (phase === "checking")
      return { text: "Checking for updates…", kind: "info" };
    if (phase === "uptodate")
      return {
        text: "You are on the latest " + channelWord(ch) + " release.",
        kind: "info",
      };
    if (phase === "checkerror")
      return {
        text: error || "The update feed could not be reached.",
        kind: "error",
      };
    if (lastResult) return lastResult;
    return {
      text:
        "On the " +
        channelWord(ch) +
        " channel" +
        (current ? " (" + current + ")" : "") +
        ".",
      kind: "info",
    };
  }

  function renderSection(el?: HTMLElement) {
    const sec = el || document.getElementById(SEID);
    if (!sec) return;
    const busy =
      phase === "downloading" ||
      phase === "installing" ||
      phase === "downloaded";
    const sel = sec.querySelector<HTMLSelectElement>("#" + SEL);
    const status = sec.querySelector<HTMLElement>("#" + STATUS);
    const action = sec.querySelector<HTMLButtonElement>("#" + ACTION);
    if (sel) {
      sel.value = channel || selChannel || "main";
      sel.disabled = busy || chanBusy;
    }
    const st = statusFor();
    if (status) {
      status.textContent = st.text;
      status.setAttribute("data-kind", st.kind);
      status.style.color =
        st.kind === "error"
          ? "var(--md-sys-color-error,#ff6b6b)"
          : st.kind === "ok"
            ? "var(--md-sys-color-primary,#7c5cff)"
            : "var(--md-sys-color-on-surface-variant,#9aa0ab)";
    }
    if (action) {
      const show = phase === "downloaded" || phase === "failed";
      action.style.display = show ? "" : "none";
      action.textContent = phase === "failed" ? "Retry" : "Update now";
      action.disabled = starting;
    }
  }

  function onChannelChange(e: Event) {
    const target = e && e.target ? e.target : null;
    const sel =
      target instanceof HTMLSelectElement
        ? target
        : document.querySelector<HTMLSelectElement>("#" + SEL);
    const value = sel && sel.value === "prerelease" ? "prerelease" : "main";
    selChannel = value;
    chanBusy = true;
    lastResult = null;
    renderSection();
    const settle = (r: StoatChannelResult | undefined) => {
      chanBusy = false;
      lastChannel = String((r && r.channel) || value);
      lastLatest = String((r && r.latest) || "");
      lastRelation = String((r && r.relation) || "");
      // a switch inside the fade window leaves that fade armed against whatever
      // status it just replaced: drop it here, and re-arm it only on a "same"
      clearTimeout(sameFadeTimer);
      const rr: StoatChannelResult = r || {};
      if (rr.error) lastResult = { text: String(rr.error), kind: "error" };
      else if (lastRelation === "upgrade")
        lastResult = {
          text:
            channelWord(lastChannel) +
            " " +
            lastLatest +
            " is available — preparing update…",
          kind: "info",
        };
      else if (lastRelation === "rollback")
        lastResult = {
          text:
            channelWord(lastChannel) +
            " " +
            lastLatest +
            " is ready to be prepared — rollback in progress…",
          kind: "info",
        };
      else if (lastRelation === "same") {
        lastResult = {
          text:
            "You are on the latest " +
            channelWord(lastChannel) +
            " release" +
            (lastLatest ? " (" + lastLatest + ")" : "") +
            ".",
          kind: "ok",
        };
        // the switch's "latest" is true for that moment only: fade it back to
        // the neutral status so it cannot stick as a claim minutes later
        sameFadeTimer = setTimeout(() => {
          lastResult = null;
          renderSection();
        }, FADE_MS);
      } else if (lastRelation === "none")
        lastResult = {
          text: "No releases are published on this channel yet.",
          kind: "info",
        };
      else
        lastResult = {
          text: "Channel set to " + channelWord(lastChannel) + ".",
          kind: "info",
        };
      renderSection();
    };
    const fail = (err: unknown) => {
      chanBusy = false;
      lastResult = {
        text: String(
          (err as { message?: string })?.message ||
            err ||
            "The channel change failed.",
        ),
        kind: "error",
      };
      renderSection();
    };
    try {
      Promise.resolve(api.setChannel!(value)).then(settle, fail);
    } catch (err) {
      fail(err);
    }
  }

  function onActionClick() {
    if (starting) return;
    starting = true;
    renderSection();
    try {
      api.restart();
    } catch {
      // restart threw: the timer below still re-enables the action
    }
    setTimeout(() => {
      starting = false;
      renderSection();
    }, 1500);
  }

  window.__stoatUpdate = {
    refresh: () => {
      try {
        Promise.resolve(api.state())
          .then(apply)
          .catch(() => {});
      } catch {
        // a synchronous throw is covered by the next onState push
      }
    },
    get phase() {
      return phase;
    },
    get channel() {
      return channel;
    },
    get rollback() {
      return rollback;
    },
    element: () => document.getElementById(ID),
    overlay: () => document.getElementById(OV),
    section: () => document.getElementById(SEID),
  };

  if (typeof api.onState === "function") {
    try {
      api.onState(apply);
    } catch {
      // onState threw: the initial state() below still applies
    }
  }
  try {
    Promise.resolve(api.state())
      .then(apply)
      .catch(() => {});
  } catch {
    // a synchronous throw here is covered by onState and refresh
  }

  // the client re-renders over the body on route changes; keep the UI mounted
  setInterval(() => {
    try {
      syncSection();
    } catch {
      // a throwing sync is retried by the next tick
    }
    if (phase === "idle") return;
    try {
      render();
    } catch {
      // and so is a throwing render
    }
  }, 1000);
}

// install on import: index.tsx imports this module, so the pill, the overlay and
// the Desktop settings card exist before the first render, and patch-update.js
// stands aside on a source build instead of injecting its own copy
if (typeof window !== "undefined") installStoatUpdate();
