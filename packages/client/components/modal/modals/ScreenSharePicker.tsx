import { Trans, useLingui } from "@lingui/solid/macro";
import { createFormControl, createFormGroup } from "solid-forms";

import { useState } from "@revolt/state";
import { ScreenShareQualityName } from "@revolt/state/stores/Voice";
import { Avatar, Column, Dialog, DialogProps, Form2, Ripple } from "@revolt/ui";
import {
  type ScreenShareSource,
  type ScreenShareThumbnailBatch,
  screenShareSourceAudio,
} from "@stoat/lib/screenShare";

import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { styled } from "styled-system/jsx";
import { Modals } from "../types";

export function ScreenSharePickerModal(
  props: DialogProps & Modals & { type: "screen_share_picker" },
) {
  const { voice } = useState();
  const { t } = useLingui();

  window.__stoatPickerSources = props.sources;

  // The native thumbnail bridge exists and the payload carries a request
  // epoch: replace the stock VirtualSelect modal with the card grid picker.
  // openThumbnailPicker returns null when the bridge throws mid-build, and
  // the stock dialog renders instead.
  if (
    typeof window.native?.onScreenPickerThumbnails === "function" &&
    props.sources[0]?.requestId &&
    openThumbnailPicker(
      props.sources,
      props.qualities as { name: ScreenShareQualityName; fullName: string }[],
      props.callback,
      props.onClose,
      voice,
    )
  )
    return <span style={{ display: "none" }} />;

  // A superseding request can fall back to stock — no request epoch, or a shell
  // without the bridge — and the stock dialog registers no entry of its own:
  // retire the live custom picker first, so a superseded card grid is never left
  // live behind the stock modal. Idempotent through the settled flag, a no-op on
  // the builder-throws path (its half-built entry is already retired), and never
  // reached on the custom path, which retires inside the builder.
  if (latestPickerEntry) retirePickerEntry(latestPickerEntry);

  const group = createFormGroup({
    qualityName: createFormControl<ScreenShareQualityName>(
      voice.screenShareQuality || "low",
    ),
    audio: createFormControl(voice.screenShareAudio),
    idx: createFormControl([0], { required: true }),
  });

  async function onSubmit() {
    const idx = group.controls.idx.value[0];
    // The quality choice applies whether or not the picker is remembered
    voice.screenShareQuality = group.controls.qualityName.value;
    props.callback(
      idx,
      group.controls.qualityName.value,
      screenShareSourceAudio(
        props.sources.find((source) => source.idx === idx),
        group.controls.audio.value,
      ),
    );
    props.onClose();
  }

  const submit = Form2.useSubmitHandler(group, onSubmit);

  const sources = createMemo(() =>
    props.sources.map((source) => {
      return { item: source, value: source.idx };
    }),
  );

  return (
    <Dialog
      minWidth={420}
      show={props.show}
      onClose={() => {
        props.onCancel();
        props.onClose();
      }}
      title={t`Pick a Screen to Share`}
      actions={[
        { text: <Trans>Cancel</Trans> },
        {
          text: <Trans>Go</Trans>,
          onClick: () => {
            onSubmit();
            return false;
          },
        },
      ]}
    >
      <form onSubmit={submit}>
        <Column>
          <Form2.VirtualSelect
            control={group.controls.idx}
            items={sources()}
            selectHeight="max(30vh, 200px)"
            isMaxHeight={true}
            itemHeight={60}
          >
            {(val, selected) => (
              <Item selected={selected}>
                <Ripple />
                <Avatar
                  src={val.image}
                  fallback={val.name}
                  size={36}
                  shape="rounded-square"
                />
                <span>{val.name}</span>
              </Item>
            )}
          </Form2.VirtualSelect>
          <Form2.ButtonGroup
            control={group.controls.qualityName}
            buttonDefinitions={props.qualities.map((quality) => {
              return {
                children: quality.fullName,
                value: quality.name,
              };
            })}
          />
          <Form2.Checkbox control={group.controls.audio}>
            <Trans>Share audio</Trans>
          </Form2.Checkbox>
        </Column>
      </form>
    </Dialog>
  );
}

const Item = styled("div", {
  base: {
    height: "60px",
    display: "flex",
    position: "relative",
    alignItems: "center",
    gap: "var(--gap-md)",
    padding: "var(--gap-md)",
    borderRadius: "var(--borderRadius-sm)",
  },
  variants: {
    selected: {
      true: {
        color: "var(--md-sys-color-on-primary)",
        background: "var(--md-sys-color-primary)",
      },
    },
  },
});

/**
 * One open picker: the request epoch its thumbnails belong to, the settled
 * flag that makes retirement idempotent, the cleanup that releases the resize
 * listener and the bridge subscription, the Escape listener and the overlay
 * the card grid lives in
 */
type PickerEntry = {
  requestId: string | number;
  settled: boolean;
  cleanup: () => void;
  onKey: (event: KeyboardEvent) => void;
  overlay: HTMLElement;
};

/**
 * The picker whose thumbnails are live; batches from an older request are
 * dropped by requestId
 */
let latestPickerEntry: PickerEntry | null = null;

/**
 * The one retirement path, idempotent through the settled flag: entry settled,
 * cleanup (resize listener + bridge subscription) released, keydown listener
 * off, overlay detached. finish() (submit/cancel), a superseding open(), the
 * modal's stock fallback and the component unmount share it, so a retired entry
 * can no longer submit, cancel, or mutate the live request. Retirement never
 * cancels: no screenPickerCallback, no onClose — the shell owns the request
 * epoch, so the superseded request is cancelled shell-side.
 */
function retirePickerEntry(entry: PickerEntry) {
  if (entry.settled) return;
  entry.settled = true;
  try {
    entry.cleanup();
  } catch {
    // Best-effort teardown: a throwing cleanup must not strand the entry.
  }
  if (latestPickerEntry === entry) latestPickerEntry = null;
  try {
    document.removeEventListener("keydown", entry.onKey);
  } catch {
    // Defensive: a throw here must not skip the overlay removal below.
  }
  try {
    entry.overlay.remove();
  } catch {
    // Defensive: remove() on a detached node is a no-op.
  }
}

/**
 * The voice store slice the picker reads and writes: the remembered quality
 * and the audio checkbox default
 */
type PickerVoice = {
  screenShareQuality: ScreenShareQualityName | undefined;
  screenShareAudio: boolean;
};

// Scoped dialog styling: resets default UA button/input chrome and adds the
// hover/active/focus-visible/checkbox states that inline styles cannot express.
const PICKER_CSS = [
  ".stoat-picker, .stoat-picker * { box-sizing: border-box; }",
  ".stoat-picker { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; font-size: 13px; line-height: 1.35; color: #f2f3f5; }",
  ".stoat-picker button, .stoat-picker input { font: inherit; color: inherit; }",
  ".stoat-picker button { appearance: none; -webkit-appearance: none; margin: 0; cursor: pointer; }",
  ".stoat-picker button:disabled { cursor: not-allowed; }",
  ".stoat-picker .sp-close { background: transparent; }",
  ".stoat-picker .sp-close:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }",
  ".stoat-picker .sp-close:active { transform: scale(0.94); }",
  ".stoat-picker .sp-tab:hover, .stoat-picker .sp-chip:hover, .stoat-picker .sp-card:hover, .stoat-picker .sp-btn:hover:not(:disabled) { filter: brightness(1.12); }",
  ".stoat-picker .sp-tab:active, .stoat-picker .sp-chip:active, .stoat-picker .sp-btn:active:not(:disabled) { transform: translateY(1px); }",
  ".stoat-picker .sp-tab:focus-visible, .stoat-picker .sp-close:focus-visible, .stoat-picker .sp-chip:focus-visible, .stoat-picker .sp-card:focus-visible, .stoat-picker .sp-btn:focus-visible, .stoat-picker .sp-audio:focus-within { outline: 2px solid #5865f2; outline-offset: 2px; }",
  ".stoat-picker .sp-audio { user-select: none; }",
  ".stoat-picker .sp-checkbox { appearance: none; -webkit-appearance: none; width: 16px; height: 16px; margin: 0; border: 2px solid #4e5058; border-radius: 4px; background-color: #1e1f22; background-position: center; background-repeat: no-repeat; background-size: 12px 12px; cursor: pointer; transition: background-color 0.12s ease, border-color 0.12s ease; }",
  ".stoat-picker .sp-checkbox:hover { border-color: #6d6f78; }",
  '.stoat-picker .sp-checkbox:checked { background-color: #5865f2; border-color: #5865f2; background-image: url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 16 16%27%3E%3Cpath fill=%27%23ffffff%27 d=%27M6.2 11.4 3.4 8.6l1.1-1.1 1.7 1.7 4.2-4.2 1.1 1.1z%27/%3E%3C/svg%3E"); }',
  ".stoat-picker .sp-checkbox:disabled { opacity: 0.45; cursor: not-allowed; }",
  ".stoat-picker .sp-checkbox:focus-visible { outline: 2px solid #5865f2; outline-offset: 2px; }",
].join("\n");

const setStyle = (node: HTMLElement, styles: Record<string, string>) => {
  try {
    for (const k in styles) {
      // setProperty takes CSS names, not CSSOM's camelCase property names.
      const property = k.startsWith("--")
        ? k
        : k.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
      node.style.setProperty(property, styles[k]);
    }
  } catch {
    // Best-effort styling: a throw leaves the remaining properties unapplied.
  }
  return node;
};

/**
 * Build the card grid picker over document.body. Returns the live entry, or
 * null when the bridge threw mid-build — the caller then renders the stock
 * dialog instead.
 */
function openThumbnailPicker(
  sources: ScreenShareSource[],
  qualities: { name: ScreenShareQualityName; fullName: string }[],
  callback: (
    idx: number,
    qualityName: ScreenShareQualityName,
    audio: boolean,
  ) => void,
  onClose: () => void,
  voice: PickerVoice,
): PickerEntry | null {
  // Every custom open supersedes the previous entry here, before it builds. An
  // open that falls back to stock never reaches this function — the modal
  // retires the superseded entry before the stock dialog instead.
  if (latestPickerEntry) retirePickerEntry(latestPickerEntry);

  const nat = window.native!;
  let onKey: ((event: KeyboardEvent) => void) | null = null;
  let onResize: (() => void) | null = null;
  const entry: PickerEntry = {
    requestId: sources[0]!.requestId!,
    settled: false,
    cleanup: () => {},
    onKey: null as unknown as (event: KeyboardEvent) => void,
    overlay: null as unknown as HTMLElement,
  };
  latestPickerEntry = entry;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K) =>
    document.createElement(tag);

  let overlay: HTMLElement | undefined;
  try {
    const pickerQualities = qualities.length
      ? qualities
      : [{ name: "low" as const, fullName: "Low" }];

    const firstApp = sources.findIndex((source) => !source.isFullScreen);
    const initialIdx = firstApp === -1 ? 0 : firstApp;
    const initialQuality =
      voice.screenShareQuality &&
      pickerQualities.some((q) => q.name === voice.screenShareQuality)
        ? voice.screenShareQuality
        : "low";

    const cards: {
      button: HTMLButtonElement;
      source: ScreenShareSource;
      idx: number;
    }[] = [];
    const thumbs = new Map<
      string,
      { img: HTMLImageElement; glyph: HTMLSpanElement }
    >();

    overlay = el("div");
    entry.overlay = overlay;
    setStyle(overlay, {
      position: "fixed",
      inset: "0",
      zIndex: "1300",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "8px",
      background: "rgba(0, 0, 0, 0.6)",
      backdropFilter: "blur(2px)",
    });
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) cancel();
    });

    const dialog = el("div");
    dialog.className = "stoat-picker";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Screen share");
    setStyle(dialog, {
      width: "min(960px, calc(100vw - 16px))",
      maxHeight: "calc(100vh - 32px)",
      display: "flex",
      flexDirection: "column",
      overflow: "hidden",
      background: "#313338",
      border: "1px solid #3f4147",
      borderRadius: "12px",
      color: "#f2f3f5",
      boxShadow: "0 18px 48px rgba(0, 0, 0, 0.55)",
      fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
      fontSize: "13px",
      lineHeight: "1.35",
    });
    const styleEl = el("style");
    styleEl.setAttribute("id", "stoat-screenpicker-style");
    styleEl.textContent = PICKER_CSS;
    dialog.appendChild(styleEl);
    overlay.appendChild(dialog);

    const header = el("div");
    header.className = "sp-header";
    setStyle(header, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "12px",
      padding: "14px 16px",
      borderBottom: "1px solid #3f4147",
    });
    const title = el("span");
    title.className = "sp-title";
    title.textContent = "Screen share";
    setStyle(title, {
      fontSize: "16px",
      fontWeight: "600",
      lineHeight: "1.3",
      color: "#f2f3f5",
    });
    const closeBtn = el("button");
    closeBtn.type = "button";
    closeBtn.textContent = "✕";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.className = "sp-close";
    setStyle(closeBtn, {
      width: "30px",
      height: "30px",
      padding: "0",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      border: "none",
      borderRadius: "8px",
      color: "#b5bac1",
      fontSize: "15px",
      lineHeight: "1",
      cursor: "pointer",
    });
    closeBtn.addEventListener("click", () => cancel());
    header.appendChild(title);
    header.appendChild(closeBtn);
    dialog.appendChild(header);

    const tabbar = el("div");
    tabbar.className = "sp-tabs";
    setStyle(tabbar, {
      display: "flex",
      gap: "6px",
      padding: "12px 16px 0",
      flexWrap: "wrap",
    });
    const tabApps = el("button");
    tabApps.type = "button";
    tabApps.textContent = "Applications";
    tabApps.setAttribute("data-tab", "apps");
    tabApps.className = "sp-tab";
    tabApps.addEventListener("click", () => setTab("apps"));
    const tabScreens = el("button");
    tabScreens.type = "button";
    tabScreens.textContent = "Entire Screen";
    tabScreens.setAttribute("data-tab", "screens");
    tabScreens.className = "sp-tab";
    tabScreens.addEventListener("click", () => setTab("screens"));
    tabbar.appendChild(tabApps);
    tabbar.appendChild(tabScreens);
    dialog.appendChild(tabbar);

    const body = el("div");
    setStyle(body, { overflowY: "auto", flex: "1 1 auto", minHeight: "0" });
    dialog.appendChild(body);

    const grid = el("div");
    grid.className = "sp-grid";
    setStyle(grid, { display: "grid" });
    const applyGrid = () => {
      const wide = (window.innerWidth || 0) >= 600;
      grid.style.gridTemplateColumns = wide
        ? "repeat(2, minmax(0, 1fr))"
        : "repeat(1, minmax(0, 1fr))";
    };
    applyGrid();
    onResize = () => applyGrid();
    window.addEventListener("resize", onResize);
    entry.cleanup = () => {
      try {
        if (onResize) window.removeEventListener("resize", onResize);
      } catch {
        // Defensive: the listener may already be gone.
      }
    };
    setStyle(grid, { gap: "12px", padding: "16px" });
    body.appendChild(grid);

    const emptyApps = el("div");
    emptyApps.className = "sp-empty";
    emptyApps.textContent = "No applications to share.";
    setStyle(emptyApps, {
      display: "none",
      padding: "28px 16px",
      color: "#b5bac1",
      textAlign: "center",
    });
    body.appendChild(emptyApps);
    const emptyScreens = el("div");
    emptyScreens.className = "sp-empty";
    emptyScreens.textContent = "No screens found.";
    setStyle(emptyScreens, {
      display: "none",
      padding: "28px 16px",
      color: "#b5bac1",
      textAlign: "center",
    });
    body.appendChild(emptyScreens);

    for (let i = 0; i < sources.length; i += 1) {
      const source = sources[i];
      const card = el("button");
      card.type = "button";
      card.setAttribute("data-idx", String(i));
      card.setAttribute("data-selected", i === initialIdx ? "true" : "");
      card.className = "sp-card";
      setStyle(card, {
        textAlign: "left",
        padding: "10px",
        border: "1px solid " + (i === initialIdx ? "#5865f2" : "#3f4147"),
        borderRadius: "10px",
        cursor: "pointer",
        background: i === initialIdx ? "#353b63" : "#2b2d31",
        color: "#f2f3f5",
        display: "block",
        width: "100%",
        transition: "background-color 0.12s ease, border-color 0.12s ease",
      });

      const preview = el("div");
      preview.className = "sp-preview";
      setStyle(preview, {
        aspectRatio: "16 / 9",
        position: "relative",
        overflow: "hidden",
        borderRadius: "6px",
        background: "#1e1f22",
        border: "1px solid rgba(255, 255, 255, 0.06)",
      });
      const img = el("img");
      img.alt = "";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = "contain";
      img.style.display = source.image ? "" : "none";
      if (source.image) img.setAttribute("src", source.image);
      const glyph = el("span");
      glyph.className = "sp-glyph";
      glyph.textContent = source.isFullScreen ? "🖥" : "🗗";
      setStyle(glyph, {
        position: "absolute",
        inset: "0",
        display: source.image ? "none" : "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: "28px",
        opacity: "0.85",
      });
      preview.appendChild(img);
      preview.appendChild(glyph);

      const name = el("span");
      name.className = "sp-name";
      name.textContent = source.name || "Source " + i;
      setStyle(name, {
        display: "block",
        marginTop: "8px",
        fontSize: "13px",
        fontWeight: "500",
        color: "#f2f3f5",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
      });
      const badge = el("span");
      badge.className = "sp-badge";
      badge.textContent = source.isFullScreen ? "Screen" : "Window";
      setStyle(badge, {
        display: "block",
        marginTop: "2px",
        fontSize: "11px",
        fontWeight: "500",
        color: "#b5bac1",
      });

      card.appendChild(preview);
      card.appendChild(name);
      card.appendChild(badge);
      card.addEventListener("click", () => setIdx(i));
      grid.appendChild(card);
      cards.push({ button: card, source, idx: i });
      thumbs.set(`${source.id}\n${source.name}\n${source.isFullScreen}`, {
        img,
        glyph,
      });
    }

    const controls = el("div");
    controls.className = "sp-footer";
    setStyle(controls, {
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: "12px",
      padding: "12px 16px",
      borderTop: "1px solid #3f4147",
      background: "#2b2d31",
    });
    dialog.appendChild(controls);

    const qualityGroup = el("div");
    qualityGroup.className = "sp-quality";
    setStyle(qualityGroup, {
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: "6px",
      minWidth: "0",
    });
    controls.appendChild(qualityGroup);

    const styleChip = (chip: HTMLButtonElement, on: boolean) =>
      setStyle(chip, {
        padding: "6px 12px",
        borderRadius: "999px",
        border: "1px solid " + (on ? "#5865f2" : "#3f4147"),
        background: on ? "#5865f2" : "#2b2d31",
        color: on ? "#ffffff" : "#dbdee1",
        font: "600 13px/1.2 system-ui, sans-serif",
        cursor: "pointer",
        whiteSpace: "nowrap",
        transition:
          "background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease",
      });
    const chips: HTMLButtonElement[] = [];
    for (const q of pickerQualities) {
      const chip = el("button");
      chip.type = "button";
      chip.setAttribute("data-quality", q.name);
      chip.className = "sp-chip";
      chip.textContent = q.fullName || q.name;
      chip.addEventListener("click", () => setQuality(q.name));
      chips.push(chip);
      qualityGroup.appendChild(chip);
    }

    const actions = el("div");
    actions.className = "sp-actions";
    setStyle(actions, {
      display: "flex",
      alignItems: "center",
      gap: "10px",
      marginLeft: "auto",
      flexWrap: "wrap",
    });
    controls.appendChild(actions);

    const audioLabel = el("label");
    audioLabel.className = "sp-audio";
    setStyle(audioLabel, {
      display: "inline-flex",
      alignItems: "center",
      gap: "7px",
      cursor: "pointer",
      color: "#dbdee1",
      fontSize: "13px",
      padding: "0 4px",
      userSelect: "none",
    });
    const audioBox = el("input");
    audioBox.type = "checkbox";
    audioBox.checked = Boolean(voice.screenShareAudio);
    audioBox.className = "sp-checkbox";
    setStyle(audioBox, {
      width: "16px",
      height: "16px",
      flex: "0 0 auto",
      appearance: "none",
      webkitAppearance: "none",
      cursor: "pointer",
    });
    audioLabel.appendChild(audioBox);
    const audioText = el("span");
    audioText.textContent = "Share sound";
    audioLabel.appendChild(audioText);
    actions.appendChild(audioLabel);

    const cancelBtn = el("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancel";
    cancelBtn.className = "sp-btn sp-btn-secondary";
    setStyle(cancelBtn, {
      height: "34px",
      padding: "0 14px",
      borderRadius: "8px",
      border: "1px solid #3f4147",
      background: "#2b2d31",
      color: "#dbdee1",
      font: "600 13px/1 system-ui, sans-serif",
      cursor: "pointer",
      whiteSpace: "nowrap",
    });
    cancelBtn.addEventListener("click", () => cancel());
    const shareBtn = el("button");
    shareBtn.type = "button";
    shareBtn.textContent = "Share";
    shareBtn.className = "sp-btn sp-btn-primary";
    setStyle(shareBtn, {
      height: "34px",
      padding: "0 16px",
      borderRadius: "8px",
      border: "1px solid #5865f2",
      background: "#5865f2",
      color: "#ffffff",
      font: "600 13px/1 system-ui, sans-serif",
      cursor: "pointer",
      whiteSpace: "nowrap",
    });
    shareBtn.addEventListener("click", () => submit());
    actions.appendChild(cancelBtn);
    actions.appendChild(shareBtn);

    const paintShareBtn = () => {
      if (shareBtn.disabled) {
        setStyle(shareBtn, {
          background: "#4e5058",
          border: "1px solid #4e5058",
          color: "#a3a6aa",
          cursor: "not-allowed",
          opacity: "0.7",
        });
      } else {
        setStyle(shareBtn, {
          background: "#5865f2",
          border: "1px solid #5865f2",
          color: "#ffffff",
          cursor: "pointer",
          opacity: "1",
        });
      }
    };
    const syncAudio = () => {
      const source = sources[idx()];
      const disabled = source?.audio === "none";
      audioBox.disabled = disabled;
      setStyle(audioLabel, {
        opacity: disabled ? "0.55" : "1",
        cursor: disabled ? "not-allowed" : "pointer",
      });
    };

    const [tab, setTab] = createSignal<"apps" | "screens">("apps");
    const [idx, setIdx] = createSignal(initialIdx);
    const [quality, setQuality] = createSignal(initialQuality);

    const isVisible = (c: (typeof cards)[number]) =>
      tab() === "apps" ? !c.source.isFullScreen : c.source.isFullScreen;

    createEffect(() => {
      // paintSelection: card data-selected + bg/border follow idx()
      for (const c of cards) {
        const on = c.idx === idx();
        c.button.setAttribute("data-selected", on ? "true" : "");
        setStyle(c.button, {
          background: on ? "#353b63" : "#2b2d31",
          border: "1px solid " + (on ? "#5865f2" : "#3f4147"),
        });
      }
      syncAudio();
    });

    createEffect(() => {
      // Tab paint + filtering: hide non-matching cards, count visible, empty
      // states, Share disabled on an empty tab, and move the selection to the
      // first visible card when the current one is hidden (setIdx inside the
      // effect converges — the next run sees a visible selection)
      const isApps = tab() === "apps";
      tabApps.setAttribute("data-selected", isApps ? "true" : "");
      tabScreens.setAttribute("data-selected", isApps ? "" : "true");
      setStyle(tabApps, {
        padding: "7px 12px",
        border: "1px solid " + (isApps ? "#5865f2" : "#3f4147"),
        borderRadius: "8px",
        background: isApps ? "#5865f2" : "#2b2d31",
        color: isApps ? "#ffffff" : "#b5bac1",
        fontWeight: isApps ? "600" : "500",
        fontSize: "13px",
        lineHeight: "1.2",
        cursor: "pointer",
        whiteSpace: "nowrap",
      });
      setStyle(tabScreens, {
        padding: "7px 12px",
        border: "1px solid " + (isApps ? "#3f4147" : "#5865f2"),
        borderRadius: "8px",
        background: isApps ? "#2b2d31" : "#5865f2",
        color: isApps ? "#b5bac1" : "#ffffff",
        fontWeight: isApps ? "500" : "600",
        fontSize: "13px",
        lineHeight: "1.2",
        cursor: "pointer",
        whiteSpace: "nowrap",
      });

      let visible = 0;
      for (const c of cards) {
        const on = isApps ? !c.source.isFullScreen : c.source.isFullScreen;
        c.button.style.display = on ? "" : "none";
        if (on) visible += 1;
      }
      emptyApps.style.display = isApps && visible === 0 ? "" : "none";
      emptyScreens.style.display = !isApps && visible === 0 ? "" : "none";
      shareBtn.disabled = visible === 0;
      paintShareBtn();

      const selected = cards.find((c) => c.idx === idx());
      if (!selected || !isVisible(selected)) {
        const first = cards.find(isVisible);
        setIdx(first ? first.idx : -1);
        if (first) {
          try {
            first.button.focus();
          } catch {
            // Defensive: focus() can throw when the button is detached.
          }
        }
      }
    });

    createEffect(() => {
      // Quality chips follow quality()
      const name = quality();
      for (const chip of chips) {
        const on = chip.getAttribute("data-quality") === name;
        chip.setAttribute("data-selected", on ? "true" : "");
        styleChip(chip, on);
      }
    });

    const finish = () => retirePickerEntry(entry);

    const submit = () => {
      if (entry.settled) return;
      // Share is disabled on an empty tab; this guard keeps a screen from
      // riding along from the Applications tab (selection is always a visible
      // card).
      const current = idx();
      const selected = cards.find((c) => c.idx === current);
      if (current < 0 || !selected || !isVisible(selected)) return;
      const source = sources[current];
      const qualityName = quality();
      const audio = screenShareSourceAudio(source, audioBox.checked);
      voice.screenShareQuality = qualityName;
      window.__stoatPickerSources = sources;
      try {
        window.__stoatShareRemember?.(source, qualityName, audio);
      } catch {
        // The remember hook is optional and best-effort — a throw must not
        // block the share.
      }
      try {
        callback(current, qualityName, audio);
        onClose();
      } finally {
        finish();
      }
    };

    const cancel = () => {
      if (entry.settled) return;
      window.__stoatPickerCancelledAt = Date.now();
      try {
        try {
          window.native?.screenPickerCallback(-1, false);
        } catch {
          // The native callback may be absent or throw; the close still runs.
        }
        onClose();
      } finally {
        finish();
      }
    };

    onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    entry.onKey = onKey;
    document.addEventListener("keydown", onKey);

    const onThumbnails = (batch: ScreenShareThumbnailBatch) => {
      if (
        latestPickerEntry !== entry ||
        entry.settled ||
        !batch ||
        batch.requestId !== entry.requestId
      )
        return;
      // Progressive batches can land for the same card (low-res window, then
      // its 640x360 upgrade): each exact-key batch overwrites the previous src.
      const list = batch.thumbnails || [];
      for (const t of list) {
        const card = thumbs.get(`${t.id}\n${t.name}\n${t.isFullScreen}`);
        if (!card) continue;
        card.img.setAttribute("src", t.image);
        card.img.style.objectFit = "cover";
        card.img.style.display = "";
        card.glyph.style.display = "none";
      }
    };
    const off = nat.onScreenPickerThumbnails!(onThumbnails);
    const unbridge = entry.cleanup;
    entry.cleanup = () => {
      unbridge();
      if (typeof off === "function") off();
    };

    document.body.appendChild(overlay);
    const focusCard = cards.find((c) => c.idx === idx()) || cards[0];
    try {
      focusCard?.button.focus();
    } catch {
      // Defensive: focus() can throw when the card is detached.
    }
    syncAudio();

    onCleanup(() => retirePickerEntry(entry));

    return entry;
  } catch {
    retirePickerEntry(entry);
    // Direct removals: the throw can land before cleanup is re-pointed (still
    // the initial no-op) and before entry.onKey / entry.overlay are wired, so
    // the locals are removed unconditionally — removeEventListener on a gone
    // listener and remove() on a detached node are no-ops.
    try {
      if (onKey) document.removeEventListener("keydown", onKey);
    } catch {
      // Defensive: a throw here must not skip the resize/overlay cleanup.
    }
    try {
      if (onResize) window.removeEventListener("resize", onResize);
    } catch {
      // Same guard as the keydown removal above.
    }
    try {
      overlay?.remove();
    } catch {
      // Defensive: remove() on a detached overlay is a no-op.
    }
    return null;
  }
}
