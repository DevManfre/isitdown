import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BentoTile } from "./BentoTile.tsx";

describe("BentoTile", () => {
  it("puts the kicker, the action, the content and last the explanatory note", () => {
    render(
      <BentoTile title="Polling" action={<button type="button">Edit</button>} note="Explains it" delay="40ms">
        <p>Content</p>
      </BentoTile>,
    );
    expect(screen.getByText("Polling")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    const note = screen.getByText("Explains it");
    expect(note.compareDocumentPosition(screen.getByText("Content")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it("leaves out the note line when there is none", () => {
    const { container } = render(
      <BentoTile title="Polling" delay="0ms">
        <p>Content</p>
      </BentoTile>,
    );
    expect(container.querySelector("span.mt-auto")).toBeNull();
  });
});
