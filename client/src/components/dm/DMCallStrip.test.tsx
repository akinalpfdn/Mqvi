/** The button that brings a running call here, in a DM and in a group. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ here: vi.fn(async () => {}), groupHere: vi.fn(async () => {}), start: vi.fn(), openTab: vi.fn() }));
vi.mock("react-i18next", async (load) => ({
  ...await load<typeof import("react-i18next")>(), useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../stores/callMove", async (load) => ({
  ...await load<typeof import("../../stores/callMove")>(), continueCallHere: h.here, continueGroupCallHere: h.groupHere,
}));
vi.mock("../../stores/groupCalls", async (load) => ({
  ...await load<typeof import("../../stores/groupCalls")>(), startGroupCall: h.start, watchGroupCall: () => () => {},
}));
vi.mock("../../stores/uiStore", () => ({ useUIStore: { getState: () => ({ openTab: h.openTab }) } }));

import DMCallStrip from "./DMCallStrip";
import DMCallButtons from "./DMCallButtons";
import GroupCallActions from "../group/GroupCallActions";
import { useCallMove } from "../../stores/callMove";
import { useGroupCalls } from "../../stores/groupCalls";
import { useAuthStore } from "../../stores/authStore";
import { useP2PCallStore } from "../../stores/p2pCallStore";
import type { JoinedGroup } from "../../api/groupDM";
import type { P2PCall, User } from "../../types";

const call = {
  id: "dm", status: "active", call_type: "voice", created_at: "", caller_id: "me", caller_username: "me",
  receiver_id: "peer", receiver_username: "peer",
} as P2PCall;
const group = { id: "team", membership_id: "m-me", name: "Team" } as JoinedGroup;

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: "me" } as User });
  useP2PCallStore.setState({ activeCall: null });
  useCallMove.setState({ supported: true, own: call, pending: false });
  useGroupCalls.setState({ supported: true, pending: false, rooms: {
    team: { active: true, call_id: "g", membership_id: "m-me", participants: ["me", "other"] },
  } });
});
afterEach(() => {
  cleanup();
  useCallMove.setState({ supported: false, own: null, pending: false });
});

function DM({ peer }: { peer: string }) {
  return <><DMCallStrip otherUserId={peer} /><DMCallButtons otherUserId={peer} iconSize={16} /></>;
}

it("offers the call in the DM it belongs to, in place of the call buttons", () => {
  render(<DM peer="peer" />);
  expect(screen.queryByLabelText("voiceCall")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "continueCallHere" }));
  expect(h.here).toHaveBeenCalledWith(call);
});

it("offers it to the one who was called as well", () => {
  useCallMove.setState({ own: { ...call, caller_id: "peer", receiver_id: "me" } });
  render(<DM peer="peer" />);
  expect(screen.getByRole("button", { name: "continueCallHere" })).toBeTruthy();
});

it("keeps the call buttons in other DMs, on the device in the call and once it ends", () => {
  const { unmount } = render(<DM peer="someone" />);
  expect(screen.queryByText("continueCallHere")).toBeNull();
  expect(screen.getByLabelText("voiceCall")).toBeTruthy();
  unmount();
  render(<DM peer="peer" />);
  act(() => useP2PCallStore.setState({ activeCall: call }));
  expect(screen.queryByText("continueCallHere")).toBeNull();
  act(() => { useP2PCallStore.setState({ activeCall: null }); useCallMove.setState({ own: null }); });
  expect(screen.queryByText("continueCallHere")).toBeNull();
  expect(screen.getByLabelText("voiceCall")).toBeTruthy();
});

it("cannot be pressed again while the call is on its way", () => {
  useCallMove.setState({ pending: true });
  render(<DM peer="peer" />);
  expect(screen.getByRole("button", { name: "continueCallHere" })).toHaveProperty("disabled", true);
});

it("offers a group call the user is in elsewhere, and joins one they are not in", () => {
  const { unmount } = render(<GroupCallActions entry={group} />);
  fireEvent.click(screen.getByRole("button", { name: "continueCallHere" }));
  expect(h.groupHere).toHaveBeenCalledWith(group, "g");
  expect(h.start).not.toHaveBeenCalled();
  unmount();

  useGroupCalls.setState({ rooms: { team: { active: true, call_id: "g", membership_id: "m-me", participants: ["other"] } } });
  render(<GroupCallActions entry={group} />);
  fireEvent.click(screen.getByRole("button", { name: "joinGroupCall" }));
  expect(h.start).toHaveBeenCalledWith(group, "voice", "g");
});

it("returns to a group call held here, and changes nothing with an older server", () => {
  useP2PCallStore.setState({ activeCall: { ...call, id: "g", end_key: "key" } });
  const { unmount } = render(<GroupCallActions entry={group} />);
  fireEvent.click(screen.getByRole("button", { name: "returnGroupCall" }));
  expect(h.openTab).toHaveBeenCalledWith("g", "p2p", "Team");
  unmount();

  useP2PCallStore.setState({ activeCall: null });
  useCallMove.setState({ supported: false, own: null });
  render(<GroupCallActions entry={group} />);
  expect(screen.getByRole("button", { name: "joinGroupCall" })).toBeTruthy();
});
