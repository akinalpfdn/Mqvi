/** The version under the settings list. A build without the root package.json has none to show. */
export default function AppVersion() {
  const version = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";
  return version ? <p className="settings-nav-version">mqvi v{version}</p> : null;
}
