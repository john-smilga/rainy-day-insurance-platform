/** The parts of the window and the document that tell when a page is seen again. */
export type PageEvents = {
  window: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  document: Pick<EventTarget, "addEventListener" | "removeEventListener"> & { readonly visibilityState: string };
};

/** Whether the browser brought the page back from its cache, as after going back. */
const fromCache = (event: Event) => "persisted" in event && event.persisted === true;

/**
 * Calls `recheck` whenever the page is seen again: its tab comes to the front, its window gets the focus, or the
 * browser shows it from its cache.
 * The session may have changed meanwhile in another tab. Gives back a function that stops watching.
 */
export function onPageReturn({ window, document }: PageEvents, recheck: () => void): () => void {
  const onVisibility = () => {
    if (document.visibilityState === "visible") recheck();
  };
  const onPageShow = (event: Event) => {
    if (fromCache(event)) recheck();
  };
  // Two windows side by side are both visible, so only the focus tells that the person came back to this one.
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("focus", recheck);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("focus", recheck);
  };
}
