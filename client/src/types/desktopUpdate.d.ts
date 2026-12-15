/** Main owns the update. Each renderer event is a complete, replayable snapshot. */
export type DesktopUpdate =
  | { status: "idle" }
  | {
      status: "downloading" | "ready" | "installing" | "downloadFailed" | "installFailed";
      required: boolean;
      version: string;
      progress: number;
    };
