import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { pageFor } from "./pages";
import { SignInPage } from "./sign-in-page";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");
const page = pageFor(window.location.pathname);

createRoot(root).render(
  <StrictMode>
    {/* A few pages only, so no router: the address decides. */}
    {page.kind === "sign-in" ? <SignInPage /> : <App page={page} />}
  </StrictMode>,
);
