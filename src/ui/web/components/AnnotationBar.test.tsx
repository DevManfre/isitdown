import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { Annotation } from "@/lib/types.ts";
import { AnnotationBar } from "./AnnotationBar.tsx";

afterEach(() => vi.unstubAllGlobals());

const marker = (over: Partial<Annotation> = {}): Annotation => ({
  id: 7,
  at: "2026-08-21T10:00:00Z",
  label: "Deploy v2",
  colour: "warn",
  providerId: null,
  createdAt: "2026-08-21T10:00:00Z",
  createdBy: null,
  ...over,
});

const calls = (method: string) =>
  vi.mocked(fetch).mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === method);

describe("the annotation bar", () => {
  it("says there are no markers and keeps Add disabled until a label is typed", async () => {
    renderWithProviders(<AnnotationBar annotations={[]} />);
    expect(screen.getByText(i18n.t("annotation.none"))).toBeInTheDocument();
    const add = screen.getByRole("button", { name: i18n.t("annotation.add") });
    expect(add).toBeDisabled();
    await userEvent.type(screen.getByLabelText(i18n.t("annotation.label")), "  ");
    expect(add).toBeDisabled();
  });

  it("posts a fleet-wide marker, then clears the label", async () => {
    renderWithProviders(<AnnotationBar annotations={[]} />);
    const input = screen.getByLabelText(i18n.t("annotation.label"));
    await userEvent.type(input, " Deploy ");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("annotation.add") }));
    await waitFor(() => expect(calls("POST")).toHaveLength(1));
    const body = JSON.parse(String((calls("POST")[0]?.[1] as RequestInit).body));
    expect(body).toMatchObject({ label: "Deploy", colour: "accent" });
    expect(body).not.toHaveProperty("providerId");
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("scopes the marker to a provider and the chosen colour", async () => {
    renderWithProviders(<AnnotationBar annotations={[]} providerId="github" />);
    await userEvent.type(screen.getByLabelText(i18n.t("annotation.label")), "Rollback");
    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.click(await screen.findByRole("option", { name: i18n.t("annotation.colour.danger") }));
    await userEvent.click(screen.getByRole("button", { name: i18n.t("annotation.add") }));
    await waitFor(() => expect(calls("POST")).toHaveLength(1));
    const body = JSON.parse(String((calls("POST")[0]?.[1] as RequestInit).body));
    expect(body).toMatchObject({ label: "Rollback", colour: "danger", providerId: "github" });
  });

  it("does not post when the form is submitted with a blank label", async () => {
    renderWithProviders(<AnnotationBar annotations={[]} />);
    await userEvent.type(screen.getByLabelText(i18n.t("annotation.label")), "   {Enter}");
    expect(calls("POST")).toHaveLength(0);
  });

  it("lists markers with their author, and deletes one", async () => {
    renderWithProviders(
      <AnnotationBar annotations={[marker({ createdBy: "ada" }), marker({ id: 8, label: "Quiet" })]} />,
    );
    expect(screen.getByText("Deploy v2")).toBeInTheDocument();
    expect(screen.getByText(i18n.t("annotation.by", { name: "ada" }))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("annotation.none"))).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: i18n.t("annotation.remove") })[0]!);
    await waitFor(() => expect(calls("DELETE")).toHaveLength(1));
    expect(String(calls("DELETE")[0]?.[0])).toContain("/annotations/7");
  });

  it("lets the operator change the time", async () => {
    renderWithProviders(<AnnotationBar annotations={[]} />);
    const when = screen.getByLabelText(i18n.t("annotation.when"));
    await userEvent.clear(when);
    await userEvent.type(when, "2026-08-21T09:30");
    expect(when).toHaveValue("2026-08-21T09:30");
  });
});
