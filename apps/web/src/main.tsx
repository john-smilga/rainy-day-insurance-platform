import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SignInPage } from "./sign-in-page";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    {/* Two pages only, so no router: the address decides. */}
    {window.location.pathname === "/sign-in" ? <SignInPage /> : <App />}
  </StrictMode>,
);
