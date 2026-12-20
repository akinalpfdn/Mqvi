import * as api from "../api/groupDM";
import { muteGroup } from "../api/groupChat";
import { useGroupDMStore } from "./groupDMStore";
import { useAuthStore } from "./authStore";
import { useUIStore } from "./uiStore";
import { useToastStore } from "./toastStore";
import i18n from "../i18n";
import type { APIResponse } from "../types";

type Change =
  | { kind: "create"; name: string; friends: string[]; nonce: string }
  | { kind: "respond"; invitation: api.GroupInvite; accept: boolean }
  | ({ entry: api.JoinedGroup } & (
    | { kind: "info"; name: string; description: string; photo?: File | null }
    | { kind: "add"; friends: string[] }
    | { kind: "mute" | "leave" }
    | { kind: "admin"; user: string; enabled: boolean }
    | { kind: "transfer" | "remove"; user: string }
  ));

export async function changeGroup(change: Change) {
  const owner = useAuthStore.getState().user?.id;
  if (!owner) return false;
  const panels = useUIStore.getState().panels;
  let result: APIResponse;
  let open: string | undefined;
  let invited = 0;
  if (change.kind === "create") {
    const r = await api.createGroupDM(change.name, change.friends, change.nonce);
    result = r;
    open = r.data?.id;
  } else if (change.kind === "respond") {
    result = await api.answerGroupInvitation(change.invitation.invitation_id, change.accept);
    if (change.accept) open = change.invitation.id;
  } else {
    const e = change.entry;
    switch (change.kind) {
      case "add": {
        const r = await api.addGroupFriends(e.id, e, change.friends);
        invited = r.data?.invited_ids?.length ?? 0;
        result = r;
        break;
      }
      case "info": result = await api.updateGroupDM(e.id, e, change.name, change.description, change.photo); break;
      case "leave": result = await api.leaveGroupDM(e.id, e); break;
      case "mute": result = await muteGroup(e, !e.muted); break;
      case "admin": result = await api.setGroupAdmin(e.id, e, change.user, change.enabled); break;
      case "remove": result = await api.removeGroupMember(e.id, e, change.user); break;
      case "transfer": result = await api.transferGroupDM(e.id, e, change.user); break;
    }
  }
  if (owner !== useAuthStore.getState().user?.id) return false;
  const index = useGroupDMStore.getState();
  const toast = useToastStore.getState().addToast;
  if (!result.success) {
    const stale = [403, 404, 409].includes(result.httpStatus ?? 0);
    toast("error", i18n.t(stale ? "dm:groupConflict" : "dm:groupFailed"));
    if (stale) index.invalidate();
    else if (change.kind === "info" && (!result.httpStatus || result.httpStatus >= 500)) index.changed(change.entry.id);
    return false;
  }
  if (invited) toast("info", i18n.t("dm:groupInvited", { total: invited }));
  if (change.kind === "mute") index.changed(change.entry.id);
  else index.invalidate(panels === useUIStore.getState().panels ? open : undefined);
  return true;
}
