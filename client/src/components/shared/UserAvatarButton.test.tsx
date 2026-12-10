/**
 * Another user's avatar opens their profile card, and a press on it never reaches the row it sits
 * in: not the row's click (open a DM, jump to a message), not its drag.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import UserAvatarButton from "./UserAvatarButton";
import { useProfileCardStore } from "../../stores/profileCardStore";
import type { User } from "../../types";

const bob = { id: "bob", username: "bob" } as User;

function renderInRow(user: User | null = bob) {
  const onRowClick = vi.fn();
  const onRowDragStart = vi.fn();
  render(
    <div role="row" draggable onClick={onRowClick} onDragStart={onRowDragStart}>
      <UserAvatarButton user={user} label="Bob">
        <img alt="avatar" />
      </UserAvatarButton>
      <span>Bob</span>
    </div>
  );
  return { onRowClick, onRowDragStart };
}

beforeEach(() => {
  useProfileCardStore.setState({ target: null });
});

describe("another user's avatar", () => {
  it("should open nothing for a deleted account, whose row still holds the old name and avatar", () => {
    const { onRowClick } = renderInRow({ ...bob, deleted_at: "2026-12-01T00:00:00Z" });

    expect(screen.queryByRole("button", { name: "Bob" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByAltText("avatar"));

    expect(useProfileCardStore.getState().target).toBeNull();
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  it("should open their profile card without firing the row's click", () => {
    const { onRowClick } = renderInRow();

    fireEvent.click(screen.getByRole("button", { name: "Bob" }));

    expect(useProfileCardStore.getState().target?.user.id).toBe("bob");
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("should still let the rest of the row do its own action", () => {
    const { onRowClick } = renderInRow();

    fireEvent.click(screen.getByText("Bob"));

    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(useProfileCardStore.getState().target).toBeNull();
  });

  it("should not start the row's drag from the avatar", () => {
    const { onRowDragStart } = renderInRow();

    const started = fireEvent.dragStart(screen.getByRole("button", { name: "Bob" }));

    expect(started).toBe(false); // default prevented: no drag begins
    expect(onRowDragStart).not.toHaveBeenCalled();
  });

  it("should open from the keyboard", () => {
    renderInRow();

    fireEvent.keyDown(screen.getByRole("button", { name: "Bob" }), { key: "Enter" });

    expect(useProfileCardStore.getState().target?.user.id).toBe("bob");
  });

  it("should show a plain avatar when there is no user to open", () => {
    const { onRowClick } = renderInRow(null);

    expect(screen.queryByRole("button", { name: "Bob" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByAltText("avatar"));
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });
});
