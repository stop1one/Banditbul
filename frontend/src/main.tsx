import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { applyTheme } from "./settings/Settings";
import "./styles.css";

applyTheme();
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
