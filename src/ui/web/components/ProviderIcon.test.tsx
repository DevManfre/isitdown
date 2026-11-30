import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProviderIcon } from "./ProviderIcon.tsx";

const img = (container: HTMLElement) => container.querySelector("img");

describe("ProviderIcon", () => {
  it("shows the name's first letters until the favicon has loaded, then the favicon", () => {
    const { container } = render(<ProviderIcon name="github" baseUrl="https://www.githubstatus.com" />);
    expect(screen.getByText("GI")).toBeInTheDocument();
    expect(img(container)).toHaveClass("hidden");
    fireEvent.load(img(container)!);
    expect(screen.queryByText("GI")).not.toBeInTheDocument();
    expect(img(container)).not.toHaveClass("hidden");
  });

  it("walks to the next favicon source when one fails, and keeps the letters when all do", () => {
    const { container } = render(<ProviderIcon name="acme" baseUrl="https://acme.example" size={24} />);
    const first = img(container)!.getAttribute("src");
    fireEvent.error(img(container)!);
    const second = img(container)?.getAttribute("src");
    expect(second).not.toBe(first);
    for (let i = 0; i < 5 && img(container) !== null; i += 1) fireEvent.error(img(container)!);
    expect(img(container)).toBeNull();
    expect(screen.getByText("AC")).toBeInTheDocument();
  });
});
