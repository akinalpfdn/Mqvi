import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "net.mqvi.app",
  appName: "mqvi",
  webDir: "dist",

  // The Capacitor debug logger prints plugin arguments and replies, including saved logins.
  loggingBehavior: "none",

  // Dev server — uncomment for live reload during development:
  // server: {
  //   url: "http://<YOUR_LOCAL_IP>:3030",
  //   cleartext: true,
  // },

  ios: {
    // WKWebView settings for WebRTC support
    contentInset: "automatic",
    allowsLinkPreview: false,
    scrollEnabled: false,
  },

  android: {
    allowMixedContent: true,
    // Android uses Capacitor's built-in SystemBars. The separate StatusBar plugin
    // changes legacy window flags at startup even if JS never invokes it. Keep it on iOS.
    includePlugins: [
      "@capacitor/app",
      "@capacitor/device",
      "@capacitor/keyboard",
      "@capacitor/push-notifications",
      "@capawesome/capacitor-app-review",
      "@capawesome/capacitor-app-update",
      "@capawesome/capacitor-file-picker",
    ],
  },

  plugins: {
    Keyboard: {
      // The app follows the keyboard in CSS (utils/iosKeyboardInset.ts). The native resize
      // snapped the WebView 0.2 s after the keyboard animation ended.
      resize: "none",
    },
  },
};

export default config;
