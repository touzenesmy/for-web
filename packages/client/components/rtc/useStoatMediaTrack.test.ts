/**
 * @vitest-environment jsdom
 *
 * The local track hook, and the one thing patch-web #32 changed in it.
 *
 * `useTracks` emits a fresh track reference array on every active-speaker
 * update, so the stock hook read `observerOptions().participant` inside the
 * attach effect and re-ran detach/attach on the same track every time someone
 * spoke — the `<video>` emptied and replayed. The copy captures the
 * local-participant test once at hook setup, so these tests pin that the
 * attach effect no longer depends on the identifier, while attach and detach
 * still follow the track and the element.
 *
 * `@livekit/components-core` is mocked: `getTrackByIdentifier` resolves the
 * identifier's publication, and `setupMediaTrack` hands back a track observer
 * that emits the current publication on subscribe, like the rxjs `startWith`
 * the real one pipes through. The attach effect logs `attaching!` on every
 * attach, which the tests silence so the real one can be seen in a browser.
 */
import type { TrackIdentifier } from "@livekit/components-core";
import { createRoot, createSignal } from "solid-js";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { useStoatMediaTrack } from "./useStoatMediaTrack";

/**
 * The mocked core module's surface: every attach and detach call the attach
 * effect made, in order, tagged with the track it came from, plus the callbacks
 * the live subscriptions registered.
 */
const media = vi.hoisted(() => {
  const attached: Array<{ id: string; element: HTMLVideoElement }> = [];
  const detached: Array<{ id: string; element: HTMLVideoElement }> = [];
  const subscribers: Array<(publication: unknown) => void> = [];

  /** A stand-in for a LiveKit track that records where it lands. */
  const fakeTrack = (id: string, kind: string) => ({
    id,
    kind,
    attach: (element: HTMLVideoElement) => void attached.push({ id, element }),
    detach: (element: HTMLVideoElement) => void detached.push({ id, element }),
  });

  return { attached, detached, subscribers, fakeTrack };
});

vi.mock("@livekit/components-core", () => ({
  getTrackByIdentifier: (identifier: { publication?: unknown }) =>
    identifier.publication,
  isLocal: (participant: { local: boolean }) => participant.local,
  log: { debug: () => undefined },
  setupMediaTrack: (identifier: { publication: unknown }) => ({
    className: "participant-media-video",
    trackObserver: {
      subscribe: (onUpdate: (publication: unknown) => void) => {
        media.subscribers.push(onUpdate);
        onUpdate(identifier.publication);
        return {
          unsubscribe: () => {
            const index = media.subscribers.indexOf(onUpdate);
            if (index >= 0) media.subscribers.splice(index, 1);
          },
        };
      },
    },
  }),
}));

/** The publication the mocked identifier resolves to. */
type Publication = {
  kind: string;
  source: string;
  isMuted: boolean;
  isSubscribed: boolean;
  dimensions: { width: number; height: number };
  track: { id: string; kind: string };
};

/**
 * A track reference for the mocked core: a participant and its publication,
 * with a track underneath it. Replacing one of these with an equivalent fresh
 * object is what an active-speaker update does.
 */
const reference = (options: {
  local: boolean;
  kind: string;
  track?: Publication["track"];
}): TrackIdentifier =>
  ({
    participant: { local: options.local, isLocal: options.local },
    publication: {
      kind: options.kind,
      source: "camera",
      isMuted: false,
      isSubscribed: true,
      dimensions: { width: 1920, height: 1080 },
      track: options.track ?? media.fakeTrack("first", options.kind),
    },
  }) as unknown as TrackIdentifier;

/**
 * Render the hook over a reactive identifier and element, and hand back the
 * disposal plus the two setters the tests drive.
 */
const render = (
  options: { local: boolean; kind: string; track?: Publication["track"] },
  element: HTMLVideoElement,
) => {
  const [identifier, setIdentifier] = createSignal<TrackIdentifier>(
    reference(options),
  );
  const [current, setCurrent] = createSignal<HTMLVideoElement | undefined>(
    element,
  );
  let dispose!: () => void;
  const hook = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    return useStoatMediaTrack(identifier, { element: () => current() });
  });
  return { dispose, setIdentifier, setCurrent, hook };
};

/** Push a publication through every live subscription. */
const emit = (publication: Publication) =>
  [...media.subscribers].forEach((onUpdate) => onUpdate(publication));

const publicationOf = (track: Publication["track"]): Publication => ({
  kind: track.kind,
  source: "camera",
  isMuted: false,
  isSubscribed: true,
  dimensions: { width: 1920, height: 1080 },
  track,
});

describe("useStoatMediaTrack", () => {
  const elements: HTMLVideoElement[] = [];
  let restoreLog: () => void = () => undefined;

  beforeAll(() => {
    restoreLog = vi
      .spyOn(console, "info")
      .mockImplementation((() => undefined) as never);
  });

  afterAll(() => {
    restoreLog();
  });

  const element = () => {
    const el = document.createElement("video");
    elements.push(el);
    return el;
  };

  afterEach(() => {
    elements.length = 0;
    media.attached.length = 0;
    media.detached.length = 0;
    media.subscribers.length = 0;
  });

  test("a remote video track attaches to the element", () => {
    const el = element();
    const { dispose } = render({ local: false, kind: "video" }, el);
    expect(media.attached).toEqual([{ id: "first", element: el }]);
    expect(media.detached).toEqual([]);
    dispose();
  });

  test("an equivalent fresh track reference does not re-attach", () => {
    const el = element();
    const track = media.fakeTrack("first", "video");
    const { dispose, setIdentifier } = render(
      { local: true, kind: "video", track },
      el,
    );
    expect(media.attached).toEqual([{ id: "first", element: el }]);

    setIdentifier(reference({ local: true, kind: "video", track }));

    expect(media.attached).toEqual([{ id: "first", element: el }]);
    expect(media.detached).toEqual([]);
    dispose();
  });

  test("a fresh element detaches the old one and attaches the new", () => {
    const first = element();
    const second = element();
    const { dispose, setCurrent } = render(
      { local: false, kind: "video" },
      first,
    );
    expect(media.attached).toEqual([{ id: "first", element: first }]);

    setCurrent(second);

    // The attach effect detaches the previous element in its own body, then
    // again from the cleanup it registers, so the old element is detached twice.
    expect(media.detached).toEqual([
      { id: "first", element: first },
      { id: "first", element: first },
    ]);
    expect(media.attached).toEqual([
      { id: "first", element: first },
      { id: "first", element: second },
    ]);
    dispose();
  });

  test("a local audio track is left unattached", () => {
    const el = element();
    const { dispose } = render({ local: true, kind: "audio" }, el);
    expect(media.attached).toEqual([]);
    expect(media.detached).toEqual([]);
    dispose();
  });

  test("a remote audio track still attaches", () => {
    const el = element();
    const { dispose } = render({ local: false, kind: "audio" }, el);
    expect(media.attached).toEqual([{ id: "first", element: el }]);
    dispose();
  });

  test("a new track detaches the old one and attaches the new", () => {
    const el = element();
    const next = media.fakeTrack("second", "video");
    const { dispose } = render({ local: false, kind: "video" }, el);
    expect(media.attached).toEqual([{ id: "first", element: el }]);

    emit(publicationOf(next));

    // The cleanup detaches the previous track, then the effect body detaches
    // the new one's element slot before attaching.
    expect(media.detached).toEqual([
      { id: "first", element: el },
      { id: "second", element: el },
    ]);
    expect(media.attached).toEqual([
      { id: "first", element: el },
      { id: "second", element: el },
    ]);
    dispose();
  });

  test("disposal detaches the element", () => {
    const el = element();
    const { dispose } = render({ local: false, kind: "video" }, el);
    dispose();
    expect(media.detached).toEqual([{ id: "first", element: el }]);
  });

  test("elementProps carry the media class, source and orientation", () => {
    const el = element();
    const { dispose, hook } = render({ local: true, kind: "video" }, el);
    expect(hook.elementProps()).toMatchObject({
      className: "participant-media-video",
      "data-lk-local-participant": true,
      "data-lk-source": "camera",
      "data-lk-orientation": "landscape",
    });
    dispose();
  });
});
