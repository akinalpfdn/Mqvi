import { expect, it } from "vitest";
import type { GroupHistory } from "../../api/groupChat";
import { chatRows } from "./groupMessages";

/** An own message at place 5, and how far three others got. */
function ticksWith(marks: { delivered: number; read: number; joinedAt?: number }[]) {
  const history = {
    membership_id: "m", more: false,
    messages: [{ id: "x", user_id: "me", seq: 5, author: { username: "me", display_name: null, avatar_url: null }, kind: "message", content: "hi", reactions: [], attachments: [], created_at: "", pinned: false }],
    receipts: marks.map(({ delivered, read, joinedAt = 0 }, i) => (
      { user_id: `u${i}`, start_seq: joinedAt, delivered_seq: delivered, read_seq: read })),
  } as unknown as GroupHistory;
  const [{ delivered, read }] = chatRows(history, "me", ((key: string) => key) as never);
  return { delivered, read };
}

it("should call a group message read once everyone it went to has read it", () => {
  expect(ticksWith([{ delivered: 5, read: 5 }, { delivered: 6, read: 4 }])).toEqual({ delivered: true, read: false });
  expect(ticksWith([{ delivered: 5, read: 5 }, { delivered: 6, read: 6 }])).toEqual({ delivered: true, read: true });
  // Somebody who joined later never got it.
  expect(ticksWith([{ delivered: 5, read: 5 }, { delivered: 0, read: 0, joinedAt: 5 }])).toEqual({ delivered: true, read: true });
});
