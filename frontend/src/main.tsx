import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installSpatialNav } from "./spatialNav";
import { initTvMode } from "./tv";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/jetbrains-mono";
import "./styles/tokens.css";
import "./styles/components.css";
import "./styles/layout.css";
import "./styles/player.css";
import "./styles/enhancements.css";
import "./styles/player-tv.css";

initTvMode();
installSpatialNav();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
