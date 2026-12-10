/**
 * One conversation at a time is for touch devices on the phone layout. A desktop window narrowed
 * onto the same layout keeps its tabs, for when it is widened again.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";

const touch = vi.hoisted(() => ({ value: true }));

vi.mock("../../hooks/useMediaQuery", () => ({ useIsTouch: () => touch.value, useIsMobile: () => true }));
vi.mock("./Sidebar", () => ({ default: () => null }));
vi.mock("./MemberList", () => ({ default: () => null }));
vi.mock("./SplitPaneContainer", () => ({ default: () => null }));
vi.mock("./BlurWarmup", () => ({ default: () => null }));
vi.mock("./OngoingCallBar", () => ({ default: () => null }));
vi.mock("./MobileDrawer", () => ({ default: () => null }));

import MobileAppLayout from "./MobileAppLayout";
import { useUIStore } from "../../stores/uiStore";

const sidebarProps = {
  onJoinVoice: () => {},
  onToggleMute: () => {},
  onToggleDeafen: () => {},
  onToggleScreenShare: () => {},
  onDisconnect: () => {},
};

beforeEach(() => {
  useUIStore.setState({ singleConversation: false });
});

describe("the phone layout's tab mode", () => {
  it("should show one conversation at a time on a touch device", () => {
    touch.value = true;
    render(<MobileAppLayout sidebarProps={sidebarProps} sendTyping={() => {}} sendDMTyping={() => {}} />);

    expect(useUIStore.getState().singleConversation).toBe(true);
  });

  it("should keep a narrowed desktop window's tabs", () => {
    touch.value = false;
    render(<MobileAppLayout sidebarProps={sidebarProps} sendTyping={() => {}} sendDMTyping={() => {}} />);

    expect(useUIStore.getState().singleConversation).toBe(false);
  });

  it("should give the tabs back their own mode when the phone layout goes", () => {
    touch.value = true;
    const { unmount } = render(<MobileAppLayout sidebarProps={sidebarProps} sendTyping={() => {}} sendDMTyping={() => {}} />);

    unmount();

    expect(useUIStore.getState().singleConversation).toBe(false);
  });
});
