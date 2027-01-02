/**
 * @vitest-environment jsdom
 *
 * The Settings card against jsdom: the structural page detection and the three
 * placement paths, the slider read and write paths, the meter rendering and its
 * decay, the preview lifecycle the poll drives, the two ticks, and the installer's
 * publishing of `window.__stoatGateHelper`. The voice store, the gate runtime, the
 * meter, the clock and the globals are all injected, so a test builds the page it
 * needs and asserts what the card wrote into it.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  NoiseChainGateConfig,
  NoiseChainGateKind,
  NoiseChainGateMeta,
  NoiseChainMeter,
  NoiseChainPreview,
  NoiseChainWorkletNode,
} from "./noiseChain";
import type {
  NoiseGateCardApi,
  NoiseGateCardGate,
  NoiseGateCardGlobals,
  NoiseGateCardVoiceStore,
} from "./noiseGateCard";
import { GATE_STYLE_ID, createNoiseGateCard } from "./noiseGateCard";
import type { StoatNoiseGateCardInstaller } from "./stoatNoiseGateCard";
import { createStoatNoiseGateCardInstaller } from "./stoatNoiseGateCard";

/** The Voice settings page shapes the card has to place itself in */
type PageShape = "default" | "wide" | "flat" | "none";

interface SetupOpts {
  /** The page to build; `default` */
  shape?: PageShape;
  /** The settings the store's `get()` hands back */
  state?: Record<string, unknown>;
}

/** The card, the world it reads, and the injected doubles */
interface Harness {
  api: NoiseGateCardApi;
  globals: NoiseGateCardGlobals;
  store: FakeStore;
  gate: FakeGate;
  meter: NoiseChainMeter;
  clock: { time: number };
  page: HTMLElement | null;
  dispatched: string[];
  armed: number[];
  cleared: number[];
}

/** The harnesses a test built, so the teardown can unwind every one */
let live: Harness[] = [];

/** A voice store: `get()` hands back the live settings, the setter writes the db */
class FakeStore implements NoiseGateCardVoiceStore {
  state: Record<string, unknown>;
  writes = 0;

  constructor(state: Record<string, unknown>) {
    this.state = state;
  }

  get(): unknown {
    return this.state;
  }

  get inputSensitivityDb(): number {
    return Number(this.state.inputSensitivityDb);
  }

  set inputSensitivityDb(db: number) {
    this.writes++;
    this.state.inputSensitivityDb = db;
  }
}

/** The gate runtime: a mutable preview, a registry, and three counters */
class FakeGate implements NoiseGateCardGate {
  preview: NoiseChainPreview | null = null;
  registry = new Set<NoiseChainWorkletNode>();
  started = 0;
  stopped = 0;
  applied = 0;
  /** The signature the next preview reports */
  snapshot = "";

  apply(): NoiseChainGateConfig {
    this.applied++;
    return { thresholdDb: -60, enabled: true, ptt: false };
  }

  startPreview(): Promise<unknown> {
    this.started++;
    this.preview = fakePreview(this.snapshot);
    return Promise.resolve();
  }

  stopPreview(): void {
    this.stopped++;
    this.preview = null;
  }
}

/** A preview the card only reads `snapshot` and `error` off */
function fakePreview(
  snapshot: string,
  error: string | null = null,
): NoiseChainPreview {
  return { snapshot, error } as unknown as NoiseChainPreview;
}

/** A registry entry the card only reads `__stoatGateMeta` off */
function fakeNode(kind: NoiseChainGateKind): NoiseChainWorkletNode {
  const meta: NoiseChainGateMeta = {
    kind,
    state: "LIVE",
    thresholdDb: -60,
    enabled: true,
    ptt: false,
    levelDb: -30,
    open: false,
    gainDb: 0,
    nan: 0,
    at: 0,
    upstream: null,
  };
  return { __stoatGateMeta: meta } as unknown as NoiseChainWorkletNode;
}

/** The range input the page detection looks for */
function volumeRange(): HTMLInputElement {
  const range = document.createElement("input");
  range.type = "range";
  range.min = "0";
  range.max = "3";
  range.step = "0.1";
  return range;
}

/** The Voice settings page: a container holding the two volume sliders */
function buildPage(shape: PageShape): HTMLElement | null {
  if (shape === "none") return null;
  const cont = document.createElement("div");
  cont.className = "settings_cont";
  const heading = document.createElement("h3");
  heading.textContent = "Input volume";
  cont.appendChild(heading);
  const first = volumeRange();
  const second = volumeRange();
  const firstRow = document.createElement("div");
  firstRow.className = "volume-row";
  const firstLabel = document.createElement("span");
  firstLabel.textContent = "Input";
  firstRow.appendChild(firstLabel);
  firstRow.appendChild(first);
  const secondRow = document.createElement("div");
  secondRow.className = "volume-row";
  const secondLabel = document.createElement("span");
  secondLabel.textContent = "Output";
  secondRow.appendChild(secondLabel);
  secondRow.appendChild(second);
  if (shape === "wide") {
    const unit = document.createElement("span");
    unit.textContent = "dB";
    const reset = document.createElement("button");
    reset.type = "button";
    reset.textContent = "reset";
    firstRow.appendChild(unit);
    firstRow.appendChild(reset);
  }
  if (shape === "flat") {
    cont.appendChild(first);
    cont.appendChild(second);
  } else {
    cont.appendChild(firstRow);
    cont.appendChild(secondRow);
  }
  document.body.appendChild(cont);
  return cont;
}

/** One element inside the card */
function pick(h: Harness, selector: string): HTMLElement | null {
  const card = h.api.card;
  return card ? card.querySelector<HTMLElement>(selector) : null;
}

/** The mounted card, or a failure */
function cardOf(h: Harness): HTMLElement {
  const card = h.api.card;
  if (!card) throw new Error("no gate card");
  return card;
}

/** The mounted slider, or a failure */
function sliderOf(h: Harness): HTMLInputElement {
  const slider = h.api.slider;
  if (!slider) throw new Error("no gate slider");
  return slider;
}

/** An installer over the harness's globals, publishing the harness's card */
function setupInstaller(
  h: Harness,
  createCard?: () => NoiseGateCardApi,
): StoatNoiseGateCardInstaller {
  return createStoatNoiseGateCardInstaller({
    globals: () => h.globals,
    createCard: createCard ?? (() => h.api),
  });
}

function setup(opts?: SetupOpts): Harness {
  const shape = opts?.shape ?? "default";
  const store = new FakeStore(opts?.state ?? { inputSensitivityDb: -60 });
  const gate = new FakeGate();
  const meter: NoiseChainMeter = {
    source: "preview",
    enabled: true,
    levelDb: -30,
    open: false,
    gainDb: 0,
    at: 0,
  };
  const globals: NoiseGateCardGlobals = {
    __stoatGateMeter: meter,
    __stoatVoiceStore: store,
    __stoatGate: gate,
  };
  const dispatched: string[] = [];
  const armed: number[] = [];
  const cleared: number[] = [];
  const clock = { time: 5000 };
  const api = createNoiseGateCard({
    globals: () => globals,
    now: () => clock.time,
    dispatch: (type) => dispatched.push(type),
    setInterval: (tick, ms) => {
      const id = globalThis.setInterval(tick, ms) as unknown as number;
      armed.push(ms);
      return id;
    },
    clearInterval: (id) => {
      cleared.push(id);
      globalThis.clearInterval(id);
    },
  });
  gate.snapshot = api.currentSig();
  const page = buildPage(shape);
  const h: Harness = {
    api,
    globals,
    store,
    gate,
    meter,
    clock,
    page,
    dispatched,
    armed,
    cleared,
  };
  live.push(h);
  return h;
}

beforeEach(() => {
  live = [];
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  vi.useFakeTimers();
});

afterEach(() => {
  for (const h of live) h.api.dispose();
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  vi.useRealTimers();
});

describe("publishing", () => {
  test("install() publishes the helper and mounts the card", () => {
    const h = setup();
    const installer = setupInstaller(h);
    const api = installer.install();
    expect(h.globals.__stoatGateHelper).toBe(api);
    expect(api.version).toBe(1);
    expect(api.card?.id).toBe("stoat-gate-card");
    expect(api.card?.isConnected).toBe(true);
    expect(installer.card()).toBe(api);
  });

  test("install() returns the published helper instead of building a second card", () => {
    const h = setup();
    setupInstaller(h).install();
    let built = 0;
    const second = setupInstaller(h, () => {
      built++;
      return h.api;
    });
    const api = second.install();
    expect(built).toBe(0);
    expect(api.version).toBe(1);
    expect(h.api.card?.isConnected).toBe(true);
  });

  test("install() keeps a foreign helper", () => {
    const h = setup();
    const other = createNoiseGateCard({ globals: () => h.globals });
    h.globals.__stoatGateHelper = other;
    const installer = setupInstaller(h);
    expect(installer.install()).toBe(other);
    expect(h.api.card).toBeNull();
    installer.dispose();
    expect(h.globals.__stoatGateHelper).toBe(other);
  });

  test("install() re-publishes the card it built when the global is gone", () => {
    const h = setup();
    let built = 0;
    const installer = setupInstaller(h, () => {
      built++;
      return h.api;
    });
    expect(installer.install()).toBe(h.api);
    expect(built).toBe(1);

    delete h.globals.__stoatGateHelper;

    const again = installer.install();
    expect(built).toBe(1);
    expect(again).toBe(h.api);
    expect(h.globals.__stoatGateHelper).toBe(h.api);
  });

  test("dispose() unwinds the card and deletes the global it published", () => {
    const h = setup();
    const installer = setupInstaller(h);
    installer.install();
    installer.dispose();
    expect(h.globals.__stoatGateHelper).toBeUndefined();
    expect(h.api.card).toBeNull();
    expect(h.gate.stopped).toBe(1);
    expect(h.cleared).toHaveLength(2);
  });

  test("dispose() before install() is a no-op", () => {
    const h = setup();
    setupInstaller(h).dispose();
    expect(h.globals.__stoatGateHelper).toBeUndefined();
    expect(h.armed).toEqual([]);
  });
});

describe("stylesheet", () => {
  test("mount() puts the stylesheet in the head", () => {
    const h = setup();
    h.api.mount();
    const st = document.getElementById(GATE_STYLE_ID);
    expect(st?.textContent).toContain(
      "#stoat-gate-card{margin:0 0 18px;padding:14px 16px;border-radius:12px;",
    );
    expect(st?.textContent).toContain(
      ".stoat-gate-meter-mark{position:absolute",
    );
  });

  test("a second mount keeps one stylesheet", () => {
    const h = setup();
    h.api.mount();
    h.api.mount();
    expect(document.querySelectorAll("#" + GATE_STYLE_ID)).toHaveLength(1);
  });
});

describe("detection and placement", () => {
  test("the card lands after the Input volume row", () => {
    const h = setup();
    h.api.mount();
    const card = h.api.card;
    expect(card?.parentElement).toBe(h.page);
    expect(card?.previousElementSibling?.className).toBe("volume-row");
    expect(card?.nextElementSibling?.className).toBe("volume-row");
    expect(card?.querySelector("h3")?.textContent).toBe("Input sensitivity");
  });

  test("a wide row is the anchor when the pair check misses", () => {
    const h = setup({ shape: "wide" });
    h.api.mount();
    const card = h.api.card;
    expect(card?.previousElementSibling?.children).toHaveLength(4);
    expect(card?.nextElementSibling?.className).toBe("volume-row");
  });

  test("the page container is the fallback anchor", () => {
    const h = setup({ shape: "flat" });
    h.api.mount();
    const card = h.api.card;
    expect(card?.parentElement).toBe(h.page);
    expect(card?.previousElementSibling?.tagName).toBe("INPUT");
  });

  test("no container means no card", () => {
    const h = setup({ shape: "none" });
    h.api.mount();
    expect(h.api.card).toBeNull();
  });

  test("one matching range input is not a volume pair", () => {
    const h = setup();
    h.page?.remove();
    const cont = document.createElement("div");
    cont.className = "settings_cont";
    cont.appendChild(volumeRange());
    document.body.appendChild(cont);
    h.api.mount();
    expect(h.api.card).toBeNull();
  });

  test("three matching range inputs are not a volume pair", () => {
    const h = setup();
    h.page?.remove();
    const cont = document.createElement("div");
    cont.className = "settings_cont";
    cont.appendChild(volumeRange());
    cont.appendChild(volumeRange());
    cont.appendChild(volumeRange());
    document.body.appendChild(cont);
    h.api.mount();
    expect(h.api.card).toBeNull();
  });

  test("ranges the detection does not recognise are not volume sliders", () => {
    const h = setup();
    h.page?.remove();
    const cont = document.createElement("div");
    cont.className = "settings_cont";
    const first = volumeRange();
    first.step = "1";
    const second = volumeRange();
    cont.appendChild(first);
    cont.appendChild(second);
    document.body.appendChild(cont);
    h.api.mount();
    expect(h.api.card).toBeNull();
  });

  test("the card's own slider does not count as a volume slider", () => {
    const h = setup();
    h.api.mount();
    expect(document.querySelectorAll("#stoat-gate-card")).toHaveLength(1);
    h.api.syncSection();
    expect(document.querySelectorAll("#stoat-gate-card")).toHaveLength(1);
    expect(h.api.card?.isConnected).toBe(true);
  });
});

describe("slider sync", () => {
  test("the store feeds the slider, the readout and the marker", () => {
    const h = setup({ state: { inputSensitivityDb: -75 } });
    h.api.mount();
    expect(h.api.slider?.value).toBe("-75");
    expect(pick(h, "#stoat-gate-readout")?.textContent).toBe("-75 dB");
    expect(pick(h, ".stoat-gate-meter-mark")?.style.left).toBe("6.25%");
  });

  test("an unparsable store value falls back to -60", () => {
    const h = setup({ state: { inputSensitivityDb: "loud" } });
    h.api.mount();
    expect(h.api.slider?.value).toBe("-60");
    expect(pick(h, "#stoat-gate-readout")?.textContent).toBe("-60 dB");
  });

  test("currentDb clamps to -80..-10", () => {
    const h = setup();
    expect(h.api.currentDb()).toBe(-60);
    h.store.state.inputSensitivityDb = -100;
    expect(h.api.currentDb()).toBe(-80);
    h.store.state.inputSensitivityDb = 0;
    expect(h.api.currentDb()).toBe(-10);
    h.store.state.inputSensitivityDb = "abc";
    expect(h.api.currentDb()).toBe(-60);
  });

  test("an input event writes through the store", () => {
    const h = setup();
    h.api.mount();
    const slider = sliderOf(h);
    slider.value = "-45";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(h.store.state.inputSensitivityDb).toBe(-45);
    expect(h.store.writes).toBe(1);
    expect(pick(h, "#stoat-gate-readout")?.textContent).toBe("-45 dB");
    expect(slider.value).toBe("-45");
  });

  test("the store write path applies and dispatches through the setter", () => {
    const h = setup();
    h.api.mount();
    const slider = sliderOf(h);
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(h.gate.applied).toBe(0);
    expect(h.dispatched).toEqual([]);
  });

  test("the raw settings write path applies and dispatches", () => {
    const h = setup();
    h.globals.__stoatVoiceStore = null;
    h.globals.__stoatVoiceSettings = { inputSensitivityDb: -60 };
    h.api.writeDb(-45);
    expect(h.globals.__stoatVoiceSettings?.inputSensitivityDb).toBe(-45);
    expect(h.gate.applied).toBe(1);
    expect(h.dispatched).toEqual(["stoat-voice-gate-changed"]);
  });

  test("an unparsable slider value falls back to the stored db", () => {
    const h = setup();
    h.api.mount();
    const slider = sliderOf(h);
    Object.defineProperty(slider, "value", {
      configurable: true,
      get: () => "abc",
      set: () => {},
    });
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(h.store.state.inputSensitivityDb).toBe(-60);
    expect(pick(h, "#stoat-gate-readout")?.textContent).toBe("-60 dB");
  });

  test("pointerdown holds the slider until pointerup", () => {
    const h = setup();
    h.api.mount();
    h.store.state.inputSensitivityDb = -45;
    h.api.slider?.dispatchEvent(new Event("pointerdown"));
    expect(h.api.dragging).toBe(true);
    h.api.syncSlider();
    expect(h.api.slider?.value).toBe("-60");
    document.dispatchEvent(new Event("pointerup"));
    expect(h.api.dragging).toBe(false);
    expect(h.api.slider?.value).toBe("-45");
  });

  test("pointercancel ends the drag too", () => {
    const h = setup();
    h.api.mount();
    h.store.state.inputSensitivityDb = -45;
    h.api.slider?.dispatchEvent(new Event("pointerdown"));
    document.dispatchEvent(new Event("pointercancel"));
    expect(h.api.dragging).toBe(false);
    expect(h.api.slider?.value).toBe("-45");
  });

  test("a gate-changed event re-syncs the slider", () => {
    const h = setup();
    h.api.mount();
    h.store.state.inputSensitivityDb = -75;
    window.dispatchEvent(new Event("stoat-voice-gate-changed"));
    expect(h.api.slider?.value).toBe("-75");
  });

  test("pagehide stops the preview", () => {
    const h = setup();
    h.api.mount();
    expect(h.gate.stopped).toBe(0);
    window.dispatchEvent(new Event("pagehide"));
    expect(h.gate.stopped).toBe(1);
  });
});

describe("settings fallbacks", () => {
  test("a store whose get() came back empty falls through to the store", () => {
    const h = setup();
    h.globals.__stoatVoiceStore = {
      get: () => null,
      inputSensitivityDb: -75,
    };
    expect(h.api.currentDb()).toBe(-75);
  });

  test("the raw settings are read when there is no store", () => {
    const h = setup();
    h.globals.__stoatVoiceStore = null;
    h.globals.__stoatVoiceSettings = { inputSensitivityDb: -70 };
    expect(h.api.currentDb()).toBe(-70);
  });

  test("nothing readable reads as -60", () => {
    const h = setup();
    h.globals.__stoatVoiceStore = null;
    expect(h.api.currentDb()).toBe(-60);
  });
});

describe("currentSig", () => {
  test("the signature joins the device, echo, agc and mode", () => {
    const h = setup();
    expect(h.api.currentSig()).toBe("|true|true|browser");
    h.store.state.preferredAudioInputDevice = "dev1";
    h.store.state.noiseSupression = "dfn";
    h.store.state.echoCancellation = false;
    h.store.state.autoGainControl = false;
    expect(h.api.currentSig()).toBe("dev1|false|false|dfn");
  });

  test("a non-string device or mode reads as the empty default", () => {
    const h = setup();
    h.store.state.preferredAudioInputDevice = 42;
    h.store.state.noiseSupression = 42;
    h.store.state.echoCancellation = "off";
    expect(h.api.currentSig()).toBe("|true|true|browser");
  });
});

describe("meter", () => {
  test("a fresh preview sample renders the bar, the dot and the status", () => {
    const h = setup();
    h.api.mount();
    h.meter.at = h.clock.time;
    h.api.renderMeter();
    expect(pick(h, ".stoat-gate-meter-fill")?.style.width).toBe("62.50%");
    expect(h.api.statusText).toBe("preview · closed · -30.0 dB");
    expect(pick(h, "#stoat-gate-dot")?.className).toBe("");
  });

  test("an open preview sample opens the dot", () => {
    const h = setup();
    h.api.mount();
    h.meter.at = h.clock.time;
    h.meter.open = true;
    h.api.renderMeter();
    expect(h.api.statusText).toBe("preview · open · -30.0 dB");
    expect(pick(h, "#stoat-gate-dot")?.className).toBe("open");
  });

  test("a disabled meter reads off", () => {
    const h = setup();
    h.api.mount();
    h.meter.at = h.clock.time;
    h.meter.enabled = false;
    h.api.renderMeter();
    expect(h.api.statusText).toBe("preview · off · -30.0 dB");
    expect(pick(h, "#stoat-gate-dot")?.className).toBe("");
  });

  test("a call sample renders only with a call node in the registry", () => {
    const h = setup();
    h.api.mount();
    h.meter.at = h.clock.time;
    h.meter.source = "call";
    h.meter.levelDb = -42;
    h.meter.open = true;
    h.api.renderMeter();
    expect(h.api.statusText).toBe("no signal");
    h.gate.registry.add(fakeNode("preview"));
    h.api.renderMeter();
    expect(h.api.statusText).toBe("no signal");
    h.gate.registry.add(fakeNode("call"));
    h.api.renderMeter();
    expect(h.api.statusText).toBe("call · open · -42.0 dB");
    expect(pick(h, ".stoat-gate-meter-fill")?.style.width).toBe("47.50%");
  });

  test("a stale sample decays toward -120 and reads no signal", () => {
    const h = setup();
    h.api.mount();
    h.meter.at = h.clock.time;
    h.api.renderMeter();
    expect(pick(h, ".stoat-gate-meter-fill")?.style.width).toBe("62.50%");
    h.meter.at = h.clock.time - 1500;
    h.api.renderMeter();
    expect(h.api.statusText).toBe("no signal");
    expect(pick(h, ".stoat-gate-meter-fill")?.style.width).toBe("56.88%");
  });

  test("the floor reads -120 dB", () => {
    const h = setup();
    h.api.mount();
    h.meter.at = h.clock.time;
    h.meter.levelDb = -130;
    h.api.renderMeter();
    expect(h.api.statusText).toBe("preview · closed · -120 dB");
    expect(pick(h, ".stoat-gate-meter-fill")?.style.width).toBe("0.00%");
  });

  test("the floor setting reads off", () => {
    const h = setup({ state: { inputSensitivityDb: -80 } });
    h.api.mount();
    h.meter.at = h.clock.time - 1500;
    h.api.renderMeter();
    expect(h.api.statusText).toBe("off (−80 dB)");
    expect(pick(h, ".stoat-gate-meter-mark")?.style.left).toBe("0.00%");
  });

  test("a preview error renders in the status line", () => {
    const h = setup();
    h.api.mount();
    h.meter.at = h.clock.time - 1500;
    h.gate.preview = fakePreview(h.api.currentSig(), "no device");
    h.api.renderMeter();
    expect(h.api.statusText).toBe("preview error · no device");
  });
});

describe("preview lifecycle", () => {
  test("the poll starts the preview while the card is shown out of a call", () => {
    const h = setup();
    h.api.mount();
    expect(h.gate.started).toBe(1);
    expect(h.gate.preview?.snapshot).toBe(h.api.currentSig());
  });

  test("the poll does not re-fire while a start is pending", async () => {
    const h = setup();
    h.api.mount();
    expect(h.gate.started).toBe(1);
    h.api.pollPreview();
    h.api.pollPreview();
    expect(h.gate.started).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    h.gate.preview = null;
    h.api.pollPreview();
    expect(h.gate.started).toBe(2);
  });

  test("a signature change restarts the preview", () => {
    const h = setup();
    h.api.mount();
    h.gate.snapshot = "stale";
    h.gate.preview = fakePreview("stale");
    h.api.pollPreview();
    expect(h.gate.stopped).toBe(1);
    expect(h.gate.started).toBe(2);
  });

  test("a matching signature does not restart it", () => {
    const h = setup();
    h.api.mount();
    expect(h.gate.preview?.snapshot).toBe(h.api.currentSig());
    h.api.pollPreview();
    expect(h.gate.started).toBe(1);
    expect(h.gate.stopped).toBe(0);
  });

  test("a call releases the preview", () => {
    const h = setup();
    h.api.mount();
    h.globals.__stoatRtc = { state: () => "CONNECTED" };
    h.api.pollPreview();
    expect(h.gate.stopped).toBe(1);
    expect(h.gate.preview).toBeNull();
  });

  test("no card stops the preview", () => {
    const h = setup();
    h.api.mount();
    h.api.card?.remove();
    h.api.pollPreview();
    expect(h.gate.stopped).toBe(1);
  });

  test("no gate runtime means no preview", () => {
    const h = setup();
    h.globals.__stoatGate = null;
    h.api.mount();
    expect(h.gate.started).toBe(0);
    expect(h.gate.stopped).toBe(0);
    expect(h.api.hasCallNode()).toBe(false);
  });
});

describe("inCall and hasCallNode", () => {
  test("inCall reads the rtc state, then the channel", () => {
    const h = setup();
    expect(h.api.inCall()).toBe(false);
    h.globals.__stoatRtc = { channel: () => ({}) };
    expect(h.api.inCall()).toBe(true);
    h.globals.__stoatRtc = { channel: () => null };
    expect(h.api.inCall()).toBe(false);
    h.globals.__stoatRtc = { state: () => "IDLE" };
    expect(h.api.inCall()).toBe(false);
    h.globals.__stoatRtc = { state: () => "CONNECTED", channel: () => null };
    expect(h.api.inCall()).toBe(true);
    h.globals.__stoatRtc = {
      state: () => {
        throw new Error("boom");
      },
      channel: () => ({}),
    };
    expect(h.api.inCall()).toBe(false);
  });

  test("hasCallNode finds a call gate node in the registry", () => {
    const h = setup();
    expect(h.api.hasCallNode()).toBe(false);
    h.gate.registry.add(fakeNode("preview"));
    expect(h.api.hasCallNode()).toBe(false);
    h.gate.registry.add(fakeNode("call"));
    expect(h.api.hasCallNode()).toBe(true);
  });
});

describe("cadence", () => {
  test("mount arms the section and meter ticks", () => {
    const h = setup();
    h.api.mount();
    expect(h.armed).toEqual([1000, 100]);
  });

  test("the meter tick alone leaves the card, the section tick removes it", async () => {
    const h = setup();
    h.api.mount();
    const card = cardOf(h);
    document.body.appendChild(card);
    h.page?.remove();
    await vi.advanceTimersByTimeAsync(100);
    expect(card.isConnected).toBe(true);
    expect(h.gate.stopped).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(card.isConnected).toBe(false);
    expect(h.gate.stopped).toBe(1);
  });

  test("dispose clears both ticks", async () => {
    const h = setup();
    h.api.mount();
    h.gate.preview = null;
    h.api.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.gate.started).toBe(1);
    expect(h.cleared).toHaveLength(2);
  });
});

describe("dispose", () => {
  test("dispose stops the preview, removes the card and drops the global", () => {
    const h = setup();
    h.globals.__stoatGateHelper = h.api;
    h.api.mount();
    h.api.dispose();
    expect(h.api.card).toBeNull();
    expect(h.gate.stopped).toBe(1);
    expect(h.globals.__stoatGateHelper).toBeUndefined();
  });

  test("dispose leaves a foreign helper alone", () => {
    const h = setup();
    const other = createNoiseGateCard({ globals: () => h.globals });
    h.globals.__stoatGateHelper = other;
    h.api.mount();
    h.api.dispose();
    expect(h.globals.__stoatGateHelper).toBe(other);
  });

  test("dispose removes the window and document listeners", () => {
    const h = setup();
    h.api.mount();
    h.api.dispose();
    const card = document.createElement("section");
    document.body.appendChild(card);
    h.store.state.inputSensitivityDb = -45;
    window.dispatchEvent(new Event("stoat-voice-gate-changed"));
    window.dispatchEvent(new Event("pagehide"));
    const slider = h.api.slider;
    expect(slider).toBeNull();
    expect(h.gate.stopped).toBe(1);
  });
});

describe("api surface", () => {
  test("the published getters read the live DOM", () => {
    const h = setup();
    h.api.mount();
    expect(h.api.version).toBe(1);
    expect(h.api.card?.id).toBe("stoat-gate-card");
    expect(h.api.slider?.id).toBe("stoat-gate-slider");
    expect(h.api.meter?.id).toBe("stoat-gate-meter");
    expect(h.api.dragging).toBe(false);
    expect(h.api.slider?.getAttribute("aria-label")).toBe("Input sensitivity");
    expect(h.api.slider?.min).toBe("-80");
    expect(h.api.slider?.max).toBe("-10");
    expect(h.api.slider?.step).toBe("1");
  });

  test("the getters read null with no card", () => {
    const h = setup({ shape: "none" });
    h.api.mount();
    expect(h.api.card).toBeNull();
    expect(h.api.slider).toBeNull();
    expect(h.api.meter).toBeNull();
    expect(h.api.statusText).toBeNull();
  });
});
