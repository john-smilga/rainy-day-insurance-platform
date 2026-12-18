import { useEffect, useState } from "react";

type ApiState = "checking" | "up" | "down";

export function App() {
  const [api, setApi] = useState<ApiState>("checking");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/health", { signal: controller.signal })
      .then((res) => setApi(res.ok ? "up" : "down"))
      .catch(() => {
        if (!controller.signal.aborted) setApi("down");
      });
    return () => controller.abort();
  }, []);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "3rem" }}>
      <h1>Rainy Day Insurance Platform</h1>
      <p>API status: {api}</p>
    </main>
  );
}
