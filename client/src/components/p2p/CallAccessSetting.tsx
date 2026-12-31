import { useAppFocusStore } from "../../stores/appFocusStore";
import { getCapacitorPlatform } from "../../utils/constants";
import AccessRow from "./AccessRow";
import MicAccessRow from "./MicAccessRow";

/** Re-read after returning from system settings. */
export function CallAccessSetting() {
  const foreground = useAppFocusStore((s) => s.isForeground);
  if (!foreground) return null;
  return getCapacitorPlatform() === "ios" ? <MicAccessRow /> : <AccessRow />;
}
