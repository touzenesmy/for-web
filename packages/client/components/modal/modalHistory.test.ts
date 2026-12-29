import { describe, expect, test, vi } from "vitest";

import {
  type ModalHistoryWindow,
  MODAL_HISTORY_STATE,
  ModalHistory,
} from "./modalHistory";

function fakeWindow() {
  const listeners: (() => void)[] = [];
  const pushState = vi.fn();
  const back = vi.fn();
  const history = { state: null as unknown, pushState, back };
  pushState.mockImplementation((data: unknown) => {
    history.state = data;
  });
  back.mockImplementation(() => {
    history.state = null;
  });
  const win: ModalHistoryWindow = {
    history,
    addEventListener: (_type, listener) => {
      listeners.push(listener);
    },
  };
  return {
    win,
    pushState,
    back,
    pop() {
      for (const listener of listeners) listener();
    },
  };
}

describe("ModalHistory", () => {
  test("the first open modal owns one history entry", () => {
    const fake = fakeWindow();
    const onBack = vi.fn();
    const history = new ModalHistory(onBack, fake.win);

    history.open();
    history.open();

    expect(fake.pushState).toBeCalledTimes(1);
    expect(fake.pushState).toBeCalledWith({ [MODAL_HISTORY_STATE]: true }, "");
    expect(history.isActive).toBe(true);
    expect(onBack).toBeCalledTimes(0);
  });

  test("Back consumes the entry and closes the stack once", () => {
    const fake = fakeWindow();
    const onBack = vi.fn();
    const history = new ModalHistory(onBack, fake.win);

    history.open();
    fake.pop();
    expect(onBack).toBeCalledTimes(1);
    expect(history.isActive).toBe(false);

    fake.pop();
    expect(onBack).toBeCalledTimes(1);
    expect(fake.back).toBeCalledTimes(0);
  });

  test("closing the last modal from the UI pops the marker entry", () => {
    const fake = fakeWindow();
    const onBack = vi.fn();
    const history = new ModalHistory(onBack, fake.win);

    history.open();
    history.close();
    expect(fake.back).toBeCalledTimes(1);
    expect(history.isActive).toBe(false);

    // the popstate triggered by that back() must not close another modal
    fake.pop();
    expect(onBack).toBeCalledTimes(0);
  });

  test("closing does not pop an entry the modal no longer owns", () => {
    const fake = fakeWindow();
    const onBack = vi.fn();
    const history = new ModalHistory(onBack, fake.win);

    history.open();
    // the app navigated while the modal was open: current state is not ours
    fake.win.history.state = { other: true };
    history.close();

    expect(fake.back).toBeCalledTimes(0);
    expect(history.isActive).toBe(false);
    fake.pop();
    expect(onBack).toBeCalledTimes(0);
  });

  test("close without an open modal does nothing", () => {
    const fake = fakeWindow();
    const history = new ModalHistory(vi.fn(), fake.win);

    history.close();
    expect(fake.back).toBeCalledTimes(0);
  });

  test("a window without history stays inactive", () => {
    const history = new ModalHistory(vi.fn(), undefined);
    history.open();
    expect(history.isActive).toBe(false);
    history.close();
  });

  test("a failed pushState leaves the history inactive", () => {
    const fake = fakeWindow();
    fake.pushState.mockImplementation(() => {
      throw new Error("quota");
    });
    const onBack = vi.fn();
    const history = new ModalHistory(onBack, fake.win);

    history.open();
    expect(history.isActive).toBe(false);
    fake.pop();
    expect(onBack).toBeCalledTimes(0);
  });
});
