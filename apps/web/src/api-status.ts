export type ApiStatus = "up" | "down";

const TIMEOUT_MS = 5_000;

function isHealthy(body: unknown): boolean {
  return (
    typeof body === "object" &&
    body !== null &&
    "status" in body &&
    body.status === "ok" &&
    "service" in body &&
    body.service === "api"
  );
}

/**
 * Asks the API whether it is healthy. The answer itself is checked, because a web page can also come back with status 200.
 * The time limit covers the whole answer, not only its start.
 */
export async function checkApi(signal: AbortSignal, timeoutMs = TIMEOUT_MS): Promise<ApiStatus> {
  const request = new AbortController();
  const stop = () => request.abort();
  const timer = setTimeout(stop, timeoutMs);
  signal.addEventListener("abort", stop);
  if (signal.aborted) stop();

  try {
    const response = await fetch("/health", { signal: request.signal });
    if (!response.ok) return "down";
    const body: unknown = await response.json();
    return isHealthy(body) ? "up" : "down";
  } catch {
    return "down";
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
