import { useLingui } from "@lingui/solid/macro";
import {
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
} from "solid-js";
import { styled } from "styled-system/jsx";

import { useInstance } from "@revolt/instance";
import { Button, CircularProgress, Text } from "@revolt/ui";

import { useClientLifecycle } from ".";
import { State } from "./Controller";
import { sanitizeConnectionError } from "./connectionError";

/**
 * How often the countdown re-reads the clock
 */
const TICK = 1e3;

/**
 * Connection status shown while the client is connecting for the first time, or reconnecting
 * before it has loaded once.
 *
 * It draws what the lifecycle knows about the failure: which state it is in, how many attempts
 * have been made, when the next retry is scheduled, which endpoint it is talking to, and the
 * last error the socket recorded. The backoff itself belongs to the lifecycle; this only reads
 * it.
 */
export function ConnectionStatus() {
  const { lifecycle } = useClientLifecycle();
  const instance = useInstance();
  const { t } = useLingui();

  const [now, setNow] = createSignal(Date.now());

  createEffect(() => {
    if (!lifecycle.nextRetry()) return;

    const timer = setInterval(() => setNow(Date.now()), TICK);
    onCleanup(() => clearInterval(timer));
  });

  /**
   * Whole seconds until the next retry, or 0 when none is pending
   */
  const remaining = createMemo(() => {
    const next = lifecycle.nextRetry();
    if (!next) return 0;
    return Math.max(0, Math.ceil((next - now()) / TICK));
  });

  const error = createMemo(() =>
    sanitizeConnectionError(lifecycle.lastError()),
  );

  const title = createMemo(() => {
    switch (lifecycle.state()) {
      case State.Reconnecting:
        return t`Reconnecting`;
      case State.Offline:
        return t`You are offline.`;
      case State.Disconnected:
        return t`Couldn't connect to the server.`;
      default:
        return t`Connecting`;
    }
  });

  return (
    <Base>
      <Spinner>
        <CircularProgress />
      </Spinner>

      <Text class="label" size="large">
        {title()}
      </Text>

      <Show when={remaining() > 0}>
        <Text size="small">
          {t`Retrying in ${remaining()}s (attempt ${lifecycle.attempts()}).`}
        </Text>
      </Show>

      <Detail>
        <Text size="small">{instance.apiUrl}</Text>
        <Show when={error()}>
          {(message) => <Text size="small">{message()}</Text>}
        </Show>
      </Detail>

      <Show when={lifecycle.canRetry()}>
        <Button variant="text" onPress={() => lifecycle.retry()}>
          {t`Retry now`}
        </Button>
      </Show>
    </Base>
  );
}

/**
 * Full-height container that keeps the spinner centred
 */
const Base = styled("div", {
  base: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "var(--gap-md)",
    height: "100%",
    textAlign: "center",
    paddingInline: "var(--gap-lg)",
  },
});

/**
 * Fixed size wrapper so the spinner does not stretch inside the flex column
 */
const Spinner = styled("div", {
  base: {
    flexShrink: 0,
    width: "48px",
    height: "48px",
  },
});

/**
 * Endpoint and last error
 */
const Detail = styled("div", {
  base: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "var(--gap-md)",
    color: "var(--md-sys-color-on-surface-variant, #777)",
  },
});
