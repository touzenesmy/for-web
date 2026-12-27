/**
 * Soundboard settings UI, ported from the patch-web `patch-soundboard.js` bundle
 * patch: the settings-sidebar row, the card the row opens inside `.settings_cont`,
 * the clip table with its drag reorder, the clip editor and the two upload dialogs.
 * The engine (see `soundboardEngine.ts`) owns the clip state and the upload calls,
 * the panel (see `soundboardPanel.ts`) owns the call-bar button and the floating
 * panel; this module owns the settings slice the patch built inside its single IIFE.
 *
 * Deviations from the patch:
 *   - the patch's settings state lived in module closures; this is a factory, so one
 *     mount is one instance and `dispose()` unwinds exactly that instance
 *   - the installer calls `sectionSync()` whenever the settings dialog may have moved,
 *     instead of the patch's tick and its `MutationObserver`
 *   - the patch cached the rights it resolved off `window.__stoatSbRights`; this reads
 *     `deps.rights` or falls back to `engine.rights()`
 *   - the patch's `sbDialogOpen` flag was module state shared with the panel; the panel
 *     exposes `setDialogsOpen`, so this mirrors it into a local flag and forwards it
 *   - `askTrim(duration, file)` took both arguments; the engine's `askTrim` hook takes
 *     only the duration, so the file is captured per upload
 *   - the patch invalidated its `sig` inside `clearServerState()`; that reset lives in
 *     the engine, so `renderCard()` watches the server id and drops the `sig` itself
 *   - the settings rules join the panel's rules in the same `#stoat-soundboard-style`
 *     element, appended when the panel put that element in `document.head` first
 */

import type { SoundboardTrim } from "./soundboardCore";
import {
  MAX_SECONDS,
  SB_GLYPH,
  SB_LABEL_MAX,
  SB_MAX,
  sbLabelOf,
} from "./soundboardCore";
import type {
  SoundboardClip,
  SoundboardClipFields,
  SoundboardEngine,
  SoundboardUploadFile,
  SoundboardUploadHooks,
} from "./soundboardEngine";
import type { SoundboardPanel } from "./soundboardPanel";
import { STYLE_ID } from "./soundboardPanel";

/** The settings-scoped CSS the patch wrote into the same style element */
const CSS = [
  "#stoat-soundboard-tab.on{background:color-mix(in srgb,currentColor 12%,transparent);}",
  "#stoat-soundboard-settings{padding:12px 10px;border-radius:12px;border:1px solid var(--md-sys-color-outline,#938f99);",
  "background:var(--md-sys-color-surface,#1c1b1f);color:var(--md-sys-color-on-surface,#e6e1e5);font:inherit;",
  "box-sizing:border-box;width:min(680px,calc(100vw - 16px));overflow-x:auto;}",
  "#stoat-soundboard-settings .sb-set-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;}",
  "#stoat-soundboard-settings .sb-set-count{color:var(--md-sys-color-outline,#938f99);}",
  "#stoat-soundboard-settings .sb-set-table{width:100%;border-collapse:collapse;table-layout:fixed;}",
  "#stoat-soundboard-settings .sb-set-table th{text-align:left;padding:4px 6px;color:var(--md-sys-color-outline,#938f99);}",
  "#stoat-soundboard-settings .sb-set-table td{padding:4px 6px;vertical-align:middle;",
  "border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent);}",
  "#stoat-soundboard-settings .sb-set-table tr.dragging{opacity:.5;}",
  "#stoat-soundboard-settings .sb-set-table th:nth-child(1),#stoat-soundboard-settings .sb-set-table td:nth-child(1){width:3em;}",
  "#stoat-soundboard-settings .sb-set-table th:nth-child(3),#stoat-soundboard-settings .sb-set-table td:nth-child(3){width:6em;}",
  "#stoat-soundboard-settings .sb-set-table th:nth-child(4),#stoat-soundboard-settings .sb-set-table td:nth-child(4){width:224px;white-space:nowrap;}",
  "#stoat-soundboard-settings .sb-set-emoji{min-width:1.5em;}",
  "#stoat-soundboard-settings .sb-set-name{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
  "#stoat-soundboard-settings .sb-set-by{color:var(--md-sys-color-outline,#938f99);white-space:nowrap;}",
  ".sb-set-actions{display:flex;gap:4px;flex-wrap:nowrap;}",
  "#stoat-soundboard-settings button{padding:4px 8px;border-radius:6px;border:1px solid var(--md-sys-color-outline,#938f99);",
  "background:transparent;color:inherit;font:inherit;cursor:pointer;}",
  "#stoat-soundboard-settings .sb-set-add{position:relative;display:inline-flex;align-items:center;justify-content:center;padding:8px 14px;margin-top:8px;border-radius:8px;font-weight:600;line-height:1.2;cursor:pointer;user-select:none;",
  "background:var(--md-sys-color-primary,#d0bcff);color:var(--md-sys-color-on-primary,#381e72);border:1px solid transparent;}",
  "#stoat-soundboard-settings .sb-set-add:hover{filter:brightness(1.06);}",
  "#stoat-soundboard-settings .sb-set-add:active{filter:brightness(.94);}",
  "#stoat-soundboard-settings .sb-set-add:focus-visible,#stoat-soundboard-settings .sb-set-add:focus-within{outline:2px solid var(--md-sys-color-primary,#d0bcff);outline-offset:2px;}",
  "#stoat-soundboard-panel .sb-add input[type=file],#stoat-soundboard-settings .sb-set-add input[type=file]{position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none;margin:0;padding:0;border:0;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;}",
  "@media (max-width:480px){#stoat-soundboard-settings .sb-set-table th:nth-child(3),#stoat-soundboard-settings .sb-set-table td:nth-child(3){display:none;}",
  "#stoat-soundboard-settings .sb-set-table th:nth-child(4),#stoat-soundboard-settings .sb-set-table td:nth-child(4){width:150px;}",
  ".sb-set-actions{flex-wrap:wrap;}}",
  // the patch wrote this one inside the panel's block; only the clip editor uses it
  ".sb-edit-wave{display:block;width:100%;height:56px;}",
].join("");

/** The rule that tells the settings half of the style element from the panel half */
const SETTINGS_MARKER = "#stoat-soundboard-tab.on";

/** The dialog frame the three dialogs share */
const DIALOG_CSS =
  "position:fixed;z-index:2147483001;left:50%;top:50%;transform:translate(-50%,-50%);" +
  "width:300px;max-width:calc(100vw - 16px);box-sizing:border-box;border-radius:12px;padding:12px;" +
  "background:var(--md-sys-color-surface,#1c1b1f);color:var(--md-sys-color-on-surface,#e6e1e5);" +
  "border:1px solid var(--md-sys-color-outline,#938f99);font:inherit;";

/** The button frame the dialogs and the editor share */
const BUTTON_CSS =
  "padding:4px 8px;border-radius:6px;border:1px solid var(--md-sys-color-outline,#938f99);" +
  "background:transparent;color:inherit;font:inherit;cursor:pointer;";

/** The row the dialogs lay their controls out in */
const ROW_CSS = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";

/** The narrow number inputs the trim dialog uses */
const TRIM_INPUT_CSS =
  "width:70px;padding:4px 6px;border-radius:6px;border:1px solid var(--md-sys-color-outline,#938f99);" +
  "background:transparent;color:inherit;font:inherit;";

/** The full-width inputs the clip editor uses */
const EDITOR_INPUT_CSS =
  "width:100%;box-sizing:border-box;padding:4px 6px;border-radius:6px;" +
  "border:1px solid var(--md-sys-color-outline,#938f99);background:transparent;color:inherit;font:inherit;";

/** The caption every editor field carries */
const FIELD_LABEL_CSS =
  "display:block;color:var(--md-sys-color-outline,#938f99);";

/** Everything the installer can hand the settings slice */
export interface SoundboardSettingsDeps {
  /** Whether the user may customise; defaults to `engine.rights()` */
  rights?: () => boolean | null | undefined;
  /** Upload one file; defaults to `engine.upload` with the dialog hooks */
  uploadFile?: (file: SoundboardUploadFile) => unknown;
  /** A dialog is up, so an outside click must not close the section */
  isDialogOpen?: () => boolean;
  /** Runs at the end of every `render()`; the panel refreshes its list */
  onRender?: () => void;
  /** The glyph a clip without an emoji falls back to */
  glyph?: string;
  /** The panel, so a dialog can keep it from closing on an outside click */
  panel?: SoundboardPanel | null;
}

/** The handle the installer drives */
export interface SoundboardSettings {
  /** Sync the row and the card against a settings dialog that may have moved */
  sectionSync(): void;
  openSection(): void;
  closeSection(): void;
  toggleSection(): void;
  /** Redraw the card, then the `onRender` hook */
  render(): void;
  renderCard(): void;
  openClipEditor(clip: SoundboardClip): void;
  askUploadConfirm(file: SoundboardUploadFile): Promise<boolean>;
  askTrim(
    duration: number,
    file: SoundboardUploadFile,
  ): Promise<SoundboardTrim | null>;
  uploadFile(file: SoundboardUploadFile): void;
  /** Arm the outside-click listener (the factory does this) */
  start(): void;
  /** Unwind: listeners, the row and the card removed */
  dispose(): void;
  isOpen(): boolean;
  /** True while a dialog the panel does not own is up */
  setDialogsOpen(open: boolean): void;
  row(): HTMLElement | null;
  card(): HTMLElement | null;
}

/** Swallow a rejected promise: the engine already reports through its status */
function swallow(p: unknown): void {
  if (p instanceof Promise) void p.catch(() => undefined);
}

/** A decoded buffer, as far as the waveform reads it */
interface DecodedBufferLike {
  getChannelData(channel: number): Float32Array;
}

/** Channel 0 of a decoded buffer, when there is one */
function channelOf(buffer: unknown): Float32Array | null {
  const like = buffer as DecodedBufferLike | null | undefined;
  if (!like || typeof like.getChannelData !== "function") return null;
  return like.getChannelData(0);
}

/** An element by id, when it is one */
function byId(id: string): HTMLElement | null {
  const el = document.getElementById(id);
  return el instanceof HTMLElement ? el : null;
}

/** Insert `row` right after `anchor`, when the anchor has a parent */
function insertAfter(anchor: Element, row: HTMLElement): void {
  const host = anchor.parentNode;
  if (!host) return;
  try {
    host.insertBefore(row, anchor.nextSibling);
  } catch {
    /* a node without a parent throws */
  }
}

/** The settings state the patch kept in module closures */
interface SectionState {
  open: boolean;
  card: HTMLElement | null;
  list: HTMLElement | null;
  count: HTMLElement | null;
  sig: string | null;
  /** The server the `sig` was last computed against, so a switch invalidates it */
  server: string | null;
  nav: string;
}

/** Build the settings slice and wire it to the engine */
export function createSoundboardSettings(
  engine: SoundboardEngine,
  deps?: SoundboardSettingsDeps,
): SoundboardSettings {
  const glyph = deps?.glyph ?? SB_GLYPH;

  const sbSec: SectionState = {
    open: false,
    card: null,
    list: null,
    count: null,
    sig: null,
    server: null,
    nav: "",
  };

  let dragAid: string | null = null;
  let dialogOpen = false;
  let scratch: SoundboardClip | null = null;
  let wired = false;

  /** Whether the user may customise: `deps.rights` wins over the engine */
  function canManage(): boolean {
    const read = deps?.rights;
    return read ? !!read() : engine.rights();
  }

  function serverId(): string | null {
    return engine.serverId();
  }

  function status(msg: string): void {
    engine.status(msg);
  }

  function refresh(): void {
    swallow(engine.refresh());
  }

  function previewStop(): void {
    engine.previewStop();
  }

  /** The sidebar row, looked up by id so a rebuilt row is found */
  function tabRow(): HTMLElement | null {
    return byId("stoat-soundboard-tab");
  }

  function ensureStyle(): void {
    const el = document.getElementById(STYLE_ID);
    if (!el) {
      const fresh = document.createElement("style");
      fresh.id = STYLE_ID;
      fresh.textContent = CSS;
      document.head.appendChild(fresh);
      return;
    }
    if ((el.textContent ?? "").indexOf(SETTINGS_MARKER) !== -1) return;
    el.textContent = (el.textContent ?? "") + CSS;
  }

  function hideSiblings(cont: Element): void {
    const kids = Array.from(cont.children) as HTMLElement[];
    for (const kid of kids) {
      if (kid === sbSec.card) continue;
      kid.style.display = "none";
      kid.setAttribute("data-stoat-sb", "hidden");
    }
  }

  function unhideSiblings(cont: Element): void {
    const kids = Array.from(cont.children) as HTMLElement[];
    for (const kid of kids) {
      if (kid.getAttribute("data-stoat-sb") !== "hidden") continue;
      kid.style.display = "";
      kid.removeAttribute("data-stoat-sb");
    }
  }

  /** The sidebar row, inserted right after the Emojis nav item */
  function buildTabRow(after: Element): void {
    const row = document.createElement("div");
    row.id = "stoat-soundboard-tab";
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-selected", "false");
    row.style.cssText =
      "display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;cursor:pointer;user-select:none;";
    const icon = document.createElement("span");
    icon.className = "material-symbols-outlined";
    icon.textContent = "music_note";
    const label = document.createElement("span");
    label.textContent = "Soundboard";
    row.appendChild(icon);
    row.appendChild(label);
    row.addEventListener("click", (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      toggleSection();
    });
    row.addEventListener("keydown", (e: Event) => {
      const key = (e as KeyboardEvent).key;
      if (key !== "Enter" && key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      toggleSection();
    });
    insertAfter(after, row);
  }

  /** The card the row opens, with its count, list and upload label */
  function buildCard(): void {
    const card = document.createElement("div");
    card.id = "stoat-soundboard-settings";

    const head = document.createElement("div");
    head.className = "sb-set-head";
    const title = document.createElement("span");
    title.textContent = "Soundboard clips";
    sbSec.count = document.createElement("span");
    sbSec.count.className = "sb-set-count";
    head.appendChild(title);
    head.appendChild(sbSec.count);

    sbSec.list = document.createElement("div");
    sbSec.list.id = "stoat-soundboard-settings-list";

    const add = document.createElement("label");
    add.className = "sb-set-add";
    add.textContent = "Upload Sound";
    const fi = document.createElement("input");
    fi.type = "file";
    fi.accept = "audio/*";
    fi.addEventListener("change", () => {
      if (!fi.files || !fi.files[0]) return;
      const picked = fi.files[0];
      fi.value = "";
      uploadFile(picked);
    });
    add.appendChild(fi);

    card.appendChild(head);
    card.appendChild(sbSec.list);
    card.appendChild(add);
    sbSec.card = card;

    ensureStyle();
  }

  /** One table row: emoji, name, uploader and the three actions */
  function buildClipRow(clip: SoundboardClip): HTMLElement {
    const tr = document.createElement("tr");
    tr.setAttribute("data-stoat-sb-clip", clip.id);
    tr.draggable = true;

    const tdE = document.createElement("td");
    const em = document.createElement("span");
    em.className = "sb-set-emoji";
    em.textContent = clip.emoji || glyph;
    tdE.appendChild(em);

    const tdN = document.createElement("td");
    const nm = document.createElement("span");
    nm.className = "sb-set-name";
    nm.textContent = clip.label;
    nm.title = clip.label;
    nm.setAttribute("aria-label", clip.label);
    tdN.appendChild(nm);

    const tdB = document.createElement("td");
    const by = document.createElement("span");
    by.className = "sb-set-by";
    by.textContent = engine.byLabelOf(clip.by || "");
    by.title = engine.byTitleOf(clip.by || "");
    tdB.appendChild(by);

    const tdA = document.createElement("td");
    const acts = document.createElement("div");
    acts.className = "sb-set-actions";
    const eb = document.createElement("button");
    eb.type = "button";
    eb.className = "sb-set-edit";
    eb.textContent = "Edit";
    eb.addEventListener("click", () => {
      openClipEditor(clip);
    });
    const pb = document.createElement("button");
    pb.type = "button";
    pb.className = "sb-set-play";
    pb.textContent = "Preview";
    pb.setAttribute("aria-label", "Preview locally");
    pb.addEventListener("click", () => {
      engine.preview(clip);
    });
    const db = document.createElement("button");
    db.type = "button";
    db.className = "sb-set-remove";
    db.textContent = "Remove";
    db.addEventListener("click", () => {
      engine
        .remove(clip.id)
        .then(() => {
          status("Removed");
        })
        .catch(() => {
          status("Remove failed");
        });
    });
    acts.appendChild(eb);
    acts.appendChild(pb);
    acts.appendChild(db);
    tdA.appendChild(acts);

    tr.appendChild(tdE);
    tr.appendChild(tdN);
    tr.appendChild(tdB);
    tr.appendChild(tdA);

    tr.addEventListener("dragstart", (e: Event) => {
      dragAid = clip.id;
      const dt = (e as DragEvent).dataTransfer;
      if (dt) dt.setData("text/plain", clip.id);
      tr.classList.add("dragging");
    });
    tr.addEventListener("dragend", () => {
      dragAid = null;
      tr.classList.remove("dragging");
    });
    tr.addEventListener("dragover", (e: Event) => {
      e.preventDefault();
    });
    tr.addEventListener("drop", (e: Event) => {
      e.preventDefault();
      if (!dragAid || dragAid === clip.id) return;
      const listed = engine.reorderAids(
        engine.clips().map((c) => c.id),
        dragAid,
        clip.id,
      );
      dragAid = null;
      swallow(engine.order(listed));
    });

    return tr;
  }

  function renderCard(): void {
    if (!sbSec.card) return;
    const clips = engine.clips();
    const reg = engine.registry();
    const sid = serverId();
    if (sid !== sbSec.server) {
      // The engine's `clearServerState()` resets the panel's `sig` on a server
      // switch, but it cannot reach into this slice, so notice the switch here.
      sbSec.server = sid;
      sbSec.sig = null;
    }
    const n = reg ? reg.length : clips.length;
    if (sbSec.count) {
      sbSec.count.textContent = n + " used · " + (SB_MAX - n) + " available";
    }

    const sig = clips
      .map((c) =>
        [
          c.id,
          c.label,
          c.emoji,
          c.volume,
          c.by,
          c.playable,
          c.error,
          c.trim ? c.trim.start + "-" + c.trim.end : "",
          c.duration,
        ].join("~"),
      )
      .join("|");
    if (sig === sbSec.sig) return;
    sbSec.sig = sig;

    const list = sbSec.list;
    if (!list) return;
    list.textContent = "";

    if (!clips.length) {
      const hint = document.createElement("div");
      hint.className = "sb-hint";
      hint.textContent = serverId()
        ? "No audio clips yet"
        : "No server selected";
      list.appendChild(hint);
      return;
    }

    const table = document.createElement("table");
    table.className = "sb-set-table";
    const thead = document.createElement("thead");
    const hrow = document.createElement("tr");
    for (const t of ["Emoji", "Name", "Uploaded by", ""]) {
      const th = document.createElement("th");
      th.textContent = t;
      hrow.appendChild(th);
    }
    thead.appendChild(hrow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const clip of clips) tbody.appendChild(buildClipRow(clip));
    table.appendChild(tbody);

    list.appendChild(table);
  }

  /** The clip editor: a preview waveform, the fields, and the three buttons */
  function openClipEditor(clip: SoundboardClip): void {
    const old = byId("stoat-soundboard-editor");
    if (old) {
      const st = engine.previewState();
      if (scratch && st && st.clip === scratch) previewStop();
      if (old.parentNode) old.parentNode.removeChild(old);
    }

    const box = document.createElement("div");
    box.id = "stoat-soundboard-editor";
    box.style.cssText = DIALOG_CSS;

    const field = (labelText: string, input: HTMLElement): HTMLElement => {
      const f = document.createElement("label");
      f.style.cssText = "display:block;margin-top:6px;";
      const s = document.createElement("span");
      s.textContent = labelText;
      s.style.cssText = FIELD_LABEL_CSS;
      f.appendChild(s);
      f.appendChild(input);
      return f;
    };

    const labelEl = document.createElement("input");
    labelEl.id = "stoat-soundboard-editor-label";
    labelEl.type = "text";
    labelEl.value = clip.label;
    labelEl.style.cssText = EDITOR_INPUT_CSS;

    const emojiEl = document.createElement("input");
    emojiEl.id = "stoat-soundboard-editor-emoji";
    emojiEl.type = "text";
    emojiEl.value = clip.emoji || "";
    emojiEl.style.cssText = EDITOR_INPUT_CSS;

    const volumeEl = document.createElement("input");
    volumeEl.id = "stoat-soundboard-editor-volume";
    volumeEl.type = "range";
    volumeEl.min = "0";
    volumeEl.max = "2";
    volumeEl.step = "0.1";
    volumeEl.value = String(clip.volume != null ? clip.volume : 1);
    volumeEl.style.cssText = EDITOR_INPUT_CSS;

    const trimS = document.createElement("input");
    trimS.id = "stoat-soundboard-editor-trim-start";
    trimS.type = "number";
    trimS.step = "0.1";
    trimS.min = "0";
    trimS.style.cssText = EDITOR_INPUT_CSS;
    const trimE = document.createElement("input");
    trimE.id = "stoat-soundboard-editor-trim-end";
    trimE.type = "number";
    trimE.step = "0.1";
    trimE.min = "0";
    trimE.style.cssText = EDITOR_INPUT_CSS;
    if (clip.trim) {
      trimS.value = String(clip.trim.start);
      trimE.value = String(clip.trim.end);
    } else if (clip.duration != null) {
      trimS.value = "0";
      trimE.value = String(
        Math.round(Math.min(clip.duration, MAX_SECONDS) * 10) / 10,
      );
    }

    const waveCv = document.createElement("canvas");
    waveCv.className = "sb-edit-wave";
    waveCv.width = 276;
    waveCv.height = 56;

    function drawWave(): void {
      const c = waveCv.getContext("2d");
      if (!c) return;
      const W = waveCv.width;
      const H = waveCv.height;
      c.fillStyle = "rgba(147,143,153,.15)";
      c.fillRect(0, 0, W, H);
      const ch = channelOf(clip.buffer);
      if (ch) {
        const n = 48;
        const per = Math.max(1, Math.floor(ch.length / n));
        c.fillStyle = "rgba(208,188,255,.85)";
        for (let i = 0; i < n; i++) {
          let peak = 0;
          for (let j = 0; j < per; j++) {
            const v = Math.abs(ch[i * per + j] || 0);
            if (v > peak) peak = v;
          }
          const h = Math.max(1, Math.round(peak * (H - 6)));
          c.fillRect(
            Math.round(i * (W / n)) + 1,
            Math.round((H - h) / 2),
            Math.max(1, Math.round(W / n) - 2),
            h,
          );
        }
      }
      const dur = clip.duration;
      if (dur != null && dur > 0) {
        let s0 = parseFloat(trimS.value);
        let s1 = parseFloat(trimE.value);
        if (!isFinite(s0) || s0 < 0) s0 = clip.trim ? clip.trim.start : 0;
        if (!isFinite(s1) || s1 <= s0) {
          s1 = clip.trim ? clip.trim.end : Math.min(dur, MAX_SECONDS);
        }
        if (s1 > dur) s1 = dur;
        const x0 = Math.min(1, Math.max(0, s0 / dur)) * W;
        const x1 = Math.min(1, Math.max(0, s1 / dur)) * W;
        c.fillStyle = "rgba(28,27,31,.6)";
        if (x0 > 0) c.fillRect(0, 0, x0, H);
        if (x1 < W) c.fillRect(x1, 0, W - x1, H);
        c.fillStyle = "rgba(208,188,255,.9)";
        c.fillRect(Math.round(x0), 0, 1, H);
        c.fillRect(Math.round(x1), 0, 1, H);
      }
    }

    trimS.addEventListener("input", drawWave);
    trimE.addEventListener("input", drawWave);
    volumeEl.addEventListener("input", () => {
      let vol = parseFloat(volumeEl.value);
      if (isFinite(vol)) vol = Math.min(2, Math.max(0, vol));
      const st = engine.previewState();
      if (st && (st.clip === clip || st.clip === scratch) && st.gain) {
        engine.setPreviewVolume(vol);
      }
    });

    const msg = document.createElement("div");
    msg.id = "stoat-soundboard-editor-msg";
    msg.style.cssText =
      "min-height:14px;color:var(--md-sys-color-outline,#938f99);";

    const save = document.createElement("button");
    save.id = "stoat-soundboard-editor-save";
    save.type = "button";
    save.textContent = "Save";
    save.style.cssText = BUTTON_CSS;
    const cancel = document.createElement("button");
    cancel.id = "stoat-soundboard-editor-cancel";
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.style.cssText = BUTTON_CSS;
    const pvBtn = document.createElement("button");
    pvBtn.id = "stoat-soundboard-editor-preview";
    pvBtn.type = "button";
    pvBtn.textContent = "Preview";
    pvBtn.style.cssText =
      BUTTON_CSS + "display:block;width:100%;margin-top:6px;";

    pvBtn.addEventListener("click", () => {
      let tr: SoundboardTrim | null = null;
      const sv = parseFloat(trimS.value);
      const ev = parseFloat(trimE.value);
      if (
        isFinite(sv) &&
        isFinite(ev) &&
        sv >= 0 &&
        sv < ev &&
        ev - sv <= MAX_SECONDS + 0.05 &&
        (clip.duration == null || ev <= clip.duration + 0.05)
      ) {
        tr = { start: sv, end: ev };
      }
      let vol = parseFloat(volumeEl.value);
      if (!isFinite(vol)) vol = 1;
      vol = Math.min(2, Math.max(0, vol));
      const lbl = String(labelEl.value || "").trim() || clip.label;
      const emj = String(emojiEl.value || "").trim();
      scratch = {
        ...clip,
        id: clip.id + ":editor",
        trim: tr,
        volume: vol,
        label: lbl,
        emoji: emj || null,
        previewOnly: true,
        serverId: engine.serverId(),
      };
      engine.preview(scratch);
    });

    const btns = document.createElement("div");
    btns.style.cssText = "display:flex;gap:6px;margin-top:8px;";
    btns.appendChild(save);
    btns.appendChild(cancel);

    const trimWrap = document.createElement("div");
    trimWrap.style.cssText = "display:block;margin-top:6px;";
    const trimLbl = document.createElement("span");
    trimLbl.textContent = "Trim (s)";
    trimLbl.style.cssText = FIELD_LABEL_CSS;
    const trimRow = document.createElement("div");
    trimRow.style.cssText = "display:flex;align-items:center;gap:6px;";
    trimRow.appendChild(trimS);
    trimRow.appendChild(trimE);
    trimWrap.appendChild(trimLbl);
    trimWrap.appendChild(trimRow);

    box.appendChild(waveCv);
    box.appendChild(pvBtn);
    box.appendChild(field("Sound Name", labelEl));
    box.appendChild(field("Unicode Related Emoji", emojiEl));
    box.appendChild(field("Sound Volume", volumeEl));
    box.appendChild(trimWrap);
    box.appendChild(msg);
    box.appendChild(btns);
    document.body.appendChild(box);
    drawWave();

    function done(): void {
      scratch = null;
      previewStop();
      if (box.parentNode) box.parentNode.removeChild(box);
    }

    cancel.addEventListener("click", done);
    save.addEventListener("click", () => {
      const v = String(labelEl.value || "").trim();
      if (!v) {
        msg.textContent = "Name must not be empty";
        return;
      }
      let name = v;
      if (name.length > SB_LABEL_MAX) name = name.slice(0, SB_LABEL_MAX);
      const e2 = String(emojiEl.value || "");
      if (Array.from(e2).length > 8) {
        msg.textContent = "Emoji is longer than 8 characters";
        return;
      }
      const vol = parseFloat(volumeEl.value);
      if (!(vol >= 0) || vol > 2) {
        msg.textContent = "Volume must be between 0 and 2";
        return;
      }
      const sv = trimS.value.trim();
      const ev = trimE.value.trim();
      let tr: SoundboardTrim | null = null;
      if (sv || ev) {
        const s = parseFloat(sv);
        const e = parseFloat(ev);
        if (!(s >= 0)) {
          msg.textContent = "Start must be 0 or more";
          return;
        }
        if (!(s < e)) {
          msg.textContent = "End must be after start";
          return;
        }
        if (e - s > MAX_SECONDS + 0.05) {
          msg.textContent = "Region is longer than 30 s";
          return;
        }
        if (clip.duration != null && e > clip.duration + 0.05) {
          msg.textContent = "End is past the end of the clip";
          return;
        }
        tr = { start: s, end: e };
      }
      const fields: SoundboardClipFields = {
        label: name,
        emoji: e2 || null,
        volume: vol,
        trim: tr,
      };
      engine
        .patch(clip.id, fields)
        .then(() => {
          done();
          status("Clip saved");
          refresh();
        })
        .catch(() => {
          msg.textContent = "Save failed";
          status("Save failed");
        });
    });
  }

  function openSection(): void {
    const cont = document.querySelector(".settings_cont");
    if (!cont) return;
    sbSec.open = true;
    sbSec.nav = navSel();
    if (!sbSec.card) buildCard();
    const card = sbSec.card;
    if (card && !cont.contains(card)) cont.appendChild(card);
    hideSiblings(cont);
    const row = tabRow();
    if (row) row.classList.add("on");
    refresh();
    renderCard();
  }

  function closeSection(): void {
    previewStop();
    sbSec.open = false;
    const cont = document.querySelector(".settings_cont");
    if (cont) {
      if (sbSec.card && cont.contains(sbSec.card)) cont.removeChild(sbSec.card);
      unhideSiblings(cont);
    }
    const row = tabRow();
    if (row) row.classList.remove("on");
  }

  /** The nav item the settings sidebar currently shows */
  function navSel(): string {
    const side = document.querySelector(".settings_sidebar");
    if (!side) return "";
    const items = side.querySelectorAll("[aria-selected]");
    for (const item of Array.from(items)) {
      const sel = item.getAttribute("aria-selected");
      if (sel && sel !== "false") {
        return String(item.textContent || "").trim();
      }
    }
    return "";
  }

  function sectionSync(): void {
    const side = document.querySelector(".settings_sidebar");
    const cont = document.querySelector(".settings_cont");
    const rights = canManage();
    let emojis: Element | null = null;
    if (side) {
      const items = side.querySelectorAll("[aria-selected]");
      for (const item of Array.from(items)) {
        const t = (item.textContent || "").toLowerCase();
        if (t.indexOf("emoji") >= 0) {
          emojis = item;
          break;
        }
      }
    }
    const row = tabRow();
    if (!rights) {
      if (sbSec.open) closeSection();
      if (row && row.parentNode) row.parentNode.removeChild(row);
    } else if (emojis) {
      if (!row) buildTabRow(emojis);
      else if (row.parentNode !== emojis.parentNode) {
        // Move only when the row sits in the wrong container. Re-inserting on adjacency
        // instead would detach + re-attach the row on almost every sync whenever Solid
        // adds a sibling after Emojis — Playwright then never sees a stable element.
        insertAfter(emojis, row);
      }
    } else if (!sbSec.open && row && row.parentNode) {
      row.parentNode.removeChild(row);
    }
    if (!cont) {
      if (sbSec.open) closeSection();
      return;
    }
    if (sbSec.open) {
      if (!sbSec.card) buildCard();
      const card = sbSec.card;
      if (card && !cont.contains(card)) {
        cont.appendChild(card);
        hideSiblings(cont);
      }
      const nav = navSel();
      if (nav && sbSec.nav && nav !== sbSec.nav) closeSection();
      sbSec.nav = nav;
    } else if (sbSec.card && cont.contains(sbSec.card)) {
      closeSection();
    }
  }

  function toggleSection(): void {
    if (sbSec.open) closeSection();
    else openSection();
  }

  /** Confirm the proposed sound name before decoding */
  function askUploadConfirm(file: SoundboardUploadFile): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const box = document.createElement("div");
      box.id = "stoat-soundboard-confirm";
      box.style.cssText = DIALOG_CSS;

      const head = document.createElement("div");
      head.style.cssText = "margin-bottom:8px;";
      head.textContent =
        "Upload “" + file.name + "” as “" + sbLabelOf(file.name) + "”?";
      box.appendChild(head);

      const row = document.createElement("div");
      row.style.cssText = ROW_CSS;
      const ok = document.createElement("button");
      ok.id = "stoat-soundboard-confirm-ok";
      ok.type = "button";
      ok.textContent = "Confirm";
      ok.style.cssText = BUTTON_CSS;
      const cancel = document.createElement("button");
      cancel.id = "stoat-soundboard-confirm-cancel";
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.style.cssText = BUTTON_CSS;
      row.appendChild(ok);
      row.appendChild(cancel);
      box.appendChild(row);

      dialogOpen = true;
      deps?.panel?.setDialogsOpen(true);
      (document.querySelector(".settings_cont") || document.body).appendChild(
        box,
      );

      const onClick = (e: Event): void => {
        const t = e.target instanceof Node ? e.target : null;
        if (t && box.contains(t)) return;
        e.stopPropagation();
        e.preventDefault();
        done(false);
      };
      const onKey = (e: Event): void => {
        if ((e as KeyboardEvent).key !== "Escape") return;
        e.stopPropagation();
        e.preventDefault();
        done(false);
      };
      function done(v: boolean): void {
        dialogOpen = false;
        deps?.panel?.setDialogsOpen(false);
        document.removeEventListener("click", onClick, true);
        document.removeEventListener("keydown", onKey, true);
        if (box.parentNode) box.parentNode.removeChild(box);
        resolve(v);
      }
      // capture on document so an outside click or Escape cancels the dialog before the
      // settings modal's own handlers see them — the settings behind it stay open
      document.addEventListener("click", onClick, true);
      document.addEventListener("keydown", onKey, true);
      ok.addEventListener("click", () => {
        done(true);
      });
      cancel.addEventListener("click", () => {
        done(false);
      });
    });
  }

  /** Pick a region when the file is longer than 30 s */
  function askTrim(
    duration: number,
    file: SoundboardUploadFile,
  ): Promise<SoundboardTrim | null> {
    return new Promise<SoundboardTrim | null>((resolve) => {
      const box = document.createElement("div");
      box.id = "stoat-soundboard-trim";
      box.style.cssText = DIALOG_CSS;

      const head = document.createElement("div");
      head.style.cssText = "margin-bottom:8px;";
      head.textContent =
        file.name +
        " is " +
        duration.toFixed(1) +
        " s — pick a region (max 30 s)";
      box.appendChild(head);

      const row = document.createElement("div");
      row.style.cssText = ROW_CSS;
      const ts = document.createElement("input");
      ts.id = "stoat-soundboard-trim-start";
      ts.type = "number";
      ts.step = "0.1";
      ts.min = "0";
      ts.value = "0";
      ts.style.cssText = TRIM_INPUT_CSS;
      const te = document.createElement("input");
      te.id = "stoat-soundboard-trim-end";
      te.type = "number";
      te.step = "0.1";
      te.min = "0";
      te.value = String(Math.round(Math.min(duration, MAX_SECONDS) * 10) / 10);
      te.style.cssText = TRIM_INPUT_CSS;
      const commit = document.createElement("button");
      commit.id = "stoat-soundboard-trim-commit";
      commit.type = "button";
      commit.textContent = "Upload region";
      commit.style.cssText = BUTTON_CSS;
      const cancel = document.createElement("button");
      cancel.id = "stoat-soundboard-trim-cancel";
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.style.cssText = BUTTON_CSS;
      const msg = document.createElement("div");
      msg.style.cssText =
        "width:100%;min-height:14px;color:var(--md-sys-color-outline,#938f99);";
      row.appendChild(ts);
      row.appendChild(te);
      row.appendChild(commit);
      row.appendChild(cancel);
      row.appendChild(msg);
      box.appendChild(row);

      dialogOpen = true;
      deps?.panel?.setDialogsOpen(true);
      (document.querySelector(".settings_cont") || document.body).appendChild(
        box,
      );

      function done(r: SoundboardTrim | null): void {
        dialogOpen = false;
        deps?.panel?.setDialogsOpen(false);
        if (box.parentNode) box.parentNode.removeChild(box);
        resolve(r);
      }
      cancel.addEventListener("click", () => {
        done(null);
      });
      commit.addEventListener("click", () => {
        const s = parseFloat(ts.value);
        const e = parseFloat(te.value);
        if (!(s >= 0)) {
          msg.textContent = "Start must be 0 or more";
          return;
        }
        if (!(s < e)) {
          msg.textContent = "End must be after start";
          return;
        }
        if (e - s > MAX_SECONDS + 0.05) {
          msg.textContent = "Region is longer than 30 s";
          return;
        }
        if (e > duration + 0.05) {
          msg.textContent = "End is past the end of the file";
          return;
        }
        done({ start: s, end: e });
      });
    });
  }

  function uploadFile(file: SoundboardUploadFile): void {
    const hooks: SoundboardUploadHooks = {
      confirm: (f) => askUploadConfirm(f),
      // the hook only sees the duration, so the file travels with the closure
      askTrim: (duration) => askTrim(duration, file),
    };
    const fn = deps?.uploadFile;
    swallow(fn ? fn(file) : engine.upload(file, hooks));
  }

  const onDocClick = (e: Event): void => {
    if (dialogOpen || deps?.isDialogOpen?.()) return;
    const t = e.target instanceof Node ? e.target : null;
    const row = tabRow();
    if (row && t && row.contains(t)) return; // the row's own handler toggles; don't toggle twice
    if (!sbSec.open) return;
    if (sbSec.card && t && sbSec.card.contains(t)) return;
    const ed = byId("stoat-soundboard-editor");
    if (ed && t && ed.contains(t)) return;
    const confirmBox = byId("stoat-soundboard-confirm");
    const trimBox = byId("stoat-soundboard-trim");
    if (confirmBox && t && confirmBox.contains(t)) return;
    if (trimBox && t && trimBox.contains(t)) return;
    closeSection();
  };

  function wire(): void {
    if (wired) return;
    wired = true;
    document.addEventListener("click", onDocClick, true);
  }

  function unwire(): void {
    if (!wired) return;
    wired = false;
    document.removeEventListener("click", onDocClick, true);
  }

  function dispose(): void {
    unwire();
    const st = engine.previewState();
    if (scratch && st && st.clip === scratch) previewStop();
    scratch = null;
    if (sbSec.open) closeSection();
    const row = tabRow();
    if (row && row.parentNode) row.parentNode.removeChild(row);
    sbSec.card = null;
    sbSec.list = null;
    sbSec.count = null;
    sbSec.sig = null;
    sbSec.server = null;
    sbSec.nav = "";
    dragAid = null;
    dialogOpen = false;
    deps?.panel?.setDialogsOpen(false);
  }

  wire();

  return {
    sectionSync,
    openSection,
    closeSection,
    toggleSection,
    render: () => {
      renderCard();
      deps?.onRender?.();
    },
    renderCard,
    openClipEditor,
    askUploadConfirm,
    askTrim,
    uploadFile,
    start: wire,
    dispose,
    isOpen: () => sbSec.open,
    setDialogsOpen: (open: boolean) => {
      dialogOpen = open;
      deps?.panel?.setDialogsOpen(open);
    },
    row: () => tabRow(),
    card: () => sbSec.card,
  };
}
