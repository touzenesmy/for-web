/**
 * The sidebar drag-and-drop, ported from the patch-web `patch-voiceadmin.js` bundle
 * patch's drag & drop section: drag a participant row onto a channel and that member
 * moves into it.
 *
 * The sidebar's own drag-and-drop is pointer-based (@solid-primitives/dnd listens for
 * mousedown/touchstart on the channel list item), so a drag started on a participant
 * row would otherwise reorder the channel. This intercepts those events in the capture
 * phase for participant rows only, and replays the click of a touch press when the pointer
 * never moved, so a tap still opens the row: `preventDefault()` on the `touchstart`
 * suppresses the compatibility click, while a mouse click arrives natively. A row is a
 * participant when its list item carries a channel link the row does not contain; the user
 * is read off the row's avatar `src`, or off the roster when there is no avatar to read it
 * from.
 *
 * Deviations from the patch:
 *   - the patch reached for `window`, `document`, `localStorage` and `fetch` directly;
 *     `globals()`, `document`, `window`, `local`, `fetch` and the dialog are injected
 *   - the patch's bundle-level `call("/move", ...)` became `stoatVoiceAdminPost()`, and
 *     its `errCard()` became the dialog's own `error()`, which raises the same card
 *   - `setTimeout()` became the injected `timers()`
 *   - the patch read the channel and the permission off `state()`; `StoatStateView`
 *     types those reads as `unknown`, so `textOf()` and `serverOf()` narrow at runtime
 *   - the patch's bundle-level `userName()` for the chip label is a module-local over
 *     `__stoatState`
 *   - the patch registered its three document listeners once at bundle scope; each
 *     instance registers them over its own document, and `dispose()` unwinds them with
 *     the in-flight drag
 *   - the patch read `getAttribute()` off elements it had just checked, and `e.message`
 *     off a throw; this reads through `messageOf()` and null-safe attribute reads
 *   - the touch clone reads through `StoatPointerView`, so the fields the handler reads
 *     are the fields a view declares
 */

import type {
  StoatVoiceAdminDialog,
  StoatVoiceAdminFetch,
  StoatVoiceAdminPost,
} from "./stoatVoiceAdminCore";
import {
  createStoatVoiceAdminDialog,
  stoatVoiceAdminPost,
} from "./stoatVoiceAdminCore";
import type {
  StoatActivityWindowView,
  StoatStateView,
  StoatVoiceAdminGlobals,
  StoatVoiceAdminStorage,
  StoatVoiceAdminTimers,
} from "./stoatVoiceAdminGlobals";
import {
  stoatVoiceAdminGlobals,
  stoatVoiceAdminTimers,
  stoatVoiceAdminWindow,
} from "./stoatVoiceAdminGlobals";

/** How far up the DOM the row walk goes looking for an avatar */
const MAX_ROW_WALK = 4;

/** How many px the pointer must travel before the row becomes a drag */
const DRAG_THRESHOLD = 6;

/** Everything the drag-and-drop reads from the outside world */
export interface StoatDragDropDeps {
  /** The globals to read; `window` by default */
  globals?: () => StoatVoiceAdminGlobals;
  /** The document the three listeners go on; `document` by default, null off the
   * browser */
  document?: Document | null;
  /** The window the four drag listeners go on; `window` by default */
  window?: StoatActivityWindowView;
  /** The timers to arm; the real ones by default */
  timers?: StoatVoiceAdminTimers;
  /** The POST the move goes through; `stoatVoiceAdminPost()` by default */
  call?: StoatVoiceAdminPost;
  /** The dialog the failure card goes in; one built over `document` by default */
  dialog?: StoatVoiceAdminDialog;
  /** `localStorage`, where the session token lives */
  local?: StoatVoiceAdminStorage;
  /** The fetch to post through; the real one by default */
  fetch?: StoatVoiceAdminFetch;
}

/** The module: what the installer holds and the one thing to unwind */
export interface StoatDragDrop {
  /** The participant row under `target`, or null when it is not one */
  row(target: unknown): StoatDragInfo | null;
  /** Unwind: the in-flight drag, then the three document listeners */
  dispose(): void;
}

/** A participant row: the user it stands for and where they sit */
export interface StoatDragInfo {
  userId: string;
  from: string;
  row: StoatRowNode | null;
  li: HTMLElement;
  img: Element | null;
}

/** One DOM node, as the row walk reads it: whatever came in, narrowed at the reads */
export interface StoatRowNode {
  closest?(selector: string): Element | null;
  querySelector?(selector: string): Element | null;
  parentElement?: Element | null;
  innerText?: string;
  dispatchEvent?(event: Event): boolean;
}

/** The pointer event the drag reads: the fields a mouse event and a touch clone
 * both carry */
export interface StoatPointerView {
  button?: number;
  clientX?: number;
  clientY?: number;
  target?: unknown;
  preventDefault?(): void;
  stopImmediatePropagation?(): void;
}

/** A channel the pointer is over, with the list item it is */
interface StoatChannelHit {
  li: HTMLElement;
  serverId: string;
  channelId: string;
}

/** The two ids a sidebar channel link carries */
interface StoatChannelLink {
  serverId: string;
  channelId: string;
}

/** A channel, as `canMove()` reads it: the server it belongs to */
interface StoatChannelView {
  serverId?: unknown;
}

/** The server a channel belongs to, as `canMove()` reads it */
interface StoatMoveServerView {
  owner?: { self?: unknown } | null;
  havePermission?: (name: string) => unknown;
}

/** A drag in flight */
interface StoatDragState {
  userId: string;
  from: string;
  chip: HTMLElement;
  hoverLi: HTMLElement | null;
  target: string | null;
  prevOutline: string;
  prevOffset: string;
}

/** A pointer down on a row, not yet dragging */
interface StoatDragPending {
  info: StoatDragInfo;
  x: number;
  y: number;
  /** The press came from `touchstart`, which `preventDefault()` suppressed the
   * compatibility click for; only that press needs the replay */
  touch: boolean;
}

/** The document, null off the browser */
const defaultDocument = (): Document | null =>
  typeof document === "undefined" ? null : document;

/** The window the four drag listeners go on */
const defaultWindow = (): StoatActivityWindowView => stoatVoiceAdminWindow();

/** The empty store, off the browser */
const emptyStorage = (): StoatVoiceAdminStorage => {
  let value: string | null = null;
  return {
    getItem: () => value,
    setItem: (_key, next) => {
      value = next;
    },
    removeItem: () => {
      value = null;
    },
  };
};

/** `localStorage`, empty off the browser */
const defaultLocal = (): StoatVoiceAdminStorage =>
  typeof localStorage === "undefined" ? emptyStorage() : localStorage;

/** The array a field holds, empty when it holds no array */
const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** One string field of a value the store did not type, `null` when it is not one */
const textOf = (source: unknown, key: string): string | null => {
  if (typeof source !== "object" || source === null) return null;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "string" && value ? value : null;
};

/** The id a name falls back to */
const shortId = (id: string): string => String(id).slice(0, 8) + "…";

/** The message a throw carries */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Whether a channel's own store object carries a `voice` field */
const hasVoice = (value: unknown): boolean =>
  typeof value === "object" && value !== null && "voice" in value;

/** A value, read as a row node */
const rowNodeOf = (value: unknown): StoatRowNode | null =>
  typeof value === "object" && value !== null ? (value as StoatRowNode) : null;

/** The node above one, `null` when there is none */
const parentOf = (node: StoatRowNode | null): StoatRowNode | null =>
  rowNodeOf(node?.parentElement);

/** Whether one node holds another */
const holds = (node: Element, other: unknown): boolean =>
  node.contains(other as Node);

/** The `[role="listitem"]` an element sits in, `null` when it sits in none */
const listOfItem = (node: StoatRowNode | null): HTMLElement | null => {
  const found = node && node.closest ? node.closest('[role="listitem"]') : null;
  return (found as HTMLElement | null) ?? null;
};

/** A value, read as a channel */
const channelOf = (value: unknown): StoatChannelView | null =>
  typeof value === "object" && value !== null
    ? (value as StoatChannelView)
    : null;

/** A value, read as a server */
const serverOf = (value: unknown): StoatMoveServerView | null =>
  typeof value === "object" && value !== null
    ? (value as StoatMoveServerView)
    : null;

/** The channel a sidebar row links to, `null` when it links to none */
const channelOfLink = (link: Element): StoatChannelLink | null => {
  const found = /\/server\/([^/]+)\/channel\/([^/?#]+)/.exec(
    link.getAttribute("href") || "",
  );
  return found ? { serverId: found[1], channelId: found[2] } : null;
};

/** The id of the first roster user whose name is `name` */
const userIdOfName = (users: unknown[], name: string): string | null => {
  for (const entry of users) {
    if (
      textOf(entry, "username") === name ||
      textOf(entry, "displayName") === name
    ) {
      return textOf(entry, "id");
    }
  }
  return null;
};

/** Build the drag-and-drop over the outside world */
export function createStoatDragDrop(deps?: StoatDragDropDeps): StoatDragDrop {
  const globals = deps?.globals ?? stoatVoiceAdminGlobals;
  const doc = deps?.document === undefined ? defaultDocument() : deps.document;
  const win = deps?.window === undefined ? defaultWindow() : deps.window;
  const timers = deps?.timers ?? stoatVoiceAdminTimers;
  const call =
    deps?.call ??
    stoatVoiceAdminPost({
      local: deps?.local ?? defaultLocal(),
      fetch: deps?.fetch,
    });
  const dialog = deps?.dialog ?? createStoatVoiceAdminDialog({ document: doc });

  let pending: StoatDragPending | null = null;
  let drag: StoatDragState | null = null;
  let swallowClick = false;

  /** `window.__stoatState`, the `Client` `src/lib/events/v1.ts` publishes */
  const client = (): StoatStateView | null | undefined =>
    globals().__stoatState;

  /** `document.body`, null off the browser */
  const body = (): HTMLElement | null => doc?.body ?? null;

  /** The user's display name, or their username, or their id */
  function userName(id: string): string {
    try {
      const found = client()?.users?.get?.(id);
      return (
        textOf(found, "displayName") ?? textOf(found, "username") ?? shortId(id)
      );
    } catch {
      /* the store may not have the user */
    }
    return shortId(id);
  }

  /** Whether the channel has a voice connection the member could join */
  function isCallable(channelId: string): boolean {
    try {
      return hasVoice(
        client()?.channels?.getUnderlyingObject?.(channelId) ?? {},
      );
    } catch {
      /* the store may not have the channel */
    }
    return false;
  }

  /** Whether the local user may move members out of the channel */
  function canMove(channelId: string): boolean {
    try {
      const st = client();
      const sid = textOf(channelOf(st?.channels?.get?.(channelId)), "serverId");
      if (!sid) return false;
      const srv = serverOf(st?.servers?.get?.(sid));
      if (!srv) return false;
      return (
        Boolean(srv.owner?.self) || Boolean(srv.havePermission?.("MoveMembers"))
      );
    } catch {
      /* the store may not have the channel or the server */
    }
    return false;
  }

  /** The participant row under `target`, or null when it is not one */
  function participantRow(target: unknown): StoatDragInfo | null {
    const node = rowNodeOf(target);
    const li = listOfItem(node);
    if (!li) return null;
    const link = li.querySelector('a[href*="/channel/"]');
    if (!link || holds(link, target)) return null;
    let row: StoatRowNode | null = node;
    for (let i = 0; i < MAX_ROW_WALK && row && row !== li; i++) {
      if (row.querySelector?.('img[src*="/api/users/"]')) break;
      row = parentOf(row);
    }
    const img = row?.querySelector?.('img[src*="/api/users/"]') ?? null;
    let userId: string | null = null;
    if (img) {
      const found = /\/api\/users\/([0-9A-Za-z]{26})\//.exec(
        img.getAttribute("src") || "",
      );
      userId = found ? found[1] : null;
    }
    if (!userId) {
      const name = (row?.innerText ?? "").trim().split("\n")[0];
      try {
        userId = userIdOfName(listOf(client()?.users?.toList?.()), name);
      } catch {
        /* the store may not have the roster */
      }
    }
    const where = channelOfLink(link);
    if (!userId || !where) return null;
    return { userId, from: where.channelId, row, li, img };
  }

  function cleanupDrag(): void {
    if (drag) {
      drag.chip.remove();
      if (drag.hoverLi) {
        drag.hoverLi.style.outline = drag.prevOutline || "";
        drag.hoverLi.style.outlineOffset = drag.prevOffset || "";
      }
      const host = body();
      if (host) host.style.userSelect = "";
    }
    drag = null;
    pending = null;
    win.removeEventListener("pointermove", onMoveEvent, true);
    win.removeEventListener("pointerup", onPointerUp, true);
    win.removeEventListener("pointercancel", cleanupDrag, true);
    win.removeEventListener("keydown", onDragKey, true);
  }

  /** The chip that follows the pointer, with the row's avatar when it has one */
  function startChip(
    info: StoatDragInfo,
    x: number,
    y: number,
  ): HTMLElement | null {
    const chip = doc?.createElement("div");
    if (!chip) return null;
    const view = chip.ownerDocument;
    Object.assign(chip.style, {
      position: "fixed",
      left: x + "px",
      top: y + "px",
      zIndex: 10001,
      pointerEvents: "none",
      display: "flex",
      alignItems: "center",
      gap: "8px",
      padding: "5px 10px 5px 6px",
      borderRadius: "999px",
      border: "1px solid color-mix(in srgb, currentColor 20%, transparent)",
      background: "var(--md-sys-color-surface-container-high, #1d1d24)",
      color: "var(--md-sys-color-on-surface, #e6e6ea)",
      font: "12px system-ui, sans-serif",
      boxShadow: "0 10px 26px rgba(0,0,0,.45)",
      transform: "translate(14px, 10px)",
      opacity: "0.96",
    });
    const src = info.img?.getAttribute("src");
    if (src) {
      const im = view.createElement("img");
      im.src = src;
      Object.assign(im.style, {
        width: "20px",
        height: "20px",
        borderRadius: "50%",
      });
      chip.append(im);
    }
    chip.append(view.createTextNode(userName(info.userId)));
    const host = view.body ?? view.documentElement;
    host.append(chip);
    return chip;
  }

  /** The channel under the pointer, `null` when there is none */
  function channelItemAt(x: number, y: number): StoatChannelHit | null {
    const el = doc?.elementFromPoint(x, y) ?? null;
    const li = listOfItem(rowNodeOf(el));
    if (!li) return null;
    const link = li.querySelector('a[href*="/channel/"]');
    const where = link ? channelOfLink(link) : null;
    if (!where) return null;
    return { li, ...where };
  }

  function onPointerMove(ev: MouseEvent): void {
    const x = ev.clientX;
    const y = ev.clientY;
    if (!drag) {
      if (!pending) return;
      if (Math.hypot(x - pending.x, y - pending.y) < DRAG_THRESHOLD) return;
      const chip = startChip(pending.info, x, y);
      if (!chip) return;
      drag = {
        ...pending.info,
        chip,
        hoverLi: null,
        target: null,
        prevOutline: "",
        prevOffset: "",
      };
      const host = body();
      if (host) host.style.userSelect = "none";
      pending = null;
    }
    drag.chip.style.left = x + "px";
    drag.chip.style.top = y + "px";
    const hit = channelItemAt(x, y);
    const usable =
      hit && hit.channelId !== drag.from && isCallable(hit.channelId);
    if (drag.hoverLi && (!usable || hit?.li !== drag.hoverLi)) {
      drag.hoverLi.style.outline = drag.prevOutline || "";
      drag.hoverLi.style.outlineOffset = drag.prevOffset || "";
      drag.hoverLi = null;
    }
    if (usable && hit) {
      if (drag.hoverLi !== hit.li) {
        drag.prevOutline = hit.li.style.outline;
        drag.prevOffset = hit.li.style.outlineOffset;
        hit.li.style.outline = "2px solid var(--md-sys-color-primary, #7c5cff)";
        hit.li.style.outlineOffset = "-2px";
        drag.hoverLi = hit.li;
      }
      drag.target = hit.channelId;
    } else {
      drag.target = null;
    }
  }

  async function onPointerUp(): Promise<void> {
    const d = drag;
    const p = pending;
    cleanupDrag();
    if (d) {
      swallowClick = true;
      timers.timeout(() => (swallowClick = false), 0);
      if (d.target) {
        try {
          await call("/move", { user: d.userId, to: d.target });
        } catch (error) {
          dialog.error("Move member", "failed: " + messageOf(error));
        }
      }
      return;
    }
    if (p && p.touch) {
      // a plain tap on the row (we swallowed its touchstart and the compatibility
      // click that follows it): replay it. A mouse click is never replayed, because
      // the mousedown we swallow still lets the browser dispatch it.
      timers.timeout(() => {
        const row = p.info.row;
        try {
          if (row && row.dispatchEvent) {
            row.dispatchEvent(
              new MouseEvent("click", { bubbles: true, cancelable: true }),
            );
          }
        } catch {
          /* the row may be gone */
        }
      }, 0);
    }
  }

  function onDragKey(ev: Event): void {
    if ((ev as KeyboardEvent).key === "Escape") cleanupDrag();
  }

  function onPointerDown(pointer: StoatPointerView, touch: boolean): void {
    if (drag || (pointer.button ?? 0) > 0) return;
    const info = participantRow(pointer.target);
    if (!info || !canMove(info.from)) return;
    pointer.preventDefault?.();
    pointer.stopImmediatePropagation?.();
    pending = {
      info,
      x: pointer.clientX ?? 0,
      y: pointer.clientY ?? 0,
      touch,
    };
    win.addEventListener("pointermove", onMoveEvent, true);
    win.addEventListener("pointerup", onPointerUp, true);
    win.addEventListener("pointercancel", cleanupDrag, true);
    win.addEventListener("keydown", onDragKey, true);
  }

  /** The touch clone: every field the handler reads is defined on it, because
   * `target`, `clientX`, `clientY` and `button` are getter-only on the event
   * prototypes, so an `Object.assign` clone would throw */
  const onTouchStart = (ev: Event): void => {
    const touch = (ev as TouchEvent).touches?.[0];
    if (!touch) return;
    const clone = Object.create(ev) as StoatPointerView;
    Object.defineProperty(clone, "target", { value: ev.target });
    Object.defineProperty(clone, "clientX", { value: touch.clientX });
    Object.defineProperty(clone, "clientY", { value: touch.clientY });
    Object.defineProperty(clone, "button", { value: 0 });
    Object.defineProperty(clone, "preventDefault", {
      value: () => ev.preventDefault(),
    });
    Object.defineProperty(clone, "stopImmediatePropagation", {
      value: () => ev.stopImmediatePropagation(),
    });
    onPointerDown(clone, true);
  };

  /** Swallow the click that follows a completed drag */
  const onSwallowClick = (ev: Event): void => {
    if (swallowClick) {
      ev.stopImmediatePropagation();
      ev.preventDefault();
    }
  };

  const onDownEvent = (ev: Event): void =>
    onPointerDown(ev as StoatPointerView, false);
  const onMoveEvent = (ev: Event): void => onPointerMove(ev as MouseEvent);

  // Capture phase, before @solid-primitives/dnd's own mousedown/touchstart
  // listeners on the channel list item.
  if (doc) {
    doc.addEventListener("mousedown", onDownEvent, true);
    doc.addEventListener("touchstart", onTouchStart, {
      capture: true,
      passive: false,
    });
    doc.addEventListener("click", onSwallowClick, true);
  }

  function dispose(): void {
    cleanupDrag();
    doc?.removeEventListener("mousedown", onDownEvent, true);
    doc?.removeEventListener("touchstart", onTouchStart, true);
    doc?.removeEventListener("click", onSwallowClick, true);
  }

  return {
    row: participantRow,
    dispose,
  };
}
