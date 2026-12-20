import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Writes the commit into the page, so a live page says which version it is. A build without COMMIT gets no mark. */
function commitMark(commit: string | undefined): Plugin {
  return {
    name: "commit-mark",
    transformIndexHtml: () => (commit ? [{ tag: "meta", attrs: { name: "commit", content: commit }, injectTo: "head" }] : []),
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), commitMark(process.env.COMMIT)],
  server: {
    port: 5173,
    // In development the browser talks to Vite, and Vite forwards API calls to Express.
    proxy: {
      "/api": "http://localhost:4000",
      "/health": "http://localhost:4000",
    },
  },
});
