import { render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import i18n from "@/lib/i18n.ts";
import { DeltaChip } from "./DeltaChip.tsx";

const show = (delta: number | null, compact = false) =>
  render(
    <I18nextProvider i18n={i18n}>
      <DeltaChip delta={delta} days={30} compact={compact} />
    </I18nextProvider>,
  );

describe("DeltaChip", () => {
  it("draws nothing when there is no previous window to compare with", () => {
    const { container } = show(null);
    expect(container).toBeEmptyDOMElement();
  });

  it("says a rise and a fall in words with a sign, in different colours", () => {
    const up = show(1.5);
    const rise = screen.getByText(/pp vs previous 30 days/);
    expect(rise).toHaveTextContent(/\+1\.5/);
    const riseColour = rise.style.color;
    up.unmount();
    show(-2);
    const fall = screen.getByText(/pp vs previous 30 days/);
    expect(fall).toHaveTextContent(/[-\u2212]2/);
    expect(fall.style.color).not.toBe(riseColour);
  });

  it("leaves a zero change uncoloured, and has a compact form", () => {
    show(0, true);
    const chip = screen.getByText(/pp$/);
    expect(chip.style.color).toBe("");
    expect(chip).not.toHaveTextContent("previous");
  });
});
