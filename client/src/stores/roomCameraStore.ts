import { create } from "zustand";

/** Mounted controls may disappear while a call continues in the background. */
export type RoomCameraControls = {
  on: boolean;
  busy: boolean;
  deviceId: string;
  devices: MediaDeviceInfo[];
  toggle: () => void;
  select: (id: string) => void;
};

export const useRoomCameraStore = create<{
  native: import("../utils/nativePlugins").NativeCameraState | null;
  controls: RoomCameraControls | null;
  denied: boolean;
  publishingIn: string | null;
  hidden: ReadonlySet<string>;
  toggleHidden: (userId: string) => void;
}>((set) => ({
  native: null,
  controls: null,
  denied: false,
  publishingIn: null,
  hidden: new Set<string>(),
  toggleHidden: (userId) => set((state) => {
    const hidden = new Set(state.hidden);
    if (hidden.has(userId)) hidden.delete(userId);
    else hidden.add(userId);
    return { hidden };
  }),
}));
