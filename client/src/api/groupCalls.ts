import { apiClient } from "./client";
import type { P2PCallType } from "../types";

export type GroupCallState = {
  active: boolean;
  call_id?: string;
  group_id?: string;
  membership_id?: string;
  caller_id?: string;
  call_type?: P2PCallType;
  participants?: string[];
  ring_id?: string;
  ring_until?: string;
  room_id?: string;
  end_key?: string;
  rejoin_key?: string;
  keep_alive_ms?: string;
  move_seq?: number;
};

export type GroupCommand = {
  action: "start" | "join" | "accept" | "decline" | "leave" | "resume" | "adopt" | "move";
  membership_id: string;
  socket_id: string;
  call_id?: string;
  call_type?: P2PCallType;
  previous_instance_id?: string;
};

const path = (id: string) => `/group-dms/${encodeURIComponent(id)}/call`;

export function readGroupCall(id: string, signal: AbortSignal) {
  return apiClient<GroupCallState>(id ? path(id) : "/group-calls/current", { signal });
}

export function sendGroupCall(id: string, body: GroupCommand, signal: AbortSignal) {
  return apiClient<GroupCallState>(path(id), { method: "POST", body, signal });
}

export function hangupGroupCall(id: string, key: string) {
  return apiClient<null>(`/calls/${encodeURIComponent(id)}/hangup`, {
    method: "POST", body: { key }, signal: AbortSignal.timeout(5000), outlivesSession: true,
  });
}
