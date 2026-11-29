import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { Badge } from "./badge.tsx";
import { Button } from "./button.tsx";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "./card.tsx";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator, CommandShortcut } from "./command.tsx";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./dialog.tsx";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { Pagination, PaginationContent, PaginationEllipsis, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from "./pagination.tsx";
import { ScrollArea, ScrollBar } from "./scroll-area.tsx";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "./select.tsx";
import { Separator } from "./separator.tsx";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "./sheet.tsx";
import { StepPanel, Stepper } from "./stepper.tsx";
import { Table, TableBody, TableCaption, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "./table.tsx";
import { Toggle } from "./toggle.tsx";
import { ToggleGroup, ToggleGroupItem } from "./toggle-group.tsx";

const mount = (ui: React.ReactElement) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

describe("Badge and Button", () => {
  it("render as the child element with asChild and keep their slot", () => {
    mount(
      <>
        <Badge asChild variant="muted"><a href="#b">badge-link</a></Badge>
        <Button asChild variant="outline" size="sm"><a href="#x">button-link</a></Button>
      </>,
    );
    expect(screen.getByRole("link", { name: "badge-link" })).toHaveAttribute("data-slot", "badge");
    const link = screen.getByRole("link", { name: "button-link" });
    expect(link).toHaveAttribute("data-slot", "button");
    expect(link).toHaveAttribute("data-variant", "outline");
    expect(link).toHaveAttribute("data-size", "sm");
  });

  it("default to a span and a default-variant button", () => {
    mount(<><Badge>plain</Badge><Button>go</Button></>);
    expect(screen.getByText("plain").tagName).toBe("SPAN");
    expect(screen.getByRole("button", { name: "go" })).toHaveAttribute("data-variant", "default");
  });
});

describe("Card and Table parts", () => {
  it("expose a slot each", () => {
    const { container } = mount(
      <Card>
        <CardHeader><CardTitle>t</CardTitle><CardDescription>d</CardDescription><CardAction>a</CardAction></CardHeader>
        <CardContent>c</CardContent>
        <CardFooter>f</CardFooter>
      </Card>,
    );
    for (const slot of ["card", "card-header", "card-title", "card-description", "card-action", "card-content", "card-footer"]) {
      expect(container.querySelector(`[data-slot=${slot}]`), slot).not.toBeNull();
    }
  });

  it("table renders head, body, footer, caption and rows", () => {
    mount(
      <Table>
        <TableCaption>cap</TableCaption>
        <TableHeader><TableRow><TableHead>h</TableHead></TableRow></TableHeader>
        <TableBody><TableRow><TableCell>cell</TableCell></TableRow></TableBody>
        <TableFooter><TableRow><TableCell>foot</TableCell></TableRow></TableFooter>
      </Table>,
    );
    expect(screen.getByRole("table")).toHaveAccessibleName("cap");
    expect(screen.getByRole("columnheader", { name: "h" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "cell" })).toHaveAttribute("data-slot", "table-cell");
    expect(screen.getByText("foot").closest("tfoot")).not.toBeNull();
  });
});

describe("Separator", () => {
  it("is decorative and horizontal by default, and semantic when asked", () => {
    const a = mount(<Separator />);
    expect(a.container.querySelector("[data-slot=separator]")).toHaveAttribute("data-orientation", "horizontal");
    expect(screen.queryByRole("separator")).toBeNull();
    a.unmount();
    mount(<Separator orientation="vertical" decorative={false} />);
    expect(screen.getByRole("separator")).toHaveAttribute("aria-orientation", "vertical");
  });
});

describe("Toggle and ToggleGroup", () => {
  it("a toggle reports its pressed state", () => {
    const onPressedChange = vi.fn();
    mount(<Toggle onPressedChange={onPressedChange}>bold</Toggle>);
    fireEvent.click(screen.getByRole("button", { name: "bold" }));
    expect(onPressedChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole("button", { name: "bold" })).toHaveAttribute("data-state", "on");
  });

  it("items take the group's variant and size, falling back to their own outside it", () => {
    const { container } = mount(
      <ToggleGroup type="single" variant="outline" size="sm" spacing={2} defaultValue="a">
        <ToggleGroupItem value="a">A</ToggleGroupItem>
        <ToggleGroupItem value="b">B</ToggleGroupItem>
      </ToggleGroup>,
    );
    const a = screen.getByRole("radio", { name: "A" });
    expect(a).toHaveAttribute("data-variant", "outline");
    expect(a).toHaveAttribute("data-size", "sm");
    expect(a).toHaveAttribute("data-spacing", "2");
    expect(container.querySelector("[data-slot=toggle-group]")).toHaveAttribute("data-spacing", "2");
    fireEvent.click(screen.getByRole("radio", { name: "B" }));
    expect(screen.getByRole("radio", { name: "B" })).toHaveAttribute("data-state", "on");
  });

  it("an item outside a group uses its own props", () => {
    mount(
      <ToggleGroup type="multiple">
        <ToggleGroupItem value="a" variant="outline" size="lg" className="mine">A</ToggleGroupItem>
      </ToggleGroup>,
    );
    expect(screen.getByRole("button", { name: "A" })).toHaveClass("mine");
  });
});

describe("Pagination", () => {
  it("labels the nav, the arrows and the active page", () => {
    const onClick = vi.fn();
    mount(
      <Pagination className="p-x">
        <PaginationContent>
          <PaginationItem><PaginationPrevious onClick={onClick} /></PaginationItem>
          <PaginationItem><PaginationLink isActive>1</PaginationLink></PaginationItem>
          <PaginationItem><PaginationLink>2</PaginationLink></PaginationItem>
          <PaginationItem><PaginationEllipsis /></PaginationItem>
          <PaginationItem><PaginationNext /></PaginationItem>
        </PaginationContent>
      </Pagination>,
    );
    expect(screen.getByRole("navigation", { name: "Pagination" })).toHaveClass("p-x");
    expect(screen.getByRole("button", { name: "1" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "2" })).not.toHaveAttribute("aria-current");
    fireEvent.click(screen.getByRole("button", { name: /previous/i }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /next/i })).toBeInTheDocument();
  });
});

describe("ScrollArea", () => {
  it("wraps its children in a viewport, with either scrollbar orientation", () => {
    const { container } = mount(
      <ScrollArea className="sa-x" type="always" style={{ height: 40 }}>
        <p>inside</p>
        <ScrollBar orientation="horizontal" className="sb-x" />
      </ScrollArea>,
    );
    expect(container.querySelector("[data-slot=scroll-area]")).toHaveClass("sa-x");
    expect(container.querySelector("[data-slot=scroll-area-viewport]")).toContainElement(screen.getByText("inside"));
  });
});

describe("Sheet", () => {
  it.each(["top", "right", "bottom", "left"] as const)("slides in from the %s with a labelled close button", (side) => {
    mount(
      <Sheet open>
        <SheetContent side={side}>
          <SheetHeader><SheetTitle>title</SheetTitle><SheetDescription>desc</SheetDescription></SheetHeader>
          <SheetFooter>foot</SheetFooter>
        </SheetContent>
      </Sheet>,
    );
    expect(screen.getByRole("dialog")).toHaveClass(side === "top" || side === "bottom" ? "inset-x-0" : "inset-y-0");
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("can omit the close button, and closes through onOpenChange", () => {
    const onOpenChange = vi.fn();
    mount(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent showCloseButton={false}>
          <SheetTitle>t</SheetTitle>
          <SheetDescription>d</SheetDescription>
        </SheetContent>
      </Sheet>,
    );
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("Dialog", () => {
  it("renders header, body and footer, with a close button unless turned off", () => {
    const a = mount(
      <Dialog open>
        <DialogContent>
          <DialogHeader><DialogTitle>title</DialogTitle><DialogDescription>desc</DialogDescription></DialogHeader>
          <DialogBody>body</DialogBody>
          <DialogFooter>foot</DialogFooter>
        </DialogContent>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "title" })).toBeInTheDocument();
    expect(screen.getByText("body")).toHaveAttribute("data-slot", "dialog-body");
    expect(screen.getByText("foot")).toHaveAttribute("data-slot", "dialog-footer");
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    a.unmount();
    mount(
      <Dialog open>
        <DialogContent showCloseButton={false}><DialogTitle>t</DialogTitle><DialogDescription>d</DialogDescription></DialogContent>
      </Dialog>,
    );
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });
});

describe("Command", () => {
  it("filters its items by the typed text and shows the empty state", async () => {
    mount(
      <Command>
        <CommandInput placeholder="search" />
        <CommandList>
          <CommandEmpty>nothing</CommandEmpty>
          <CommandGroup heading="Group">
            <CommandItem>Alpha<CommandShortcut>A</CommandShortcut></CommandItem>
            <CommandSeparator />
            <CommandItem>Beta</CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>,
    );
    const input = screen.getByPlaceholderText("search");
    fireEvent.change(input, { target: { value: "bet" } });
    await waitFor(() => expect(screen.queryByText("Alpha")).toBeNull());
    expect(screen.getByText("Beta")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(await screen.findByText("nothing")).toBeInTheDocument();
  });
});

describe("DropdownMenu", () => {
  it("opens, and its items, checkboxes and radios report choices", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onCheck = vi.fn();
    const onRadio = vi.fn();
    mount(
      <DropdownMenu>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel inset>Label</DropdownMenuLabel>
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={onSelect} inset variant="destructive">Do it<DropdownMenuShortcut>⌘D</DropdownMenuShortcut></DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem checked onCheckedChange={onCheck}>Check</DropdownMenuCheckboxItem>
          <DropdownMenuRadioGroup value="a" onValueChange={onRadio}>
            <DropdownMenuRadioItem value="a">Radio A</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="b">Radio B</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger inset>More</DropdownMenuSubTrigger>
            <DropdownMenuSubContent><DropdownMenuItem>Deep</DropdownMenuItem></DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.click(screen.getByRole("button", { name: "open" }));
    expect(await screen.findByRole("menuitemcheckbox", { name: "Check" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitemradio", { name: "Radio A" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("menuitemradio", { name: "Radio B" }));
    expect(onRadio).toHaveBeenCalledWith("b");
    await user.click(screen.getByText("open"));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Check" }));
    expect(onCheck).toHaveBeenCalledWith(false);
    await user.click(screen.getByText("open"));
    await user.click(await screen.findByRole("menuitem", { name: /Do it/ }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe("Select", () => {
  it("shows the chosen value and reports a new choice", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    mount(
      <Select defaultValue="a" onValueChange={onValueChange}>
        <SelectTrigger size="sm" aria-label="pick"><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          <SelectGroup>
            <SelectLabel>Group</SelectLabel>
            <SelectItem value="a">Apple</SelectItem>
            <SelectSeparator />
            <SelectItem value="b">Banana</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>,
    );
    const trigger = screen.getByRole("combobox", { name: "pick" });
    expect(trigger).toHaveTextContent("Apple");
    expect(trigger).toHaveAttribute("data-size", "sm");
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Banana" }));
    expect(onValueChange).toHaveBeenCalledWith("b");
  });
});

describe("Stepper", () => {
  const steps = [{ label: "One" }, { label: "Two" }, { label: "Three" }];

  it("marks the current step and makes only the others clickable when a handler is given", () => {
    const onStepClick = vi.fn();
    mount(<Stepper steps={steps} currentStep={2} onStepClick={onStepClick} />);
    expect(screen.getByText("Two")).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("One")).not.toHaveAttribute("aria-current");
    expect(screen.queryByRole("button", { name: "Two" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "One" }));
    fireEvent.click(screen.getByRole("button", { name: "Three" }));
    expect(onStepClick.mock.calls).toEqual([[1], [3]]);
  });

  it("is inert without a handler", () => {
    const { container } = mount(<Stepper steps={steps} currentStep={1} />);
    expect(screen.queryByRole("button")).toBeNull();
    const buttons = container.querySelectorAll("button");
    expect(buttons).toHaveLength(3);
    for (const b of buttons) {
      expect(b).toBeDisabled();
      expect(b).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("shows a check for completed steps and the number for upcoming ones", () => {
    const { container } = mount(<Stepper steps={steps} currentStep={3} className="st-x" />);
    expect(container.querySelectorAll("svg")).toHaveLength(2);
    expect(container.querySelector("ol")).toHaveClass("st-x");
    const upcoming = mount(<Stepper steps={steps} currentStep={1} />);
    expect(upcoming.container.textContent).toContain("2");
  });

  it("StepPanel renders its children inside the given class", () => {
    mount(<StepPanel className="panel-x"><p>panel body</p></StepPanel>);
    expect(screen.getByText("panel body").closest(".panel-x")).not.toBeNull();
  });
});
