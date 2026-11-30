import { render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import i18n from "@/lib/i18n.ts";
import type { Lifeline } from "@/lib/incidentStory.ts";
import { IncidentLifeline } from "./IncidentLifeline.tsx";

const line = (over: Partial<Lifeline> = {}): Lifeline => ({
  fromIso: "2026-08-21T09:00:00Z",
  toIso: "2026-08-21T10:00:00Z",
  open: false,
  segments: ["ok", "degraded", "down", "none"],
  markers: [
    { pct: 0, kind: "opened" },
    { pct: 40, kind: "alert" },
    { pct: 50, kind: "failed" },
    { pct: 100, kind: "resolved" },
  ],
  ...over,
});

const show = (value: Lifeline) =>
  render(
    <I18nextProvider i18n={i18n}>
      <IncidentLifeline line={value} />
    </I18nextProvider>,
  );

describe("IncidentLifeline", () => {
  it("names every colour it draws in a legend, including unmeasured stretches and failed sends", () => {
    show(line());
    expect(screen.getByText(i18n.t("incident.life.unmeasured"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("incident.life.alert"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("incident.life.failed"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("incident.life.down"))).toBeInTheDocument();
  });

  it("leaves out legend entries for what is not drawn", () => {
    show(line({ segments: ["ok", "ok"], markers: [{ pct: 0, kind: "opened" }, { pct: 100, kind: "now" }], open: true }));
    expect(screen.queryByText(i18n.t("incident.life.unmeasured"))).not.toBeInTheDocument();
    expect(screen.queryByText(i18n.t("incident.life.alert"))).not.toBeInTheDocument();
    expect(screen.queryByText(i18n.t("incident.life.failed"))).not.toBeInTheDocument();
    expect(screen.getByText(i18n.t("incident.life.now", { at: "" }), { exact: false })).toBeInTheDocument();
  });

  it("counts a note like an alert in the legend", () => {
    show(line({ markers: [{ pct: 0, kind: "opened" }, { pct: 30, kind: "note" }, { pct: 100, kind: "resolved" }] }));
    expect(screen.getByText(i18n.t("incident.life.alert"))).toBeInTheDocument();
  });
});
