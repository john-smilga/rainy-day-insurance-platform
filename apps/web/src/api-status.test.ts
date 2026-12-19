import { afterEach, describe, expect, it, vi } from "vitest";
import { checkApi } from "./api-status";

const healthy = { status: "ok", service: "api", uptimeSeconds: 1 };

function answerWith(answer: (signal: AbortSignal) => Promise<Response>) {
  const fake = vi.fn((_url: string, init: { signal: AbortSignal }) => answer(init.signal));
  vi.stubGlobal("fetch", fake);
  return fake;
}

function never(signal: AbortSignal): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });
}

async function stalledBody(signal: AbortSignal): Promise<Response> {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"status":'));
      signal.addEventListener("abort", () => controller.error(signal.reason));
    },
  });
  return new Response(body);
}

const open = () => new AbortController().signal;

afterEach(() => vi.unstubAllGlobals());

describe("checkApi", () => {
  it("is up when the API says it is healthy", async () => {
    const fake = answerWith(async () => Response.json(healthy));
    expect(await checkApi(open())).toBe("up");
    expect(fake.mock.calls[0]?.[0]).toBe("/health");
  });

  it.each([
    ["a web page with status 200", () => new Response("<!doctype html>")],
    ["broken JSON", () => new Response('{"status":')],
    ["an HTTP error", () => Response.json(healthy, { status: 504 })],
    ["another service", () => Response.json({ ...healthy, service: "other" })],
    ["another status", () => Response.json({ ...healthy, status: "starting" })],
    ["no service", () => Response.json({ status: "ok" })],
    ["no status", () => Response.json({ service: "api" })],
    ["null", () => Response.json(null)],
  ])("is down for %s", async (_name, response) => {
    answerWith(async () => response());
    expect(await checkApi(open())).toBe("down");
  });

  it("is down when the network fails", async () => {
    answerWith(() => Promise.reject(new TypeError("made-up failure")));
    expect(await checkApi(open())).toBe("down");
  });

  it("is down when nothing answers in time", async () => {
    answerWith(never);
    expect(await checkApi(open(), 20)).toBe("down");
  });

  it("is down when the answer stalls halfway", async () => {
    answerWith(stalledBody);
    expect(await checkApi(open(), 20)).toBe("down");
  });

  it("stops waiting when the caller cancels", async () => {
    let seen: AbortSignal | undefined;
    answerWith((signal) => {
      seen = signal;
      return never(signal);
    });
    const controller = new AbortController();
    const result = checkApi(controller.signal, 60_000);
    controller.abort();
    await result;
    expect(seen?.aborted).toBe(true);
  });
});
