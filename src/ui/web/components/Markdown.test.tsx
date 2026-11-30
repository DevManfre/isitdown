import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Markdown } from "./Markdown.tsx";

describe("the runbook Markdown renderer", () => {
  it("renders headings as bold paragraphs and joins wrapped lines into one paragraph", () => {
    render(<Markdown source={"## Steps\nfirst line\nsecond line"} className="runbook" />);
    expect(screen.getByText("Steps")).toHaveClass("font-semibold");
    expect(screen.getByText("first line second line")).toBeInTheDocument();
  });

  it("renders bullet and numbered lists, switching list kind between them", () => {
    render(<Markdown source={"- one\n- two\n1. first\n2) second"} />);
    const lists = screen.getAllByRole("list");
    expect(lists.map((l) => l.tagName)).toEqual(["UL", "OL"]);
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["one", "two", "first", "second"]);
  });

  it("closes a list at a blank line and at a following paragraph", () => {
    render(<Markdown source={"- one\n\nplain\n- two\ntail"} />);
    expect(screen.getAllByRole("list")).toHaveLength(2);
    expect(screen.getByText("plain")).toBeInTheDocument();
    expect(screen.getByText("tail")).toBeInTheDocument();
  });

  it("renders bold, italic, underscore italic and code spans", () => {
    render(<Markdown source={"**bold** *it* _under_ `code`"} />);
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByText("it").tagName).toBe("EM");
    expect(screen.getByText("under").tagName).toBe("EM");
    expect(screen.getByText("code").tagName).toBe("CODE");
  });

  it("renders named and bare http links, trimming trailing punctuation", () => {
    render(<Markdown source={"[docs](https://x.test/a) see https://y.test/b. and https://z.test/c"} />);
    expect(screen.getByRole("link", { name: "docs" })).toHaveAttribute("href", "https://x.test/a");
    const bare = screen.getByRole("link", { name: "https://y.test/b" });
    expect(bare).toHaveAttribute("href", "https://y.test/b");
    expect(bare.nextSibling?.textContent).toContain(".");
    expect(screen.getByRole("link", { name: "https://z.test/c" })).toBeInTheDocument();
  });

  it("never turns a javascript: link into an anchor", () => {
    render(<Markdown source={"[x](javascript:alert(1))"} />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("renders nothing for an empty source", () => {
    const { container } = render(<Markdown source="" />);
    expect(container.firstChild).toBeEmptyDOMElement();
  });
});
