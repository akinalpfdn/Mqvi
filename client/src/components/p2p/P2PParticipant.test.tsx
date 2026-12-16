import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import P2PParticipant from "./P2PParticipant";

describe("P2PParticipant", () => {
  it("should show the speaking ring while the person speaks", () => {
    const { container } = render(<P2PParticipant name="Ali" isSpeaking />);

    expect(screen.getByRole("group", { name: "Ali" })).toBeInTheDocument();
    expect(screen.queryByText("Ali")).not.toBeInTheDocument();
    expect(container.querySelector(".voice-participant-avatar")).toHaveClass("speaking");
  });

  it("should show no ring while the person is quiet", () => {
    const { container } = render(<P2PParticipant name="Ali" isSpeaking={false} />);

    expect(container.querySelector(".voice-participant-avatar")).not.toHaveClass("speaking");
  });

  // A fixed 128 px avatar spilled out of the phone's smaller card; the photo now fills the circle the layout sizes.
  it("should draw the photo to fill its circle, at no fixed size", () => {
    const { container } = render(<P2PParticipant name="Ali" avatarUrl="/avatars/ali.png" isSpeaking={false} />);

    const photo = container.querySelector(".voice-participant-avatar img");
    expect(photo).toHaveClass("voice-participant-photo");
    expect(photo?.getAttribute("style")).toBeNull();
  });

  it("should show the first letter without a photo", () => {
    const { container } = render(<P2PParticipant name="ali" isSpeaking={false} />);

    expect(container.querySelector(".voice-participant-avatar")).toHaveTextContent("A");
  });
});
