/**
 * Error envelopes the socket client records in `events.lastError` when a connection drops.
 * The payload differs per source: a browser `Event` for socket errors, a Stoat API error for
 * `revolt`, and a plain `Error` for protocol failures.
 */
const ENVELOPE_TYPES = new Set(["socket", "revolt", "protocol"]);

/**
 * Longest error text drawn before it is truncated.
 */
export const MAX_ERROR_LENGTH = 200;

/**
 * Query parameters carrying a secret, e.g. `?access_token=...` in a request URL.
 */
const RE_SECRET_PARAM =
  /([?&;\s]|^)([\w.-]*(?:token|secret|signature|key))=([^\s&]*)/gi;

/**
 * Request headers carrying a secret. The value runs to the next comma, semicolon or newline, so
 * `Authorization: Bearer <token>` redacts the whole credential.
 */
const RE_SECRET_HEADER =
  /\b(authorization|proxy-authorization|x-api-key|api-key|cookie|set-cookie)\s*:\s*[^\n,;]+/gi;

/**
 * Long opaque runs, e.g. base64 payloads or a session token pasted into a message.
 */
const RE_OPAQUE = /[A-Za-z0-9+/_-]{32,}/g;

/**
 * An envelope and the error it wraps. `kind` is undefined when the value is not an envelope.
 */
export type UnwrappedError = {
  kind: string | undefined;
  data: unknown;
};

/**
 * Peel off one of the client's error envelopes.
 */
export function unwrap(error: unknown): UnwrappedError {
  if (
    typeof error === "object" &&
    error !== null &&
    typeof (error as Record<string, unknown>).type === "string" &&
    ENVELOPE_TYPES.has((error as { type: string }).type) &&
    "data" in error
  ) {
    const { type, data } = error as { type: string; data: unknown };
    return { kind: type, data };
  }

  return { kind: undefined, data: error };
}

/**
 * Text worth showing for an unwrapped error, or undefined when there is none.
 *
 * A browser `Event` describes itself through its own `type` (`"error"`), so the type is only
 * drawn as a fallback for the API and protocol envelopes.
 */
function messageOf(
  kind: string | undefined,
  data: unknown,
): string | undefined {
  if (typeof data === "string") return data.trim() || undefined;
  if (typeof data !== "object" || data === null) return undefined;

  const { message, reason, type } = data as Record<string, unknown>;
  if (typeof message === "string" && message.trim()) return message.trim();
  if (typeof reason === "string" && reason.trim()) return reason.trim();
  if (kind !== "socket" && typeof type === "string" && type.trim())
    return type.trim();

  return undefined;
}

/**
 * Turn whatever the client recorded into a single line safe to draw: collapsed whitespace,
 * secrets redacted, and capped at {@link MAX_ERROR_LENGTH}.
 */
export function sanitizeConnectionError(error: unknown): string | undefined {
  const { kind, data } = unwrap(error);
  const message = messageOf(kind, data);
  if (message === undefined) return undefined;

  const text = message
    .replace(/\s+/g, " ")
    .replace(RE_SECRET_PARAM, "$1$2=[redacted]")
    .replace(RE_SECRET_HEADER, "$1: [redacted]")
    .replace(RE_OPAQUE, "[redacted]")
    .trim();

  if (!text) return undefined;
  return text.length > MAX_ERROR_LENGTH
    ? `${text.slice(0, MAX_ERROR_LENGTH).trimEnd()}…`
    : text;
}
