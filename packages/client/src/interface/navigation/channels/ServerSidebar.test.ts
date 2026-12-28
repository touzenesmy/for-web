/**
 * @vitest-environment jsdom
 *
 * Unit tests for the unread attention the server sidebar draws on a channel entry.
 *
 * A voice-only channel is a `TextChannel` carrying a `voice` document, so it sits in
 * the sidebar next to text channels and would inherit their unread styling: the alert
 * dot, the bolded entry, `[data-unread]`/`[data-mentions]` for the unread callout, and
 * the unread flag that drags a channel into view inside a collapsed category. The
 * sidebar asks `hasUnreadAttention` and `unreadMentionCount` from
 * `../../channels/voiceOnly` before drawing any of it, so a voice-only channel stays
 * as plain as a read one while a text channel keeps all of it.
 *
 * The sidebar's dependencies are mocked and the real `ServerSidebar`, `Category` and
 * `Entry` render into jsdom. `MenuButton` records the props each entry hands it onto the
 * anchor, so a test reads the alert, the attention and the two data attributes off the
 * rendered row. The `@vitest-environment` docblock above keeps jsdom to this file; every
 * other suite runs in node.
 */
import { render } from "solid-js/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { Channel, Server } from "@stoat/lib";

import { ServerSidebar } from "./ServerSidebar";

/**
 * The probe components read `props` outside a tracked scope on purpose: they exist to be
 * found in the rendered output, not to react to their props.
 */
/* eslint-disable solid/reactivity */

/**
 * Sidebar state a test drives: which categories are open, which channels are muted, and
 * which channel the call is in.
 */
const sidebar = vi.hoisted(() => ({
  openSections: new Set<string>(),
  mutedChannels: new Set<string>(),
  inCall: undefined as string | undefined,
}));

/**
 * The props `MenuButton` takes, and the two it spreads onto the anchor.
 */
interface MenuButtonProps {
  href?: string;
  attention?: string;
  alert?: number | boolean;
  children?: unknown;
  "data-unread"?: string;
  "data-mentions"?: number;
}

/**
 * The props the two `Draggable`s take: the rows they lay out, and the render function
 * each one hands back an entry to.
 */
interface DraggableProps {
  items?: unknown[];
  children?: (entry: {
    item: unknown;
    dragDisabled: () => boolean;
    setDragDisabled: (value: boolean) => void;
  }) => unknown;
}

vi.mock("@lingui/solid/macro", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    Plural: () => h("span", { "data-probe": "plural" }),
    Trans: (props: { children?: unknown }) =>
      h("span", { "data-probe": "trans" }, props.children),
    useLingui: () => ({ t: (message: string) => message }),
  };
});

vi.mock("@revolt/client", () => ({
  useClient: () => () => ({ channels: new Map() }),
}));

vi.mock("@revolt/common", () => ({
  getChannelIcon: () => "tag",
  useDevice: () => ({ isMobile: false, hasCoarsePointer: false }),
}));

vi.mock("@revolt/keybinds", () => ({
  KeybindAction: {
    CHAT_MARK_SERVER_AS_READ: "CHAT_MARK_SERVER_AS_READ",
    NAVIGATION_CHANNEL_DOWN: "NAVIGATION_CHANNEL_DOWN",
    NAVIGATION_CHANNEL_UP: "NAVIGATION_CHANNEL_UP",
  },
  createKeybind: () => undefined,
}));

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

vi.mock("@revolt/routing", () => ({
  useNavigate: () => () => undefined,
}));

vi.mock("@revolt/rtc", () => ({
  useVoice: () => ({
    channel: () => (sidebar.inCall ? { id: sidebar.inCall } : undefined),
    connect: () => undefined,
  }),
  isDoubleClickJoinAvailable: () => false,
  shouldJoinOnDoubleClick: () => false,
}));

vi.mock("@revolt/state", () => ({
  useState: () => ({
    appDrawer: () => undefined,
    layout: {
      getSectionState: (id: string) => sidebar.openSections.has(id),
      toggleSectionState: () => undefined,
      setSectionState: () => undefined,
    },
    notifications: {
      isChannelMuted: (channel: Channel) =>
        sidebar.mutedChannels.has(channel.id),
    },
    voice: { joinOnDoubleClick: false },
  }),
}));

vi.mock("@revolt/ui", async () => {
  const { default: h } = await import("solid-js/h");
  const { HookScope } =
    await import("@revolt/ui/components/utils/selectorHooks");
  return {
    Button: (props: { children?: unknown }) =>
      h("button", { "data-probe": "button" }, props.children),
    Column: (props: { children?: unknown }) =>
      h("div", { "data-probe": "column" }, props.children),
    Draggable: (props: DraggableProps) =>
      h(
        "div",
        { "data-probe": "draggable" },
        (props.items ?? []).map((item) =>
          props.children?.({
            item,
            dragDisabled: () => false,
            setDragDisabled: () => undefined,
          }),
        ),
      ),
    Header: (props: { children?: unknown }) =>
      h("div", { "data-probe": "header" }, props.children),
    HookScope,
    IconButton: (props: { children?: unknown }) =>
      h("button", { "data-probe": "icon-button" }, props.children),
    MenuButton: (props: MenuButtonProps) =>
      h(
        "a",
        {
          "data-probe": "menu-button",
          "data-channel": String(props.href).split("/channel/").pop(),
          "data-attention": props.attention,
          "data-alert": props.alert ? "yes" : undefined,
          "data-unread": props["data-unread"],
          "data-mentions": props["data-mentions"],
        },
        props.children,
      ),
    OverflowingText: (props: { children?: unknown }) =>
      h("span", { "data-probe": "overflowing-text" }, props.children),
    Row: (props: { children?: unknown }) =>
      h("div", { "data-probe": "row" }, props.children),
    Symbol: (props: { children?: unknown }) =>
      h("span", { "data-probe": "symbol" }, props.children),
    Text: (props: { children?: unknown }) =>
      h("span", { "data-probe": "text" }, props.children),
    Tooltip: (props: { children?: unknown }) =>
      h("span", { "data-probe": "tooltip" }, props.children),
    typography: Object.assign(() => "typography", { raw: () => ({}) }),
  };
});

vi.mock("@revolt/ui/components/features/navigation/UnreadCallout", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    UnreadCallout: () => h("div", { "data-probe": "unread-callout" }),
  };
});

vi.mock(
  "@revolt/ui/components/features/voice/VoiceChannelPreview",
  async () => {
    const { default: h } = await import("solid-js/h");
    return {
      VoiceChannelPreview: () => h("div", { "data-probe": "voice-preview" }),
    };
  },
);

vi.mock("@revolt/ui/components/utils/Draggable", () => ({
  createDragHandle: () => ({}),
}));

vi.mock("./ViewAsBanner", async () => {
  const { default: h } = await import("solid-js/h");
  return {
    ViewAsBanner: () => h("div", { "data-probe": "view-as-banner" }),
  };
});

/**
 * `use:invisibleScrollable` and `use:floating` compile down to a reference to the
 * directive, which a vite build resolves against the bundle scope. Rendering the
 * sidebar directly leaves them unbound, so the tests stand them in for.
 */
vi.stubGlobal("floating", () => undefined);
vi.stubGlobal("invisibleScrollable", () => undefined);

type ServerSidebarProps = Parameters<typeof ServerSidebar>[0];

/**
 * The sidebar hands this to `use:floating` on every row it can right-click. No test opens a
 * menu, so the stub answers with an empty floating config.
 */
const menuGenerator: ServerSidebarProps["menuGenerator"] = () => ({});

/**
 * A channel good enough for a sidebar entry, with the overrides a test needs.
 */
function fakeChannel(overrides: Record<string, unknown> = {}): Channel {
  return {
    id: "!channel",
    type: "TextChannel",
    isVoice: false,
    name: "channel",
    description: undefined,
    unread: false,
    mentions: undefined,
    lastMessageId: undefined,
    server: undefined,
    serverId: "!server",
    recipient: undefined,
    icon: undefined,
    iconURL: undefined,
    havePermission: () => true,
    orPermission: () => false,
    ack: () => undefined,
    ...overrides,
  } as unknown as Channel;
}

/**
 * A server holding every channel given, split across categories by channel id. The
 * first category is the default one, which always lists all of its channels.
 */
function fakeServer(
  channels: Channel[],
  categories: Record<string, string[]>,
): Server {
  return {
    id: "!server",
    name: "Server",
    channels,
    channelIds: channels.map((channel) => channel.id),
    categories: Object.entries(categories).map(([id, channels]) => ({
      id,
      title: id,
      channels,
    })),
    banner: undefined,
    bannerURL: undefined,
    flags: undefined,
    previewRoles: false,
    readOnly: false,
    unread: false,
    ack: () => undefined,
    edit: () => undefined,
    havePermission: () => true,
    orPermission: () => false,
  } as unknown as Server;
}

/**
 * Render the sidebar for a set of channels and return the container it drew. The open
 * channel, when given, is the one the sidebar marks selected.
 */
function renderSidebar(
  channels: Channel[],
  categories: Record<string, string[]>,
  channelId?: string,
) {
  const container = document.createElement("div");
  document.body.append(container);
  render(
    () =>
      ServerSidebar({
        server: fakeServer(channels, categories),
        channelId,
        openServerInfo: () => undefined,
        openServerSettings: () => undefined,
        menuGenerator,
      }),
    container,
  );

  return container;
}

/**
 * The channel entries a sidebar drew, in order, with the props each one handed its
 * `MenuButton`: the alert dot, the attention level, and the two attributes the unread
 * callout reads.
 */
function entries(container: ParentNode) {
  return [
    ...container.querySelectorAll<HTMLElement>('[data-probe="menu-button"]'),
  ].map((button) => ({
    channel: button.getAttribute("data-channel"),
    attention: button.getAttribute("data-attention"),
    alert: button.hasAttribute("data-alert"),
    unread: button.hasAttribute("data-unread"),
    mentions: button.getAttribute("data-mentions") ?? undefined,
  }));
}

/**
 * Render a sidebar holding one unread text channel and one unread voice-only channel,
 * both in the default category, and return what each entry drew.
 */
function renderUnreadPair() {
  const text = fakeChannel({ id: "!text", unread: true });
  const voice = fakeChannel({ id: "!voice", unread: true, isVoice: true });
  return renderSidebar([text, voice], { default: ["!text", "!voice"] });
}

afterEach(() => {
  sidebar.openSections.clear();
  sidebar.mutedChannels.clear();
  sidebar.inCall = undefined;
  document.body.replaceChildren();
});

describe("the channel entries", () => {
  test("an unread text channel keeps its dot, its attention, its marker and its mentions", () => {
    const container = renderUnreadPair();

    expect(entries(container)).toEqual([
      {
        channel: "!text",
        attention: "active",
        alert: true,
        unread: true,
        mentions: undefined,
      },
      {
        channel: "!voice",
        attention: "normal",
        alert: false,
        unread: false,
        mentions: undefined,
      },
    ]);
  });

  test("a text channel that mentions someone carries the count through", () => {
    const text = fakeChannel({
      id: "!text",
      unread: true,
      mentions: new Set(["!user", "!other"]),
    });
    const container = renderSidebar([text], { default: ["!text"] });

    expect(entries(container)[0]).toEqual({
      channel: "!text",
      attention: "active",
      alert: true,
      unread: true,
      mentions: "2",
    });
  });

  test("an unread voice-only channel carries no marker and no mention count", () => {
    const voice = fakeChannel({
      id: "!voice",
      unread: true,
      isVoice: true,
      mentions: new Set(["!user"]),
    });
    const container = renderSidebar([voice], { default: ["!voice"] });

    expect(entries(container)[0]).toEqual({
      channel: "!voice",
      attention: "normal",
      alert: false,
      unread: false,
      mentions: undefined,
    });
  });

  test("a voice-only channel with mentions but no unread flag stays plain", () => {
    const voice = fakeChannel({
      id: "!voice",
      isVoice: true,
      mentions: new Set(["!user"]),
    });
    const container = renderSidebar([voice], { default: ["!voice"] });

    expect(entries(container)[0]).toEqual({
      channel: "!voice",
      attention: "normal",
      alert: false,
      unread: false,
      mentions: undefined,
    });
  });

  test("a voice-only channel in the call stays active, unread or not", () => {
    sidebar.inCall = "!voice";
    const voice = fakeChannel({ id: "!voice", isVoice: true, unread: true });
    const container = renderSidebar([voice], { default: ["!voice"] });

    expect(entries(container)[0]).toEqual({
      channel: "!voice",
      attention: "active",
      alert: false,
      unread: false,
      mentions: undefined,
    });
  });

  test("a voice-only channel keeps the muted attention a muted channel gets", () => {
    sidebar.mutedChannels.add("!voice");
    const voice = fakeChannel({ id: "!voice", isVoice: true, unread: true });
    const container = renderSidebar([voice], { default: ["!voice"] });

    expect(entries(container)[0]!.attention).toBe("muted");
  });

  test("the open voice-only channel stays selected and unmarked", () => {
    const voice = fakeChannel({ id: "!voice", unread: true, isVoice: true });
    const container = renderSidebar([voice], { default: ["!voice"] }, "!voice");

    expect(entries(container)[0]).toEqual({
      channel: "!voice",
      attention: "selected",
      alert: false,
      unread: false,
      mentions: undefined,
    });
  });
});

describe("the categories", () => {
  test("an unread channel is dragged into a collapsed category, a voice-only one is not", () => {
    const text = fakeChannel({ id: "!text", unread: true });
    const voice = fakeChannel({ id: "!voice", unread: true, isVoice: true });
    const container = renderSidebar([text, voice], {
      default: [],
      main: ["!text", "!voice"],
    });

    expect(entries(container).map((entry) => entry.channel)).toEqual(["!text"]);
  });

  test("an open category lists its voice-only channel too", () => {
    sidebar.openSections.add("main");
    const text = fakeChannel({ id: "!text", unread: true });
    const voice = fakeChannel({ id: "!voice", unread: true, isVoice: true });
    const container = renderSidebar([text, voice], {
      default: [],
      main: ["!text", "!voice"],
    });

    expect(entries(container).map((entry) => entry.channel)).toEqual([
      "!text",
      "!voice",
    ]);
  });

  test("the open voice-only channel is listed in a collapsed category", () => {
    const voice = fakeChannel({ id: "!voice", unread: true, isVoice: true });
    const container = renderSidebar(
      [voice],
      { default: [], main: ["!voice"] },
      "!voice",
    );

    expect(entries(container).map((entry) => entry.channel)).toEqual([
      "!voice",
    ]);
  });

  test("a DM or group channel keeps its unread styling however much it is a call", () => {
    const group = fakeChannel({
      id: "!group",
      type: "Group",
      isVoice: true,
      unread: true,
      mentions: new Set(["!user"]),
    });
    const container = renderSidebar([group], { default: ["!group"] });

    expect(entries(container)[0]).toEqual({
      channel: "!group",
      attention: "active",
      alert: true,
      unread: true,
      mentions: "1",
    });
  });
});
