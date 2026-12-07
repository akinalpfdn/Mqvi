import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import P2PParticipant from "./P2PParticipant";

describe("P2PParticipant", () => {
  it("should show the speaking ring while the person speaks", () => {
    const { container } = render(<P2PParticipant name="Ali" isSpeaking />);

    expect(screen.getByText("Ali")).toBeInTheDocument();
    expect(container.querySelector(".voice-participant-avatar")).toHaveClass("speaking");
  });

  it("should show no ring while the person is quiet", () => {
    const { container } = render(<P2PParticipant name="Ali" isSpeaking={false} />);

    expect(container.querySelector(".voice-participant-avatar")).not.toHaveClass("speaking");
  });
});
