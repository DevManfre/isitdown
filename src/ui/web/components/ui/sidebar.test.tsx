import { act, fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "./sidebar.tsx";

const originalWidth = window.innerWidth;
const setWidth = (w: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: w });
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  setWidth(1280);
});
afterEach(() => {
  vi.unstubAllGlobals();
  setWidth(originalWidth);
});

function State() {
  const s = useSidebar();
  return <output data-testid="state">{`${s.state}|${String(s.open)}|${String(s.openMobile)}|${String(s.isMobile)}`}</output>;
}

const mount = (ui: React.ReactNode) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
const state = () => screen.getByTestId("state").textContent;

describe("useSidebar", () => {
  it("throws outside a provider", () => {
    const spy = console.error;
    console.error = () => {};
    try {
      expect(() => mount(<State />)).toThrow(/SidebarProvider/);
    } finally {
      console.error = spy;
    }
  });
});

describe("SidebarProvider", () => {
  it("starts expanded and toggles with the trigger", () => {
    mount(
      <SidebarProvider>
        <State />
        <SidebarTrigger />
      </SidebarProvider>,
    );
    expect(state()).toBe("expanded|true|false|false");
    fireEvent.click(screen.getByRole("button", { name: "Toggle the sidebar" }));
    expect(state()).toBe("collapsed|false|false|false");
  });

  it("honours defaultOpen=false", () => {
    mount(
      <SidebarProvider defaultOpen={false}>
        <State />
      </SidebarProvider>,
    );
    expect(state()).toBe("collapsed|false|false|false");
  });

  it("is controlled by `open` and reports through onOpenChange", () => {
    const onOpenChange = vi.fn();
    mount(
      <SidebarProvider open onOpenChange={onOpenChange}>
        <State />
        <SidebarTrigger />
      </SidebarProvider>,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(state()).toBe("expanded|true|false|false");
  });

  it("toggles on Ctrl+B and Cmd+B, ignores a bare b or other keys", () => {
    mount(
      <SidebarProvider>
        <State />
      </SidebarProvider>,
    );
    fireEvent.keyDown(window, { key: "b" });
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });
    expect(state()).toBe("expanded|true|false|false");
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(state()).toBe("collapsed|false|false|false");
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(state()).toBe("expanded|true|false|false");
  });

  it("runs the trigger's own onClick before toggling", () => {
    const onClick = vi.fn();
    mount(
      <SidebarProvider>
        <State />
        <SidebarTrigger onClick={onClick} />
      </SidebarProvider>,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(state()).toBe("collapsed|false|false|false");
  });

  it("merges className and style onto the wrapper", () => {
    const { container } = mount(
      <SidebarProvider className="extra" style={{ color: "red" }} />,
    );
    const wrapper = container.querySelector("[data-slot=sidebar-wrapper]") as HTMLElement;
    expect(wrapper).toHaveClass("extra");
    expect(wrapper.style.color).toBe("red");
  });
});

describe("Sidebar (desktop)", () => {
  it("renders the expanded variant with data attributes and children", () => {
    const { container } = mount(
      <SidebarProvider>
        <Sidebar side="right" variant="floating" className="mine">
          <p>inside</p>
        </Sidebar>
      </SidebarProvider>,
    );
    const root = container.querySelector("[data-slot=sidebar]") as HTMLElement;
    expect(root).toHaveAttribute("data-state", "expanded");
    expect(root).toHaveAttribute("data-collapsible", "");
    expect(root).toHaveAttribute("data-variant", "floating");
    expect(root).toHaveAttribute("data-side", "right");
    expect(screen.getByText("inside")).toBeInTheDocument();
    expect(container.querySelector("[data-slot=sidebar-container]")).toHaveClass("mine", "right-0", "p-2");
  });

  it("records its collapsible mode once collapsed", () => {
    const { container } = mount(
      <SidebarProvider defaultOpen={false}>
        <Sidebar collapsible="icon" variant="inset" side="left" />
      </SidebarProvider>,
    );
    const root = container.querySelector("[data-slot=sidebar]") as HTMLElement;
    expect(root).toHaveAttribute("data-state", "collapsed");
    expect(root).toHaveAttribute("data-collapsible", "icon");
    expect(container.querySelector("[data-slot=sidebar-container]")).toHaveClass("left-0");
  });

  it("renders a plain column for collapsible=none", () => {
    const { container } = mount(
      <SidebarProvider>
        <Sidebar collapsible="none" className="flat">
          <p>flat</p>
        </Sidebar>
      </SidebarProvider>,
    );
    expect(container.querySelector("[data-slot=sidebar-gap]")).toBeNull();
    expect(container.querySelector("[data-slot=sidebar]")).toHaveClass("flat");
    expect(screen.getByText("flat")).toBeInTheDocument();
  });
});

describe("Sidebar (mobile)", () => {
  it("is a sheet that opens with the trigger and carries translated, hidden headings", async () => {
    setWidth(500);
    mount(
      <SidebarProvider>
        <State />
        <SidebarTrigger />
        <Sidebar>
          <p>drawer</p>
        </Sidebar>
      </SidebarProvider>,
    );
    expect(state()).toBe("expanded|true|false|true");
    expect(screen.queryByText("drawer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Toggle the sidebar" }));
    expect(await screen.findByText("drawer")).toBeInTheDocument();
    expect(state()).toBe("expanded|true|true|true");
    expect(screen.getByText("Views")).toBeInTheDocument();
    expect(screen.getByText("Shows the sidebar on a narrow screen.")).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    expect(state()).toBe("expanded|true|false|true");
  });
});

describe("Sidebar parts", () => {
  it("SidebarRail toggles and is labelled", () => {
    mount(
      <SidebarProvider>
        <State />
        <SidebarRail className="rail-x" />
      </SidebarProvider>,
    );
    const rail = screen.getByRole("button", { name: "Toggle the sidebar", hidden: true });
    expect(rail).toHaveAttribute("title", "Toggle the sidebar");
    expect(rail).toHaveClass("rail-x");
    fireEvent.click(rail);
    expect(state()).toBe("collapsed|false|false|false");
  });

  it("renders the structural slots with their data attributes and classes", () => {
    const { container } = mount(
      <SidebarProvider>
        <SidebarInset className="inset-x">main</SidebarInset>
        <SidebarInput placeholder="find" className="in-x" />
        <SidebarHeader className="h-x">head</SidebarHeader>
        <SidebarFooter className="f-x">foot</SidebarFooter>
        <SidebarSeparator className="s-x" />
        <SidebarContent className="c-x">content</SidebarContent>
        <SidebarGroup className="g-x">
          <SidebarGroupLabel>label</SidebarGroupLabel>
          <SidebarGroupAction aria-label="act" />
          <SidebarGroupContent className="gc-x">gc</SidebarGroupContent>
        </SidebarGroup>
      </SidebarProvider>,
    );
    expect(screen.getByRole("main")).toHaveClass("inset-x");
    expect(screen.getByPlaceholderText("find")).toHaveClass("in-x");
    const pairs: [string, string][] = [
      ["sidebar-header", "h-x"],
      ["sidebar-footer", "f-x"],
      ["sidebar-separator", "s-x"],
      ["sidebar-content", "c-x"],
      ["sidebar-group", "g-x"],
      ["sidebar-group-content", "gc-x"],
    ];
    for (const [slot, cls] of pairs) {
      expect(container.querySelector(`[data-slot=${slot}]`), slot).toHaveClass(cls);
    }
    expect(screen.getByLabelText("act")).toHaveAttribute("data-slot", "sidebar-group-action");
    expect(screen.getByText("label")).toHaveAttribute("data-slot", "sidebar-group-label");
  });

  it("asChild swaps the element for the child on labels, actions and sub buttons", () => {
    mount(
      <SidebarProvider>
        <SidebarGroupLabel asChild>
          <h3>heading</h3>
        </SidebarGroupLabel>
        <SidebarGroupAction asChild>
          <a href="#a">group-act</a>
        </SidebarGroupAction>
        <SidebarMenuAction asChild showOnHover>
          <a href="#m">menu-act</a>
        </SidebarMenuAction>
        <SidebarMenuSubButton asChild isActive size="sm">
          <a href="#s">sub-link</a>
        </SidebarMenuSubButton>
      </SidebarProvider>,
    );
    expect(screen.getByRole("heading", { name: "heading" })).toHaveAttribute("data-slot", "sidebar-group-label");
    expect(screen.getByRole("link", { name: "group-act" })).toHaveAttribute("data-slot", "sidebar-group-action");
    const m = screen.getByRole("link", { name: "menu-act" });
    expect(m).toHaveAttribute("data-slot", "sidebar-menu-action");
    expect(m).toHaveClass("md:opacity-0");
    const s = screen.getByRole("link", { name: "sub-link" });
    expect(s).toHaveAttribute("data-active", "true");
    expect(s).toHaveAttribute("data-size", "sm");
    expect(s).toHaveClass("text-xs");
  });

  it("renders menus, items, badges and sub menus", () => {
    mount(
      <SidebarProvider>
        <SidebarMenu className="menu-x">
          <SidebarMenuItem className="item-x">
            <SidebarMenuButton isActive variant="outline" size="lg">
              go
            </SidebarMenuButton>
            <SidebarMenuAction showOnHover={false}>x</SidebarMenuAction>
            <SidebarMenuBadge className="b-x">3</SidebarMenuBadge>
            <SidebarMenuSub className="sub-x">
              <SidebarMenuSubItem className="si-x">
                <SidebarMenuSubButton>plain-sub</SidebarMenuSubButton>
              </SidebarMenuSubItem>
            </SidebarMenuSub>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarProvider>,
    );
    const btn = screen.getByRole("button", { name: "go" });
    expect(btn).toHaveAttribute("data-active", "true");
    expect(btn).toHaveAttribute("data-size", "lg");
    expect(btn).toHaveClass("h-12");
    expect(screen.getAllByRole("list")[0]).toHaveClass("menu-x");
    expect(screen.getByText("3")).toHaveClass("b-x");
    expect(screen.getByText("plain-sub")).toHaveAttribute("data-active", "false");
    expect(screen.getByText("plain-sub")).toHaveClass("text-sm");
    expect(screen.getByText("x")).not.toHaveClass("md:opacity-0");
  });

  it("shows a tooltip on the menu button only while collapsed on desktop", async () => {
    const { rerender } = mount(
      <SidebarProvider defaultOpen={false}>
        <SidebarMenuButton tooltip="Tip text">btn</SidebarMenuButton>
      </SidebarProvider>,
    );
    fireEvent.focus(screen.getByRole("button", { name: "btn" }));
    expect((await screen.findAllByText("Tip text"))[0]!.closest("[data-slot=tooltip-content]")).not.toHaveAttribute("hidden");
    rerender(
      <I18nextProvider i18n={i18n}>
        <SidebarProvider defaultOpen={false}>
          <SidebarMenuButton tooltip={{ children: "Object tip" }}>btn2</SidebarMenuButton>
        </SidebarProvider>
      </I18nextProvider>,
    );
    fireEvent.focus(screen.getByRole("button", { name: "btn2" }));
    expect((await screen.findAllByText("Object tip")).length).toBeGreaterThan(0);
  });

  it("marks the tooltip hidden while the sidebar is expanded", () => {
    mount(
      <SidebarProvider>
        <SidebarMenuButton tooltip="Hidden tip">btn</SidebarMenuButton>
      </SidebarProvider>,
    );
    fireEvent.focus(screen.getByRole("button", { name: "btn" }));
    expect(screen.getAllByText("Hidden tip")[0]!.closest("[data-slot=tooltip-content]")).toHaveAttribute("hidden");
  });

  it("skeleton draws a text bar of 50-90% width, with an icon on request", () => {
    const { container, rerender } = mount(<SidebarMenuSkeleton className="sk-x" />);
    const text = container.querySelector("[data-sidebar=menu-skeleton-text]") as HTMLElement;
    const width = parseInt(text.style.getPropertyValue("--skeleton-width"), 10);
    expect(width).toBeGreaterThanOrEqual(50);
    expect(width).toBeLessThan(90);
    expect(container.querySelector("[data-sidebar=menu-skeleton-icon]")).toBeNull();
    expect(container.firstElementChild).toHaveClass("sk-x");
    rerender(
      <I18nextProvider i18n={i18n}>
        <SidebarMenuSkeleton showIcon />
      </I18nextProvider>,
    );
    expect(container.querySelector("[data-sidebar=menu-skeleton-icon]")).not.toBeNull();
  });
});
