import { lazy, Suspense, useEffect } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { useAuthStore } from "./stores/authStore";
import { useSettingsStore } from "./stores/settingsStore";
import LoginPage from "./components/auth/LoginPage";
import RegisterPage from "./components/auth/RegisterPage";
import ForgotPasswordPage from "./components/auth/ForgotPasswordPage";
import ResetPasswordPage from "./components/auth/ResetPasswordPage";
import ConnectingScreen from "./components/auth/ConnectingScreen";
import AppLayout from "./components/layout/AppLayout";
import PrivacyPage from "./components/landing/PrivacyPage";
import TermsPage from "./components/landing/TermsPage";
import DeleteAccountPage from "./components/landing/DeleteAccountPage";
import InviteJoinPage from "./components/servers/InviteJoinPage";
import LoadingIndicator from "./components/shared/LoadingIndicator";
import CustomTitleBar from "./components/layout/CustomTitleBar";
import FileViewerOverlay from "./components/viewers/FileViewerOverlay";
import MobileUpdatePrompt from "./components/shared/MobileUpdatePrompt";
import ConfirmDialog from "./components/shared/ConfirmDialog";
import ToastContainer from "./components/shared/ToastContainer";
import StreamFocusHint from "./components/voice/StreamFocusHint";
import { useStreamFocusStore } from "./stores/streamFocusStore";
import { useDeepLinks } from "./hooks/useDeepLinks";
import { useFileTokenFreshness } from "./hooks/useFileTokenFreshness";
import { useResetOnSignOut } from "./hooks/useResetOnSignOut";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { isElectron, isNativeApp } from "./utils/constants";
import { restoreFromCache } from "./cache/cacheBoot";

const WelcomePage = lazy(() => import("./components/welcome/WelcomePage"));
const WelcomeMobilePage = lazy(() => import("./components/welcome/WelcomeMobilePage"));
/** Room for the drawn desktop app. On smaller screens the story starts in the phone. */
const WELCOME_QUERY = "(min-width: 1024px) and (min-height: 600px)";

/**
 * App — Root component. Handles routing and auth initialization.
 * Shows the loading animation until auth state is resolved, then routes
 * to /channels (authenticated) or /login (unauthenticated).
 */
function App() {
  const initialize = useAuthStore((s) => s.initialize);
  const isInitialized = useAuthStore((s) => s.isInitialized);
  const user = useAuthStore((s) => s.user);
  const hasWelcome = useMediaQuery(WELCOME_QUERY);
  const isServerUnreachable = useAuthStore((s) => s.isServerUnreachable);
  const blurEnabled = useSettingsStore((s) => s.blurEnabled);
  const transparentBackground = useSettingsStore((s) => s.transparentBackground);

  // Safe to fire before auth resolves: no route renders until isInitialized, so an invite link
  // opened while logged out lands on /invite and is bounced to login with its returnUrl intact.
  useDeepLinks();

  useEffect(() => {
    // On a native app with a warm cache this opens the app before any network response;
    // initialize then confirms the session in the background.
    void initialize(restoreFromCache);
  }, [initialize]);

  useFileTokenFreshness(user !== null);
  // Logout, forced logout and an abandoned session all end at user → null.
  useResetOnSignOut();
  const isStreamFocusHintVisible = useStreamFocusStore((s) => s.isHintVisible);

  // Apply blur + transparent classes at root level so they also affect
  // pre-auth pages (login, register, landing).
  useEffect(() => {
    document.body.classList.toggle("blur-enabled", blurEnabled);
    document.body.classList.toggle("blur-disabled", !blurEnabled);
  }, [blurEnabled]);

  useEffect(() => {
    document.documentElement.classList.toggle("transparent-bg", transparentBackground);
    document.body.classList.toggle("transparent-bg", transparentBackground);
  }, [transparentBackground]);

  if (!isInitialized) {
    // Mirrors #app-loader in index.html so React mounting over it is invisible.
    const loading = (
      <div className="app-loading">
        <LoadingIndicator />
      </div>
    );

    if (isElectron()) {
      return (
        <div className="electron-app-wrapper">
          <CustomTitleBar />
          {loading}
        </div>
      );
    }

    return loading;
  }

  // A stored session the server could not confirm yet: never show login for it.
  if (isServerUnreachable) {
    if (isElectron()) {
      return (
        <div className="electron-app-wrapper">
          <CustomTitleBar />
          <ConnectingScreen />
        </div>
      );
    }
    return <ConnectingScreen />;
  }

  // Fed to the toast stack from here, so the shared stack knows nothing of voice.
  const streamFocusHint = isStreamFocusHintVisible ? <StreamFocusHint /> : null;

  // Native apps (Electron/Capacitor) skip the public page and go to login.
  const welcome =
    user ? (
      <Navigate to="/channels" replace />
    ) : isNativeApp() ? (
      <Navigate to="/login" replace />
    ) : (
      <Suspense fallback={<div className="app-loading"><LoadingIndicator /></div>}>
        {hasWelcome ? <WelcomePage /> : <WelcomeMobilePage />}
      </Suspense>
    );

  const routes = (
    <Routes>
      {/* The same page has its own address in Turkish, for search engines and shared links. */}
      <Route path="/" element={welcome} />
      <Route path="/tr" element={welcome} />

      {/* Auth pages — unauthenticated only */}
      <Route
        path="/login"
        element={user ? <Navigate to="/channels" replace /> : <LoginPage />}
      />
      <Route
        path="/register"
        element={user ? <Navigate to="/channels" replace /> : <RegisterPage />}
      />
      <Route
        path="/forgot-password"
        element={user ? <Navigate to="/channels" replace /> : <ForgotPasswordPage />}
      />
      <Route
        path="/reset-password"
        element={user ? <Navigate to="/channels" replace /> : <ResetPasswordPage />}
      />

      {/* Legal pages — public */}
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/terms" element={<TermsPage />} />
      <Route path="/policies" element={<Navigate to="/privacy" replace />} />
      <Route path="/delete-account" element={<DeleteAccountPage />} />

      {/* Invite join — auth check is handled inside InviteJoinPage */}
      <Route path="/invite/:code" element={<InviteJoinPage />} />

      {/* Main app — authenticated only */}
      <Route
        path="/channels/*"
        element={user ? <AppLayout key={user.id} /> : <Navigate to="/login" replace />}
      />

      {/* Default redirect — unknown routes */}
      <Route
        path="*"
        element={
          <Navigate to={user ? "/channels" : isNativeApp() ? "/login" : "/"} replace />
        }
      />
    </Routes>
  );

  if (isElectron()) {
    return (
      <div className="electron-app-wrapper">
        <CustomTitleBar />
        {routes}
        <FileViewerOverlay />
        <ConfirmDialog />
        <ToastContainer leading={streamFocusHint} />
      </div>
    );
  }

  return (
    <>
      {routes}
      <FileViewerOverlay />
      {/* At the root, not in AppLayout: the pre-auth pages (login's connection switcher) need them too. */}
      <ConfirmDialog />
      <ToastContainer leading={streamFocusHint} />
      <MobileUpdatePrompt />
    </>
  );
}

export default App;
