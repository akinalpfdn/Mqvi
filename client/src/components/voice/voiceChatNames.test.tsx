/** Who the voice chat can name, and who it can address. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import "../../i18n";
import { useChatContext } from "../../hooks/useChatContext";
import { useAuthStore } from "../../stores/authStore";
import { useMemberStore } from "../../stores/memberStore";
import { useVoiceStore } from "../../stores/voiceStore";
import type { MemberWithRoles, User, VoiceState } from "../../types";
import { mentionsToText } from "../../utils/mentions";
import VoiceChatProvider from "./VoiceChatProvider";

const member = (id: string, username: string) => ({ id, username, display_name: null, roles: [] }) as unknown as MemberWithRoles;
const inRoom = (...ids: string[]) => ({ vc: ids.map((user_id) => ({ user_id, channel_id: "vc" }) as VoiceState) });

function Shown() {
  const { members, participants } = useChatContext();
  return <>
    <p>{mentionsToText("<@d1> hi", members, [])}</p>
    <ul>{participants?.map((m) => <li key={m.id}>{m.username}</li>)}</ul>
  </>;
}

beforeEach(() => {
  useAuthStore.setState({ user: { id: "me" } as User });
  useMemberStore.setState({ membersByServer: { s: [member("me", "me"), member("d1", "deniz")] } });
  useVoiceStore.setState({ currentVoiceServerId: "s", voiceStates: inRoom("me", "d1") });
});
afterEach(cleanup);

it("should still name a mentioned person who left the voice channel, but no longer offer them", () => {
  render(<VoiceChatProvider channelId="vc" channelName="Lobby"><Shown /></VoiceChatProvider>);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  act(() => useVoiceStore.setState({ voiceStates: inRoom("me") }));
  expect(screen.getByText("@deniz hi")).toBeInTheDocument();
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["me"]);
});
