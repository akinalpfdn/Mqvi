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
  controls: RoomCameraControls | null;
  denied: boolean;
}>(() => ({
  controls: null,
  denied: false,
}));
