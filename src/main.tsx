import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { hydrateDeviceState } from "./features/setup/deviceState";
import "./styles/theme.css";
import "./styles/workspace.css";
import "./features/servers/library.css";

async function launch() {
  await hydrateDeviceState().catch(() => undefined);
  const { default: App } = await import("./app/App");
  ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);
}
void launch();
