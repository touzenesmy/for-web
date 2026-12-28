/**
 * @vitest-environment jsdom
 *
 * Unit tests for voice-only channels, ported from the patch-web
 * `patch-voicetext.js` bundle patch.
 *
 * A server voice channel is stored as a `channels` document with
 * `channel_type: "TextChannel"` plus `voice: Some(..)`, so the client renders the
 * same chat page for it as for a text channel — message list, search panel,
 * pinned-message panel and composer underneath the call card. The port gates
 * those blocks on `isVoiceOnly(channel)`, keeps the header's name, member count,
 * call button, settings button and member sidebar, and marks `<main>` with
 * `data-stoat-voice-only` so patch-cardresize.js can dock the floating card
 * against it.
 *
 * The chat page's dependencies are mocked and the components are rendered into
 * jsdom, so no client, router, voice or lingui instance is needed. The
 * `@vitest-environment` docblock above keeps jsdom to this file; every other
 * suite runs in node.
 */
import { Accessor, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { Channel } from "@stoat/lib";

import { TextChannel } from "./text/TextChannel";

/**
 * The probe components read `props` outside a tracked scope on purpose: they exist
 * to be found in the rendered output, not to react to their props.
 */
/* eslint-disable solid/reactivity */

/**
 * Props the channel page header stub records, so a sidebar test can drive the
 * sidebar state the header toggles.
 */
const header = vi.hoisted(() => ({
  setSidebarState: undefined as ((state: unknown) => void) | undefined,
}));

/**
 * Every chat page dependency. The mock factories are hoisted above the imports,
 * so each one resolves `h` itself instead of closing over the import.
 */
vi.mock("@lingui/solid/macro", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    Trans: (props: { children?: unknown }) =>
      h("span", { "data-probe": "trans" }, props.children),
    useLingui: () => ({ t: (message: string) => message }),
  };
});

vi.mock("@revolt/app", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    Messages: () => h("div", { "data-probe": "messages" }),
    DraftMessages: () => h("div", { "data-probe": "draft-messages" }),
  };
});

vi.mock("@revolt/client", () => ({
  useClient: () => () => ({ channelUnreads: new Map() }),
}));

vi.mock("@revolt/common", () => ({
  getChannelIcon: () => "tag",
  useDevice: () => ({ layout: () => "desktop" }),
}));

vi.mock("@revolt/keybinds", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    KeybindAction: {
      CHAT_JUMP_END: "CHAT_JUMP_END",
      CLOSE_SIDEBAR: "CLOSE_SIDEBAR",
    },
    Keybind: (props: { keybind?: string }) =>
      h("div", { "data-probe": "keybind", "data-keybind": props.keybind }),
    createKeybind: () => undefined,
  };
});

vi.mock("@revolt/markdown", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    TextWithEmoji: (props: { content?: unknown }) =>
      h("span", { "data-probe": "emoji-text" }, props.content),
  };
});

vi.mock("@revolt/modal", () => ({
  useModals: () => ({ openModal: () => undefined }),
}));

vi.mock("@revolt/rtc", () => ({
  useVoice: () => ({ showCard: () => false, connect: () => undefined }),
}));

vi.mock("@revolt/routing", () => ({
  useNavigate: () => () => undefined,
  useSmartParams: () => () => ({ messageId: undefined }),
}));

vi.mock("@revolt/state", () => ({
  useState: () => ({
    appDrawer: () => undefined,
    layout: {
      getSectionState: () => false,
      toggleSectionState: () => undefined,
      setSectionState: () => undefined,
    },
  }),
}));

vi.mock("@revolt/state/stores/Layout", () => ({
  LAYOUT_SECTIONS: {
    PRIMARY_SIDEBAR: "PRIMARY_SIDEBAR",
    MEMBER_SIDEBAR: "MEMBER_SIDEBAR",
  },
}));

vi.mock("@revolt/ui", async () => {
  const { default: h } = await import("solid-js/h");
  const { HookScope } =
    await import("@revolt/ui/components/utils/selectorHooks");
  return {
    BelowFloatingHeader: () =>
      h("div", { "data-probe": "below-floating-header" }),
    Button: (props: { children?: unknown }) =>
      h("button", { "data-probe": "button" }, props.children),
    Header: (props: { children?: unknown }) =>
      h("div", { "data-probe": "header" }, props.children),
    HookScope,
    IconButton: (props: { children?: unknown }) =>
      h("button", { "data-probe": "icon-button" }, props.children),
    NewMessages: () => h("div", { "data-probe": "new-messages" }),
    NonBreakingText: (props: { children?: unknown }) =>
      h("span", { "data-probe": "non-breaking-text" }, props.children),
    OverflowingText: (props: { children?: unknown }) =>
      h("span", { "data-probe": "overflowing-text" }, props.children),
    Spacer: () => h("div", { "data-probe": "spacer" }),
    Symbol: (props: { children?: unknown }) =>
      h("span", { "data-probe": "symbol" }, props.children),
    Text: (props: { children?: unknown }) =>
      h("span", { "data-probe": "text" }, props.children),
    UserStatus: () => h("span", { "data-probe": "user-status" }),
    main: () => "",
    typography: () => "typography",
  };
});

vi.mock(
  "@revolt/ui/components/features/voice/callCard/VoiceCallCard",
  async () => {
    const { default: h } = await import("solid-js/h");
    return {
      VoiceChannelCallCardMount: () => h("div", { "data-probe": "call-card" }),
    };
  },
);

vi.mock("styled-system/css", () => ({
  cva: () => () => "",
  css: () => "",
}));

vi.mock("styled-system/jsx", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    styled: (tag: string) => (props: Record<string, unknown>) => h(tag, props),
  };
});

vi.mock("./ChannelHeader", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    ChannelHeader: (props: { setSidebarState?: (state: unknown) => void }) => {
      header.setSidebarState = props.setSidebarState;
      return h("div", { "data-probe": "channel-header" });
    },
  };
});

vi.mock("./common/CommonHeader", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    HeaderIcon: (props: { children?: unknown }) =>
      h("span", { "data-probe": "header-icon" }, props.children),
  };
});

vi.mock("./text/Composition", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    MessageComposition: () => h("div", { "data-probe": "composer" }),
  };
});

vi.mock("./text/largeServer", () => ({ isLargeServer: () => false }));

vi.mock("./text/MemberSidebar", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    MemberSidebar: () => h("div", { "data-probe": "member-sidebar" }),
  };
});

vi.mock("./text/TextSearchSidebar", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    TextSearchSidebar: () => h("div", { "data-probe": "search-sidebar" }),
  };
});

/**
 * `use:scrollable` and `use:floating` compile down to a reference to the
 * directive, which a vite build resolves against the bundle scope. Rendering the
 * components directly leaves them unbound, so the tests stand them in for.
 */
vi.stubGlobal("scrollable", () => undefined);
vi.stubGlobal("floating", () => undefined);

/**
 * A channel good enough for the chat page: every field the components read, with
 * the overrides a test needs.
 */
function fakeChannel(overrides: Record<string, unknown> = {}): Channel {
  return {
    id: "!channel",
    type: "TextChannel",
    isVoice: false,
    name: "text",
    description: undefined,
    unread: false,
    lastMessageId: undefined,
    server: undefined,
    serverId: undefined,
    recipient: undefined,
    havePermission: () => true,
    orPermission: () => false,
    ack: () => undefined,
    ...overrides,
  } as unknown as Channel;
}

/**
 * Render the chat page for a channel and return the container, the `<main>` it
 * drew, and the symbols the header drew.
 */
function renderChannel(channel: Channel) {
  const container = document.createElement("div");
  document.body.append(container);
  render(() => TextChannel({ channel }), container);

  return {
    container,
    main: container.querySelector("main"),
    symbols: [...container.querySelectorAll('[data-probe="symbol"]')].map(
      (symbol) => symbol.textContent,
    ),
  };
}

/**
 * Render the chat page for a channel that can change, with the props object the
 * JSX transform builds: a getter instead of a value, so the effect over
 * `props.channel` is tracked.
 */
function renderChannelSignal(channel: Accessor<Channel>) {
  const container = document.createElement("div");
  document.body.append(container);
  render(
    () =>
      TextChannel({
        get channel() {
          return channel();
        },
      }),
    container,
  );

  return container;
}

/**
 * Let the reactive flush and the render refs settle.
 */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * The real header, not the stub the chat page renders
 */
const { ChannelHeader: RealChannelHeader } =
  await vi.importActual<typeof import("./ChannelHeader")>("./ChannelHeader");

afterEach(() => {
  document.body.replaceChildren();
});

describe("isVoiceOnly", () => {
  test("a text channel with a voice document", async () => {
    const { isVoiceOnly } = await import("./voiceOnly");
    expect(isVoiceOnly(fakeChannel({ isVoice: true }))).toBe(true);
  });

  test("a text channel without one", async () => {
    const { isVoiceOnly } = await import("./voiceOnly");
    expect(isVoiceOnly(fakeChannel())).toBe(false);
    expect(isVoiceOnly(fakeChannel({ isVoice: undefined }))).toBe(false);
  });

  test("a DM, group or saved-messages channel", async () => {
    const { isVoiceOnly } = await import("./voiceOnly");
    expect(
      isVoiceOnly(fakeChannel({ type: "DirectMessage", isVoice: true })),
    ).toBe(false);
    expect(isVoiceOnly(fakeChannel({ type: "Group", isVoice: true }))).toBe(
      false,
    );
    expect(
      isVoiceOnly(fakeChannel({ type: "SavedMessages", isVoice: true })),
    ).toBe(false);
  });

  test("nothing, and a channel that throws", async () => {
    const { isVoiceOnly } = await import("./voiceOnly");
    expect(isVoiceOnly(undefined)).toBe(false);
    expect(isVoiceOnly(null)).toBe(false);

    const throwing = {
      get type() {
        throw new Error("no such channel");
      },
    } as unknown as Channel;
    expect(isVoiceOnly(throwing)).toBe(false);
  });
});

describe("hasUnreadAttention", () => {
  test("an unread text channel keeps its attention", async () => {
    const { hasUnreadAttention } = await import("./voiceOnly");
    expect(hasUnreadAttention(fakeChannel({ unread: true }))).toBe(true);
  });

  test("an unread voice channel loses it", async () => {
    const { hasUnreadAttention } = await import("./voiceOnly");
    expect(
      hasUnreadAttention(fakeChannel({ unread: true, isVoice: true })),
    ).toBe(false);
  });

  test("a DM, group or saved-messages channel keeps it, however much it is a call", async () => {
    const { hasUnreadAttention } = await import("./voiceOnly");
    for (const type of ["DirectMessage", "Group", "SavedMessages"]) {
      expect(
        hasUnreadAttention(fakeChannel({ type, isVoice: true, unread: true })),
      ).toBe(true);
    }
  });

  test("a channel nothing is unread in", async () => {
    const { hasUnreadAttention } = await import("./voiceOnly");
    expect(hasUnreadAttention(fakeChannel())).toBe(false);
    expect(hasUnreadAttention(undefined)).toBe(false);
    expect(hasUnreadAttention(null)).toBe(false);
  });

  test("a channel whose fields throw", async () => {
    const { hasUnreadAttention } = await import("./voiceOnly");
    expect(
      hasUnreadAttention({
        get type() {
          throw new Error("no such channel");
        },
        get unread() {
          throw new Error("no such channel");
        },
      } as unknown as Channel),
    ).toBe(false);
  });
});

describe("unreadMentionCount", () => {
  test("a text channel mentions someone", async () => {
    const { unreadMentionCount } = await import("./voiceOnly");
    expect(
      unreadMentionCount(
        fakeChannel({ mentions: new Set(["!user", "!other"]) }),
      ),
    ).toBe(2);
  });

  test("a voice-only channel keeps its mentions out of the sidebar", async () => {
    const { unreadMentionCount } = await import("./voiceOnly");
    expect(
      unreadMentionCount(
        fakeChannel({
          isVoice: true,
          mentions: new Set(["!user"]),
        }),
      ),
    ).toBeUndefined();
  });

  test("no mentions, an empty set, nothing and a channel that throws", async () => {
    const { unreadMentionCount } = await import("./voiceOnly");
    expect(unreadMentionCount(fakeChannel())).toBeUndefined();
    expect(unreadMentionCount(fakeChannel({ mentions: new Set() }))).toBe(
      undefined,
    );
    expect(unreadMentionCount(undefined)).toBeUndefined();
    expect(
      unreadMentionCount({
        get type() {
          throw new Error("no such channel");
        },
        get mentions() {
          throw new Error("no such channel");
        },
      } as unknown as Channel),
    ).toBeUndefined();
  });
});

describe("window.__stoatVoiceOnly", () => {
  test("is installed on import", async () => {
    await import("./voiceOnly");
    expect(typeof window.__stoatVoiceOnly).toBe("function");
    expect(window.__stoatVoiceOnly!(fakeChannel({ isVoice: true }))).toBe(true);
    expect(window.__stoatVoiceOnly!(fakeChannel())).toBe(false);
    expect(window.__stoatVoiceOnly!(undefined)).toBe(false);
  });

  test("keeps an earlier installation", async () => {
    const earlier = vi.fn(() => true);
    window.__stoatVoiceOnly = earlier;

    vi.resetModules();
    await import("./voiceOnly");

    expect(window.__stoatVoiceOnly).toBe(earlier);
  });
});

describe("setVoiceOnlyMarker", () => {
  test("marks and unmarks the element", async () => {
    const { setVoiceOnlyMarker, VOICE_ONLY_MARKER } =
      await import("./voiceOnly");
    const main = document.createElement("main");
    document.body.append(main);

    setVoiceOnlyMarker(main, fakeChannel({ isVoice: true }));
    expect(main.hasAttribute(VOICE_ONLY_MARKER)).toBe(true);
    expect(main.getAttribute(VOICE_ONLY_MARKER)).toBe("");

    setVoiceOnlyMarker(main, fakeChannel());
    expect(main.hasAttribute(VOICE_ONLY_MARKER)).toBe(false);
  });
});

describe("the channel page", () => {
  test("a voice channel draws no chat", async () => {
    const { container } = renderChannel(fakeChannel({ isVoice: true }));
    await flush();

    expect(container.querySelector('[data-probe="messages"]')).toBeNull();
    expect(container.querySelector('[data-probe="composer"]')).toBeNull();
    expect(
      container.querySelector("main")!.hasAttribute("data-stoat-voice-only"),
    ).toBe(true);
  });

  test("a text channel draws the chat", async () => {
    const { container } = renderChannel(fakeChannel());
    await flush();

    expect(container.querySelector('[data-probe="messages"]')).not.toBeNull();
    expect(container.querySelector('[data-probe="composer"]')).not.toBeNull();
    expect(
      container.querySelector("main")!.hasAttribute("data-stoat-voice-only"),
    ).toBe(false);
  });

  test("the marker follows the open channel", async () => {
    const [channel, setChannel] = createSignal<Channel>(
      fakeChannel({ isVoice: true }),
    );
    const container = renderChannelSignal(channel);
    await flush();

    const main = container.querySelector("main")!;
    expect(main.hasAttribute("data-stoat-voice-only")).toBe(true);

    setChannel(fakeChannel());
    await flush();
    expect(main.hasAttribute("data-stoat-voice-only")).toBe(false);
  });

  test("the no-history fallback stays out of a voice channel", async () => {
    const noHistory = {
      server: { previewRoles: true },
      havePermission: () => false,
    };

    const voiceOnly = renderChannel(
      fakeChannel({ ...noHistory, isVoice: true }),
    );
    expect(voiceOnly.container.querySelector('[data-probe="text"]')).toBeNull();

    const text = renderChannel(fakeChannel(noHistory));
    expect(text.container.querySelector('[data-probe="text"]')).not.toBeNull();
  });

  test("the pins and search panels stay out of a voice channel", async () => {
    const { container } = renderChannel(
      fakeChannel({ isVoice: true, serverId: "!server" }),
    );
    await flush();
    header.setSidebarState!({ state: "pins" });
    await flush();
    expect(container.querySelector('[data-probe="search-sidebar"]')).toBeNull();

    header.setSidebarState!({ state: "search", query: "hello" });
    await flush();
    expect(container.querySelector('[data-probe="search-sidebar"]')).toBeNull();
  });

  test("the pins and search panels draw on a text channel", async () => {
    const { container } = renderChannel(fakeChannel({ serverId: "!server" }));
    await flush();
    header.setSidebarState!({ state: "pins" });
    await flush();
    expect(
      container.querySelector('[data-probe="search-sidebar"]'),
    ).not.toBeNull();

    header.setSidebarState!({ state: "search", query: "hello" });
    await flush();
    expect(
      container.querySelector('[data-probe="search-sidebar"]'),
    ).not.toBeNull();
  });
});

describe("the channel header", () => {
  const renderHeader = (channel: Channel) => {
    const container = document.createElement("div");
    document.body.append(container);
    render(
      () =>
        RealChannelHeader({
          channel,
          sidebarState: () => ({ state: "default" }),
          setSidebarState: () => undefined,
        }),
      container,
    );
    return {
      container,
      symbols: [...container.querySelectorAll('[data-probe="symbol"]')].map(
        (symbol) => symbol.textContent,
      ),
      search: container.querySelector("input"),
    };
  };

  test("a text channel keeps the pins button and the search box", () => {
    const { symbols, search } = renderHeader(fakeChannel());

    expect(symbols).toContain("keep");
    expect(search).not.toBeNull();
  });

  test("a voice channel hides them, and keeps the rest of the header", () => {
    const { symbols, search } = renderHeader(
      fakeChannel({
        isVoice: true,
        serverId: "!server",
        orPermission: () => true,
      }),
    );

    expect(symbols).not.toContain("keep");
    expect(search).toBeNull();
    expect(symbols).toContain("tag");
    expect(symbols).toContain("call");
    expect(symbols).toContain("settings");
    expect(symbols).toContain("group");
  });
});
