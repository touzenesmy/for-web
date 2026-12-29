/**
 * History entry for the open modal stack.
 *
 * Modals are overlays with no route of their own, so on a phone the browser /
 * Android hardware Back button fell through to the page underneath (navigating
 * a channel back behind the open Settings modal) or left the app. The first
 * open modal pushes one marker entry on the current URL: Back consumes that
 * entry and fires popstate, which closes the whole open modal stack while the
 * page stays put. Closing the last modal from the UI pops the marker entry
 * again — only when it is still the current entry, so a modal that navigated
 * the app before closing cannot have that navigation undone by the cleanup.
 */
export const MODAL_HISTORY_STATE = "stoatModal";

/** The slice of the browser window the history sync touches */
export interface ModalHistoryWindow {
  history: {
    state: unknown;
    pushState: (data: unknown, unused: string) => void;
    back: () => void;
  };
  addEventListener: (type: "popstate", listener: () => void) => void;
}

const browserWindow = (): ModalHistoryWindow | undefined =>
  typeof window === "undefined"
    ? undefined
    : (window as unknown as ModalHistoryWindow);

export class ModalHistory {
  private active = false;
  private listening = false;

  constructor(
    private readonly onBack: () => void,
    private readonly win: ModalHistoryWindow | undefined = browserWindow(),
  ) {}

  private readonly handlePopState = () => {
    if (!this.active) return;
    this.active = false;
    this.onBack();
  };

  /** The first modal opened: own a history entry for the whole open stack */
  open(): void {
    if (this.active || !this.win) return;
    this.active = true;
    if (!this.listening) {
      this.listening = true;
      this.win.addEventListener("popstate", this.handlePopState);
    }
    try {
      this.win.history.pushState({ [MODAL_HISTORY_STATE]: true }, "");
    } catch {
      this.active = false;
    }
  }

  /** The last modal closed from the UI: pop the marker entry when current */
  close(): void {
    if (!this.active || !this.win) return;
    this.active = false;
    try {
      const state = this.win.history.state as Record<string, unknown> | null;
      if (state && state[MODAL_HISTORY_STATE]) this.win.history.back();
    } catch {
      /* history.state may be unavailable */
    }
  }

  /** Whether the open modal stack currently owns a history entry */
  get isActive(): boolean {
    return this.active;
  }
}
