import React from "react";
import ReactDOM from "react-dom/client";
import { RendererRoot } from "./app/routing/RendererRoot";
import { startAppearance, startZoom } from "./features/settings";
import { startWindowVisibilityTracking } from "./shared/hooks/use-window-visibility";
import "./styles/globals.css";

// Apply the saved theme, text sizes, and visibility state before the first paint, in every window.
startAppearance();
startZoom();
startWindowVisibilityTracking();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <RendererRoot />
  </React.StrictMode>,
);
