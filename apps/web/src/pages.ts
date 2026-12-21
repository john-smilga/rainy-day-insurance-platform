/** The pages of the app. With so few, no router: the address decides. */
export type Page = { kind: "home" } | { kind: "sign-in" } | { kind: "claims" } | { kind: "new-claim" } | { kind: "claim"; id: number | undefined } | { kind: "condition-library" } | { kind: "tasks" };

const LARGEST_ID = 2_147_483_647;

/** The page of an address. An unknown address is the start page; a claim id that is not one is a claim not found. */
export function pageFor(pathname: string): Page {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (path === "/sign-in") return { kind: "sign-in" };
  if (path === "/claims") return { kind: "claims" };
  if (path === "/claims/new") return { kind: "new-claim" };
  if (path === "/condition-library") return { kind: "condition-library" };
  if (path === "/tasks") return { kind: "tasks" };
  const claim = /^\/claims\/([^/]+)$/.exec(path);
  if (claim) {
    const text = claim[1] ?? "";
    const id = /^[1-9]\d{0,9}$/.test(text) ? Number(text) : undefined;
    return { kind: "claim", id: id !== undefined && id <= LARGEST_ID ? id : undefined };
  }
  return { kind: "home" };
}
