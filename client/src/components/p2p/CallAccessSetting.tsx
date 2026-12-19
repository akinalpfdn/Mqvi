import { useAppFocusStore } from "../../stores/appFocusStore";
import AccessRow from "./AccessRow";

/** Re-read after returning from system settings. */
export function CallAccessSetting() {
  const foreground = useAppFocusStore((s) => s.isForeground);
  return foreground ? <AccessRow /> : null;
}
