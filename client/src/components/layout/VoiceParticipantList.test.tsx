import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import VoiceParticipantList from "./VoiceParticipantList";
import { useVoiceStore } from "../../stores/voiceStore";

it("shows camera and screen share independently even outside the joined channel", () => {
  useVoiceStore.setState({ currentVoiceChannelId: "other" });
  const participant = {
    user_id: "peer", channel_id: "vc", username: "peer", display_name: "Peer", avatar_url: "",
    is_muted: false, is_deafened: false, is_server_muted: false, is_server_deafened: false, is_streaming: true,
  };
  const list = (camera?: boolean) => (
    <VoiceParticipantList participants={[{ ...participant, is_camera_on: camera }]}
      channelId="vc" channelName="Voice" canMoveMembers={false} draggingVoiceUserId={null}
      onDragStart={vi.fn()} onDragEnd={vi.fn()} onContextMenu={vi.fn()} getActiveServerInfo={() => undefined} />
  );
  const { rerender, container } = render(list(true));
  expect(screen.getByRole("img", { name: "Camera on" })).toBeInTheDocument();
  expect(container.querySelector(".ch-tree-vu-stream")).toBeInTheDocument();
  rerender(list());
  expect(screen.queryByTitle("Camera on")).toBeNull();
  expect(container.querySelector(".ch-tree-vu-stream")).toBeInTheDocument();
});
