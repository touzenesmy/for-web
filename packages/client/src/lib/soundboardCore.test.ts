/**
 * Soundboard core helpers, checked against the patch-web semantics: the
 * shared constants, the filename and trim helpers, the frequent-counter map
 * with its 64-key cap, the registry cache codec, and the push parser and
 * retry backoff. Pure node, no DOM.
 */

import { describe, expect, test } from "vitest";
import type {
  SoundboardFrequentMap,
  SoundboardPushPayload,
} from "./soundboardCore";
import {
  AUDIO_EXT,
  CACHE_PREFIX,
  FREQ_COLLAPSED_KEY,
  FREQ_KEY,
  KILL_KEY,
  MAX_BYTES,
  MAX_SECONDS,
  SB_GLYPH,
  SB_LABEL_MAX,
  SB_MAX,
  TRACK_NAME,
  bumpFrequent,
  cacheKey,
  clipUrl,
  clipVolume,
  extOf,
  frequentCount,
  frequentTime,
  isLocalAudioFile,
  parseFrequent,
  parseSoundboardPush,
  pushText,
  readCache,
  registryEntryId,
  retryAfterMs,
  sbLabelOf,
  stripExt,
  topFrequentClips,
  trimValid,
  writeCache,
} from "./soundboardCore";

describe("constants", () => {
  test("match the patch values", () => {
    expect(TRACK_NAME).toBe("stoat-soundboard");
    expect(KILL_KEY).toBe("stoat.soundboard");
    expect(MAX_BYTES).toBe(10485760);
    expect(MAX_SECONDS).toBe(30);
    expect(SB_MAX).toBe(50);
    expect(SB_LABEL_MAX).toBe(120);
    expect(SB_GLYPH).toBe("🔊");
    expect(AUDIO_EXT).toEqual([
      "mp3",
      "ogg",
      "opus",
      "wav",
      "m4a",
      "aac",
      "flac",
    ]);
    expect(CACHE_PREFIX).toBe("stoat.soundboard.cache.");
    expect(FREQ_KEY).toBe("stoat.soundboard.frequent");
    expect(FREQ_COLLAPSED_KEY).toBe("stoat.soundboard.freqCollapsed");
  });
});

describe("filename helpers", () => {
  test("extOf takes the lowercase extension after the last dot", () => {
    expect(extOf("clip.mp3")).toBe("mp3");
    expect(extOf("clip.WAV")).toBe("wav");
    expect(extOf("dir.name.mp3")).toBe("mp3");
    expect(extOf(".mp3")).toBe("mp3");
    expect(extOf("noext")).toBe("");
    expect(extOf("")).toBe("");
    expect(extOf(null)).toBe("");
    expect(extOf(undefined)).toBe("");
  });

  test("stripExt drops the extension, keeping dot-prefixed names", () => {
    expect(stripExt("clip.mp3")).toBe("clip");
    expect(stripExt("a.b.mp3")).toBe("a.b");
    expect(stripExt("noext")).toBe("noext");
    expect(stripExt("")).toBe("");
    expect(stripExt(".mp3")).toBe(".mp3");
  });

  test("sbLabelOf falls back to clip and caps at SB_LABEL_MAX", () => {
    expect(sbLabelOf("")).toBe("clip");
    expect(sbLabelOf(null)).toBe("clip");
    expect(sbLabelOf(".mp3")).toBe(".mp3");
    expect(sbLabelOf("x".repeat(120))).toBe("x".repeat(120));
    expect(sbLabelOf("x".repeat(121))).toBe("x".repeat(120));
  });

  test("isLocalAudioFile checks the mime prefix or a known extension", () => {
    expect(isLocalAudioFile("clip.txt", "audio/mpeg")).toBe(true);
    expect(isLocalAudioFile("x", "audio/")).toBe(true);
    expect(isLocalAudioFile("x.wav", "")).toBe(true);
    expect(isLocalAudioFile("X.WAV", null)).toBe(true);
    expect(isLocalAudioFile("x.mp3", undefined)).toBe(true);
    expect(isLocalAudioFile("x.txt", "application/octet-stream")).toBe(false);
    expect(isLocalAudioFile("x.txt", undefined)).toBe(false);
    expect(isLocalAudioFile("x", "")).toBe(false);
  });
});

describe("trim and volume", () => {
  test("trimValid accepts sane windows", () => {
    expect(trimValid({ start: 0, end: 10 })).toBe(true);
    expect(trimValid({ start: 5, end: 35 })).toBe(true);
  });

  test("trimValid rejects malformed windows", () => {
    expect(trimValid({ start: 5, end: 5 })).toBe(false);
    expect(trimValid({ start: 5, end: 2 })).toBe(false);
    expect(trimValid({ start: -1, end: 4 })).toBe(false);
    expect(trimValid({ start: NaN, end: 4 })).toBe(false);
    expect(trimValid({ start: 0, end: Infinity })).toBe(false);
    expect(trimValid(null)).toBe(false);
    expect(trimValid(undefined)).toBe(false);
  });

  test("trimValid allows the 0.05 second slack past MAX_SECONDS", () => {
    expect(trimValid({ start: 0, end: 30.05 })).toBe(true);
    expect(trimValid({ start: 0, end: 30.06 })).toBe(false);
  });

  test("trimValid keeps ends within the source duration", () => {
    expect(trimValid({ start: 5, end: 35 }, 40)).toBe(true);
    expect(trimValid({ start: 0, end: 30.05 }, 30)).toBe(true);
    expect(trimValid({ start: 0, end: 30.06 }, 30)).toBe(false);
    expect(trimValid({ start: 0, end: 10 }, NaN)).toBe(true);
  });

  test("clipVolume clamps into [0, 2] and defaults to 1", () => {
    expect(clipVolume(undefined)).toBe(1);
    expect(clipVolume(null)).toBe(1);
    expect(clipVolume(0)).toBe(0);
    expect(clipVolume(2)).toBe(2);
    expect(clipVolume(2.5)).toBe(2);
    expect(clipVolume(-1)).toBe(1);
    expect(clipVolume(NaN)).toBe(1);
    expect(clipVolume(Infinity)).toBe(1);
    expect(clipVolume("1.5")).toBe(1.5);
    expect(clipVolume("abc")).toBe(1);
    expect(clipVolume("")).toBe(0);
  });
});

describe("clipUrl", () => {
  const origin = "https://stoat.test";

  test("routes local storage through voice-admin", () => {
    expect(clipUrl("!abc", { storage: "local" }, "a/b c", origin)).toBe(
      origin + "/voice-admin/soundboard/file/!abc?server=a%2Fb%20c",
    );
    expect(clipUrl("!abc", { storage: "local" }, null, origin)).toBe(
      origin + "/voice-admin/soundboard/file/!abc?server=",
    );
  });

  test("routes attachments through /autumn unencoded", () => {
    expect(clipUrl("!abc", undefined, "srv", origin)).toBe(
      origin + "/autumn/attachments/!abc",
    );
    expect(clipUrl("!abc", { tag: "mytag" }, "srv", origin)).toBe(
      origin + "/autumn/mytag/!abc",
    );
    expect(clipUrl("a b", { tag: "t" }, "srv", origin)).toBe(
      origin + "/autumn/t/a b",
    );
  });
});

describe("frequent counters", () => {
  test("parseFrequent passes objects through and rejects the rest", () => {
    const map: SoundboardFrequentMap = { "!a": { n: 2, t: 5 } };
    expect(parseFrequent(null)).toEqual({});
    expect(parseFrequent("")).toEqual({});
    expect(parseFrequent("garbage")).toEqual({});
    expect(parseFrequent('"hi"')).toEqual({});
    expect(parseFrequent("5")).toEqual({});
    expect(parseFrequent(JSON.stringify(map))).toEqual(map);
    expect(parseFrequent("[1,2]")).toEqual([1, 2]);
  });

  test("frequentCount reads object and legacy entries", () => {
    expect(frequentCount({ n: 3, t: 7 })).toBe(3);
    expect(frequentCount(4)).toBe(4);
    expect(frequentCount(undefined)).toBe(0);
    expect(frequentCount(null)).toBe(0);
    expect(frequentCount({ n: NaN, t: 7 })).toBe(0);
  });

  test("frequentTime reads object entries only", () => {
    expect(frequentTime({ n: 3, t: 7 })).toBe(7);
    expect(frequentTime(4)).toBe(0);
    expect(frequentTime(undefined)).toBe(0);
    expect(frequentTime(null)).toBe(0);
    expect(frequentTime({ n: 3, t: NaN })).toBe(0);
  });

  test("bumpFrequent copies the map and bumps the entry", () => {
    const map: SoundboardFrequentMap = { "!a": { n: 1, t: 5 } };
    const next = bumpFrequent(map, "!a", 1000);
    expect(next).toEqual({ "!a": { n: 2, t: 1000 } });
    expect(map).toEqual({ "!a": { n: 1, t: 5 } });
  });

  test("bumpFrequent promotes legacy bare numbers", () => {
    expect(bumpFrequent({ "!a": 2 }, "!a", 1000)).toEqual({
      "!a": { n: 3, t: 1000 },
    });
  });

  test("bumpFrequent evicts past 64 keys, dropping the oldest", () => {
    const map: SoundboardFrequentMap = {};
    for (let i = 1; i <= 64; i++) map["k" + i] = { n: 1, t: i };
    const next = bumpFrequent(map, "k0", 1000);
    expect(Object.keys(next)).toHaveLength(64);
    expect(next["k0"]).toEqual({ n: 1, t: 1000 });
    expect(next["k1"]).toBeUndefined();
    expect(next["k2"]).toBeDefined();
  });

  test("bumpFrequent keeps stable order on equal timestamps", () => {
    const map: SoundboardFrequentMap = {};
    for (let i = 0; i <= 61; i++) map["k" + i] = { n: 1, t: 10 };
    map["k62"] = { n: 1, t: 5 };
    map["k63"] = { n: 1, t: 5 };
    map["k64"] = { n: 1, t: 1 };
    const next = bumpFrequent(map, "k64", 500);
    expect(Object.keys(next)).toEqual(
      Array.from({ length: 63 }, (_, i) => "k" + i).concat("k64"),
    );
    expect(next["k63"]).toBeUndefined();
    expect(next["k62"]).toBeDefined();
    expect(next["k64"]).toEqual({ n: 2, t: 500 });
  });

  test("topFrequentClips ranks by count, most recent first on ties", () => {
    const map: SoundboardFrequentMap = {
      "!a": { n: 1, t: 5 },
      "!b": { n: 2, t: 5 },
      "!c": { n: 2, t: 5 },
      "!d": { n: 1, t: 9 },
    };
    expect(topFrequentClips(["!a", "!b", "!c", "!d"], map)).toEqual([
      { id: "!b", n: 2, t: 5 },
      { id: "!c", n: 2, t: 5 },
      { id: "!d", n: 1, t: 9 },
      { id: "!a", n: 1, t: 5 },
    ]);
  });

  test("topFrequentClips skips clips with no usage", () => {
    expect(topFrequentClips(["!a"], { "!a": { n: 0, t: 0 } })).toEqual([]);
  });

  test("topFrequentClips reads legacy entries", () => {
    expect(topFrequentClips(["!a"], { "!a": 3 })).toEqual([
      { id: "!a", n: 3, t: 0 },
    ]);
  });

  test("topFrequentClips defaults to 8 entries", () => {
    const clipIds = Array.from({ length: 10 }, (_, i) => "!clip" + i);
    const map: SoundboardFrequentMap = {};
    clipIds.forEach((id, i) => {
      map[id] = { n: i + 1, t: 1 };
    });
    const top = topFrequentClips(clipIds, map);
    expect(top).toHaveLength(8);
    expect(top[0].id).toBe("!clip9");
  });

  test("topFrequentClips honours a custom limit", () => {
    const map: SoundboardFrequentMap = {
      "!a": { n: 1, t: 1 },
      "!b": { n: 3, t: 1 },
      "!c": { n: 2, t: 1 },
    };
    expect(topFrequentClips(["!a", "!b", "!c"], map, 2)).toEqual([
      { id: "!b", n: 3, t: 1 },
      { id: "!c", n: 2, t: 1 },
    ]);
  });
});

describe("registry cache", () => {
  test("cacheKey prefixes the server id", () => {
    expect(cacheKey("srv")).toBe("stoat.soundboard.cache.srv");
  });

  test("readCache rejects garbage and clip-less records", () => {
    expect(readCache(null)).toBeNull();
    expect(readCache("")).toBeNull();
    expect(readCache("garbage")).toBeNull();
    expect(readCache("{}")).toBeNull();
    expect(readCache('"hi"')).toBeNull();
  });

  test("readCache keeps cacheable clips and normalises at", () => {
    expect(
      readCache(
        JSON.stringify({
          clips: [
            { aid: "!a", label: "one" },
            { aid: "" },
            { aid: 5 },
            null,
            "x",
            { id: "!b" },
            { aid: "!c" },
          ],
          at: 123,
        }),
      ),
    ).toEqual({
      clips: [{ aid: "!a", label: "one" }, { aid: "!c" }],
      at: 123,
    });
    expect(readCache('{"clips":[]}')).toEqual({ clips: [], at: 0 });
  });

  test("readCache coerces at with Number", () => {
    expect(readCache('{"clips":[],"at":"abc"}')?.at).toBe(0);
    expect(readCache('{"clips":[],"at":-5}')?.at).toBe(-5);
    expect(readCache('{"clips":[],"at":"456"}')?.at).toBe(456);
  });

  test("writeCache drops non-cacheable rows and stamps now", () => {
    expect(
      writeCache([{ aid: "!a" }, { aid: "" }, null, { id: "!b" }], 1),
    ).toEqual({ clips: [{ aid: "!a" }], at: 1 });
  });

  test("registryEntryId prefers aid and falls back to id", () => {
    expect(registryEntryId({ aid: "!a", id: "!b" })).toBe("!a");
    expect(registryEntryId({ aid: "", id: "!c" })).toBe("!c");
    expect(registryEntryId({ id: "!d" })).toBe("!d");
    expect(registryEntryId({})).toBeUndefined();
    expect(registryEntryId(null)).toBeUndefined();
    expect(registryEntryId(undefined)).toBeUndefined();
  });
});

describe("push parsing", () => {
  test("pushText passes strings through", () => {
    expect(pushText("hi")).toBe("hi");
    expect(pushText("")).toBe("");
  });

  test("pushText decodes ArrayBuffers and typed arrays as UTF-8", () => {
    expect(pushText(new TextEncoder().encode("hi").buffer)).toBe("hi");
    expect(pushText(new TextEncoder().encode("hi"))).toBe("hi");
    expect(pushText(new Uint8Array([0x68, 0xc3, 0xa9, 0x6c, 0x6c, 0x6f]))).toBe(
      "héllo",
    );
  });

  test("pushText decodes through the buffer property", () => {
    const buffer = new TextEncoder().encode("ABCD").buffer;
    expect(pushText(new DataView(buffer, 2, 2))).toBe("CD");
    expect(pushText({})).toBe("");
    expect(pushText({ buffer: "nope" })).toBe("");
    expect(pushText(new ArrayBuffer(0))).toBe("");
    expect(pushText(null as unknown as SoundboardPushPayload)).toBe("");
  });

  test("parseSoundboardPush parses tagged pushes", () => {
    const msg = '{"__stoat":"soundboard-changed","server":"!srv"}';
    expect(parseSoundboardPush(msg)).toEqual({ server: "!srv" });
    expect(parseSoundboardPush(new TextEncoder().encode(msg).buffer)).toEqual({
      server: "!srv",
    });
  });

  test("parseSoundboardPush stringifies the server id", () => {
    expect(
      parseSoundboardPush('{"__stoat":"soundboard-changed","server":42}'),
    ).toEqual({ server: "42" });
  });

  test("parseSoundboardPush rejects missing or empty servers", () => {
    expect(parseSoundboardPush('{"__stoat":"soundboard-changed"}')).toBeNull();
    expect(
      parseSoundboardPush('{"__stoat":"soundboard-changed","server":""}'),
    ).toBeNull();
    expect(
      parseSoundboardPush('{"__stoat":"soundboard-changed","server":null}'),
    ).toBeNull();
    expect(
      parseSoundboardPush('{"__stoat":"soundboard-changed","server":[]}'),
    ).toBeNull();
  });

  test("parseSoundboardPush rejects untagged or unparseable payloads", () => {
    expect(
      parseSoundboardPush('{"__stoat":"other","server":"!srv"}'),
    ).toBeNull();
    expect(parseSoundboardPush('{"server":"!srv"}')).toBeNull();
    expect(parseSoundboardPush("5")).toBeNull();
    expect(parseSoundboardPush('"garbage"')).toBeNull();
    expect(parseSoundboardPush(new ArrayBuffer(0))).toBeNull();
  });
});

describe("retryAfterMs", () => {
  test("uses positive finite headers, capped at 5000", () => {
    expect(retryAfterMs("3", 0)).toBe(3000);
    expect(retryAfterMs("3", 1)).toBe(3000);
    expect(retryAfterMs("0.5", 2)).toBe(500);
    expect(retryAfterMs("10", 0)).toBe(5000);
    expect(retryAfterMs("2000", 0)).toBe(5000);
  });

  test("falls back to the attempt schedule", () => {
    expect(retryAfterMs("0", 0)).toBe(2000);
    expect(retryAfterMs("-2", 0)).toBe(2000);
    expect(retryAfterMs("abc", 0)).toBe(2000);
    expect(retryAfterMs("", 0)).toBe(2000);
    expect(retryAfterMs(null, 0)).toBe(2000);
    expect(retryAfterMs(null, 1)).toBe(2000);
    expect(retryAfterMs(null, 2)).toBe(5000);
  });
});
