import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { QrCode } from "./QrCode.tsx";

describe("QrCode", () => {
  it("draws nothing until the encoder arrives, then a labelled code", async () => {
    const { container } = render(<QrCode text="https://isitdown.example/push" label="Scan to open" />);
    expect(container).toBeEmptyDOMElement();
    expect(await screen.findByRole("img", { name: "Scan to open" })).toBeInTheDocument();
    expect(container.querySelector("path")?.getAttribute("d")).not.toBe("");
  });

  it("draws nothing at all for text too long for any symbol", async () => {
    const { container } = render(<QrCode text={"x".repeat(10_000)} label="Too long" />);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
});
