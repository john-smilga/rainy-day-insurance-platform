import { describe, expect, it, vi } from "vitest";
import { onPageReturn } from "./page-return";

/** A made-up window and document. */
function page(visibilityState = "visible") {
  const document = Object.assign(new EventTarget(), { visibilityState });
  return { window: new EventTarget(), document };
}

const shown = (persisted: boolean) => Object.assign(new Event("pageshow"), { persisted });

describe("onPageReturn", () => {
  it("rechecks when the tab comes to the front, not when it goes to the back", () => {
    const events = page();
    const recheck = vi.fn();
    onPageReturn(events, recheck);
    events.document.dispatchEvent(new Event("visibilitychange"));
    expect(recheck).toHaveBeenCalledTimes(1);
    events.document.visibilityState = "hidden";
    events.document.dispatchEvent(new Event("visibilitychange"));
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  it("rechecks when the browser shows the page from its cache, not on a normal load", () => {
    const events = page();
    const recheck = vi.fn();
    onPageReturn(events, recheck);
    events.window.dispatchEvent(shown(false));
    expect(recheck).not.toHaveBeenCalled();
    events.window.dispatchEvent(shown(true));
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  it("rechecks when the window gets the focus, as when switching between two visible windows", () => {
    const events = page();
    const recheck = vi.fn();
    onPageReturn(events, recheck);
    events.window.dispatchEvent(new Event("focus"));
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  it("stops watching when asked", () => {
    const events = page();
    const recheck = vi.fn();
    onPageReturn(events, recheck)();
    events.document.dispatchEvent(new Event("visibilitychange"));
    events.window.dispatchEvent(shown(true));
    events.window.dispatchEvent(new Event("focus"));
    expect(recheck).not.toHaveBeenCalled();
  });
});
