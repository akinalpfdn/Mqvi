/** The phone's sidebar button is the first stop of every guide tour, so it must carry its marker. */
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("../../hooks/useMediaQuery", () => ({ useIsMobile: () => true }));

import PanelTabBar from "./PanelTabBar";
import { useUIStore } from "../../stores/uiStore";

describe("PanelTabBar on a phone", () => {
  it("marks the sidebar button as the tour's menu stop", () => {
    const { container } = render(<PanelTabBar panelId={useUIStore.getState().activePanelId} />);
    const menu = container.querySelector('[data-tour~="menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.getAttribute("title")).toBe("openSidebar");
  });
});

describe("the phone header", () => {
  function openTab(type: "text" | "dm", label: string) {
    const ui = useUIStore.getState();
    ui.openTab(`${type}-1`, type, label);
  }

  it("should show the conversation's name instead of tabs", () => {
    openTab("text", "welcome");
    render(<PanelTabBar panelId={useUIStore.getState().activePanelId} />);

    expect(screen.getByText("welcome")).toBeInTheDocument();
    expect(screen.queryByTitle("closeTab")).not.toBeInTheDocument(); // no tab cards, so no ✕
    expect(screen.getByRole("button", { name: "openMembers" })).toBeInTheDocument();
  });

  it("should have no members button in a DM", () => {
    openTab("dm", "AkinalpTest");
    render(<PanelTabBar panelId={useUIStore.getState().activePanelId} />);

    expect(screen.getByText("AkinalpTest")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "openMembers" })).not.toBeInTheDocument();
  });
});

it("minimizes a direct call without opening an unrelated server drawer or losing the call tab", () => {
  const previous = useUIStore.getState();
  useUIStore.setState({ ...useUIStore.getInitialState(), singleConversation: true });
  try {
    const ui = useUIStore.getState();
    ui.openTab("call", "p2p", "Ada");
    const { unmount } = render(<PanelTabBar panelId={ui.activePanelId} />);
    expect(screen.queryByRole("button", { name: "openMembers" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "voice:minimize" }));
    const panel = useUIStore.getState().panels[ui.activePanelId];
    expect(panel.activeTabId).toBeNull();
    expect(panel.tabs.find((tab) => tab.channelId === "call")).toBeDefined();
    unmount();
  } finally {
    useUIStore.setState(previous);
  }
});
