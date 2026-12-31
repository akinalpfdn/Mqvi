// First import: error reporting listens before any other module runs (see errorReporting.ts).
import { errorReporting } from "./errorReporting";
import "./utils/olderSafari";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, HashRouter } from "react-router-dom";
import "./i18n"; // Must be imported before App for i18n initialization
import "./styles/globals.css";
import App from "./App";
import ErrorBoundary from "./components/shared/ErrorBoundary";
import { isNativeApp } from "./utils/constants";
import { configureMobileUI, initAppLifecycle } from "./utils/nativePlugins";
import { findAdoptableNativeCall } from "./native/callRoom";
import { useP2PCallStore } from "./stores/p2pCallStore";
import { initAppFocus } from "./utils/appFocus";

// Native shells (Electron file://, Capacitor capacitor://) don't support HTML5 History API.
// Web uses BrowserRouter for clean URLs.
const Router = isNativeApp() ? HashRouter : BrowserRouter;

// Configure mobile-specific UI (safe area insets, status bar, keyboard) — no-op on web/Electron
configureMobileUI();

// Initialize app lifecycle listeners (background/foreground, back button) — no-op on web/Electron
initAppLifecycle();

useP2PCallStore.setState({
  _previousPageCallChecked: (async () => {
    const adoptable = await findAdoptableNativeCall();
    if (adoptable) {
      useP2PCallStore.getState().holdAdoptableCall(adoptable);
    }
  })(),
});

// "Is the user in front of the app?" — every platform. The DM read loop depends on it.
initAppFocus();

// The root boundary catches every render crash, and React passes caught errors only to this
// callback (its default just logs) — never to window, where the reporter listens. The boundary
// logs to the console itself.
createRoot(document.getElementById("root")!, {
  onCaughtError: (error, info) => errorReporting.reportRenderCrash(error, info.componentStack),
}).render(
  <StrictMode>
    <ErrorBoundary>
      <Router>
        <App />
      </Router>
    </ErrorBoundary>
  </StrictMode>
);
