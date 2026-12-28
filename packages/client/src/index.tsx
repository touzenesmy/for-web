/**
 * Configure contexts and render App
 */
/**
 * Evaluated before everything else: installs the `window.__stoatVoiceOnly()`
 * voice-channel predicate on import, so it is on `window` before anything
 * renders.
 */
import "./interface/channels/voiceOnly";
/**
 * Evaluated before everything else: installs the `window.__stoatStats()`
 * RTCPeerConnection wrapper on import, so it must run before any other module
 * in the graph can construct a peer connection.
 */
import "./lib/stoatGuards";
import "./lib/stoatStats";
/**
 * Evaluated on import: builds the engine, the panel and the settings slice and
 * installs `window.__stoatSoundboard`, so the call-bar button and the settings
 * row exist before the first render.
 */
import "./lib/stoatSoundboard";
/**
 * Evaluated on import: builds the noise engine and installs
 * `window.__stoatNoise`, `window.__stoatAudioStats` and
 * `window.__stoatNoiseIdle`, so the DeepFilterNet loader is on `window` before
 * the first voice channel opens.
 */
import "./lib/stoatNoise";
/**
 * Evaluated on import: builds the chain runtime and installs `window.__stoatChain`,
 * `window.__stoatPlayback`, `window.__stoatGate`, `window.__stoatGateStatus`,
 * `window.__stoatChainStatus` and `window.__stoatGateMeter`, so the limiter, the
 * gate and the Settings preview meter are on `window` before the first voice
 * channel opens.
 */
import "./lib/stoatNoiseChain";
/**
 * Evaluated on import: builds the Settings card and installs
 * `window.__stoatGateHelper`, so the Input sensitivity card and its meter mount
 * on the Voice settings page as soon as the page renders.
 */
import "./lib/stoatNoiseGateCard";
/**
 * Evaluated on import: builds the trace ring, the admin core, the dialog, the
 * reconnect pill and the sound gate, and installs `window.__stoatTrace`,
 * `window.__stoatTraceUpload`, `window.__stoatVoiceTrace`,
 * `window.__stoatVoiceTraceDump`, `window.__stoatVoiceTraceClear`,
 * `window.__voiceAdmin`, `window.__stoatRejoinPillHide`, `window.__stoatMicBusy`,
 * `window.__stoatMicMark`, `window.__stoatCanPublish`, `window.__stoatSound` and
 * `window.__stoatJoinSound`, so the ring survives a reload and the blips wait for
 * a quiet mic before the first voice channel opens.
 */
import "./lib/stoatVoiceAdmin";
/**
 * Evaluated on import: installs `window.__stoatUpdate`, the desktop update pill,
 * the installing overlay and the Desktop settings channel card, so a source-built
 * entry carries the UI and the deploy-time patch-update stands aside instead of
 * injecting its own copy.
 */
import "./lib/stoatUpdate";
import "./sentry";

import { JSX, createEffect, on, onMount } from "solid-js";
import { render } from "solid-js/web";

import { attachDevtoolsOverlay } from "@solid-devtools/overlay";
import { Navigate, Route, Router, useParams } from "@solidjs/router";
import { PublicBot, PublicChannelInvite } from "@stoat/lib";
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query";
import "material-symbols";
import "mdui/mdui.css";

import FlowCheck from "@revolt/auth/src/flows/FlowCheck";
import FlowConfirmReset from "@revolt/auth/src/flows/FlowConfirmReset";
import FlowCreate from "@revolt/auth/src/flows/FlowCreate";
import FlowDeleteAccount from "@revolt/auth/src/flows/FlowDelete";
import FlowLogin from "@revolt/auth/src/flows/FlowLogin";
import FlowResend from "@revolt/auth/src/flows/FlowResend";
import FlowReset from "@revolt/auth/src/flows/FlowReset";
import FlowVerify from "@revolt/auth/src/flows/FlowVerify";
import { ClientContext, SoundContext, useClient } from "@revolt/client";
import { DeviceContext } from "@revolt/common";
import { I18nProvider } from "@revolt/i18n";
import { InstanceContext } from "@revolt/instance";
import { KeybindContext } from "@revolt/keybinds";
import { ModalContext, ModalRenderer, useModals } from "@revolt/modal";
import { VoiceContext } from "@revolt/rtc";
import { StateContext, SyncWorker, useState } from "@revolt/state";
import {
  FloatingManager,
  LoadTheme,
  SnackbarController,
  SnackbarProvider,
} from "@revolt/ui";

/* @refresh reload */
import "@revolt/ui/styles";

import { AndroidNag } from "./AndroidNag";
import AuthPage from "./Auth";
import Interface from "./Interface";
import "./index.css";
import { DevelopmentPage } from "./interface/Development";
import { Discover } from "./interface/Discover";
import { Friends } from "./interface/Friends";
import { HomePage } from "./interface/Home";
import { ServerHome } from "./interface/ServerHome";
import { ChannelPage } from "./interface/channels/ChannelPage";
import { installDiagnostics } from "./lib/diagnostics";
import "./serviceWorkerInterface";

attachDevtoolsOverlay();

/** The Diagnostics panel, its launcher button and the Ctrl+Shift+D keybind */
installDiagnostics();

/**
 * Redirect PWA start to the last active path
 */
function PWARedirect() {
  const state = useState();
  return <Navigate href={state.layout.getLastActivePath()} />;
}

/**
 * Open settings and redirect to last active path
 */
function SettingsRedirect() {
  const { openModal } = useModals();

  onMount(() => openModal({ type: "settings", config: "user" }));
  return <PWARedirect />;
}

/**
 * Open invite and redirect to last active path
 */
function InviteRedirect() {
  const params = useParams();
  const client = useClient();
  const { openModal, showError } = useModals();

  onMount(() => {
    if (params.code) {
      client()
        // TODO: add a helper to stoat.js for this
        .api.get(`/invites/${params.code as ""}`)
        .then((invite) => PublicChannelInvite.from(client(), invite))
        .then((invite) => openModal({ type: "invite", invite }))
        .catch(showError);
    }
  });

  return <PWARedirect />;
}

/**
 * Open bot invite and redirect to last active path
 */
function BotRedirect() {
  const params = useParams();
  const client = useClient();
  const { openModal, showError } = useModals();

  onMount(() => {
    if (params.code) {
      client()
        // TODO: add a helper to stoat.js for this
        .api.get(`/bots/${params.code as ""}/invite`)
        .then((invite) => new PublicBot(client(), invite))
        .then((invite) => openModal({ type: "add_bot", invite }))
        .catch(showError);
    }
  });

  return <PWARedirect />;
}

/**
 * Drop cached queries whenever the active client is replaced, so they no longer
 * hold into old data.
 */
function QueryCacheReset(props: { client: QueryClient }) {
  const client = useClient();
  createEffect(on(client, () => props.client.clear(), { defer: true }));
  return null;
}

function MountContext(props: { children?: JSX.Element }) {
  const client = new QueryClient();

  return (
    <StateContext>
      <KeybindContext>
        <ModalContext>
          <ClientContext preLoad={<LoadTheme />}>
            <SoundContext>
              <VoiceContext>
                <QueryClientProvider client={client}>
                  <QueryCacheReset client={client} />
                  {props.children}
                  <ModalRenderer />
                  <FloatingManager />
                  <AndroidNag />
                </QueryClientProvider>
              </VoiceContext>
            </SoundContext>
            <SyncWorker />
          </ClientContext>
        </ModalContext>
      </KeybindContext>
    </StateContext>
  );
}

const routes = () => (
  <Route component={MountContext}>
    <Route path="/login" component={AuthPage as never}>
      <Route path="/delete/:token" component={FlowDeleteAccount} />
      <Route path="/check" component={FlowCheck} />
      <Route path="/create" component={FlowCreate} />
      <Route path="/create/:code" component={FlowCreate} />
      <Route path="/auth" component={FlowLogin} />
      <Route path="/resend" component={FlowResend} />
      <Route path="/reset" component={FlowReset} />
      <Route path="/verify/:token" component={FlowVerify} />
      <Route path="/reset/:token" component={FlowConfirmReset} />
      <Route path="/*" component={FlowLogin} />
    </Route>
    <Route path="/" component={Interface as never}>
      <Route path="/pwa" component={PWARedirect} />
      <Route path="/dev" component={DevelopmentPage} />
      <Route path="/discover/*" component={Discover} />
      <Route path="/settings" component={SettingsRedirect} />
      <Route path="/invite/:code" component={InviteRedirect} />
      <Route path="/bot/:code" component={BotRedirect} />
      <Route path="/friends" component={Friends} />
      <Route path="/server/:server/*">
        <Route path="/channel/:channel/*" component={ChannelPage} />
        <Route path="/*" component={ServerHome} />
      </Route>
      <Route path="/channel/:channel/*" component={ChannelPage} />
      <Route path="/*" component={HomePage} />
    </Route>
  </Route>
);

const snackbarCtrl = new SnackbarController();

/**
 * Move into top window if the client was loaded inside itself
 */
function escapeSelfEmbed() {
  if (window.self === window.top) return false;

  try {
    // reading a cross-origin parent's location throws, leave those embeds be
    if (window.top!.location.origin !== window.location.origin) return false;
  } catch {
    return false;
  }

  window.top!.location.href = window.location.href;
  return true;
}

if (!escapeSelfEmbed())
  render(
    () => (
      <DeviceContext>
        <I18nProvider>
          <SnackbarProvider controller={snackbarCtrl}>
            <Router>
              <Route path="/i/:host" component={InstanceContext}>
                {routes()}
              </Route>
              <Route path="/" component={InstanceContext}>
                {routes()}
              </Route>
            </Router>
            {/* <ReportBug /> */}
          </SnackbarProvider>
        </I18nProvider>
      </DeviceContext>
    ),
    document.getElementById("root") as HTMLElement,
  );
