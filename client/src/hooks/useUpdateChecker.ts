import { useEffect, useState } from "react";
import type { DesktopUpdate } from "../types/desktopUpdate";

/** Subscribe once in the desktop shell, including loading and sign-in screens. */
export function useUpdateChecker() {
  const [state, setState] = useState<DesktopUpdate>({ status: "idle" });
  const [dismissed, setDismissed] = useState<string>();

  useEffect(() => window.electronAPI?.onUpdateState(setState), []);

  return {
    state,
    dismissed,
    dismiss: () => { if (state.status === "ready" && !state.required) setDismissed(state.version); },
  };
}
