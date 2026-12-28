// @livekit/components-react@2.0.4
// Apache-2.0

/**
 * A local copy of the hook, so the attach effect can stop reading the track
 * reference it was handed.
 *
 * Ported from
 * `packages/solid-livekit-components/src/signals/useMediaTrackBySourceOrName.ts`
 * with one deviation, patch-web #32: `useTracks` emits a fresh track reference
 * array on every active-speaker update, and the stock attach effect read
 * `observerOptions().participant` inside its own body, so that identity churn
 * re-ran detach/attach on the same `MediaStreamTrack` and replayed the video.
 * The local test is captured once at hook setup, out of the effect.
 */

import type { TrackIdentifier } from "@livekit/components-core";
import {
  getTrackByIdentifier,
  isLocal,
  log,
  setupMediaTrack,
} from "@livekit/components-core";
import {
  Accessor,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
} from "solid-js";
import type { JSX } from "solid-js/jsx-runtime";

/** @public */
export interface UseStoatMediaTrackOptions<T extends HTMLMediaElement> {
  element?: () => T | undefined;
  props?: JSX.HTMLAttributes<T>;
}

/**
 * @internal
 */
export function useStoatMediaTrack<T extends HTMLMediaElement>(
  observerOptions: Accessor<TrackIdentifier>,
  options: UseStoatMediaTrackOptions<T> = {},
) {
  const [publication, setPublication] = createSignal(
    getTrackByIdentifier(observerOptions()),
  );

  /* eslint-disable solid/reactivity */
  // publication is used here for initial value, after that it is set by the effect below
  const [isMuted, setMuted] = createSignal(publication()?.isMuted);
  const [isSubscribed, setSubscribed] = createSignal(
    publication()?.isSubscribed,
  );
  const [track, setTrack] = createSignal(publication()?.track);
  /* eslint-enable solid/reactivity */

  const [orientation, setOrientation] = createSignal<"landscape" | "portrait">(
    "landscape",
  );
  let previousElement: HTMLMediaElement | undefined;

  const mediaTrack = createMemo(() => {
    // { className, trackObserver }
    return setupMediaTrack(observerOptions());
  });

  createEffect(() => {
    const subscription = mediaTrack().trackObserver.subscribe((publication) => {
      log.debug("update track", publication);
      setPublication(publication);
      setMuted(publication?.isMuted);
      setSubscribed(publication?.isSubscribed);
      setTrack(publication?.track);
    });

    onCleanup(() => subscription.unsubscribe());
  });

  // patch-web #32: read once, here, so a fresh track reference on an
  // active-speaker update cannot re-run the attach effect below
  const isLocalParticipant = !!isLocal(observerOptions().participant);

  createEffect(() => {
    const t = track();
    const el = options.element?.();
    if (t) {
      if (previousElement) {
        t.detach(previousElement);
      }
      if (el && !(isLocalParticipant && t.kind === "audio")) {
        console.info("attaching!");
        t.attach(el);
      }
    }
    previousElement = el;
    onCleanup(() => {
      if (previousElement) {
        t?.detach(previousElement);
      }
    });
  });

  createEffect(() => {
    // Set the orientation of the video track.
    // TODO: This does not handle changes in orientation after a track got published (e.g when rotating a phone camera from portrait to landscape).
    const pub = publication();
    if (
      typeof pub?.dimensions?.width === "number" &&
      typeof pub.dimensions?.height === "number"
    ) {
      const orientation_ =
        pub.dimensions.width > pub.dimensions.height ? "landscape" : "portrait";
      setOrientation(orientation_);
    }
  });

  return {
    publication,
    isMuted,
    isSubscribed,
    track,
    elementProps: () => ({
      ...options.props,
      ...{
        className: mediaTrack().className,
        "data-lk-local-participant": observerOptions().participant.isLocal,
        "data-lk-source": publication()?.source,
        ...(publication()?.kind === "video" && {
          "data-lk-orientation": orientation(),
        }),
      },
    }),
  };
}
