import { render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import i18n from "@/lib/i18n.ts";
import type { IncidentEvent } from "@/lib/incidentStory.ts";
import type { IncidentRow } from "@/lib/types.ts";
import { IncidentTimeline } from "./IncidentTimeline.tsx";

const incident: IncidentRow = {
  providerId: "github",
  incidentId: "inc1",
  name: "API errors",
  impact: "major",
  status: "resolved",
  startedAt: "2026-08-21T09:00:00Z",
  updatedAt: "2026-08-21T10:30:00Z",
  resolvedAt: "2026-08-21T10:30:00Z",
};

const show = (events: IncidentEvent[]) =>
  render(
    <I18nextProvider i18n={i18n}>
      <IncidentTimeline
        events={events}
        incident={incident}
        spansDays={false}
        draft=""
        onDraft={() => {}}
        onSave={() => {}}
        saving={false}
        onRemoveNote={() => {}}
        removing={false}
      />
    </I18nextProvider>,
  );

describe("IncidentTimeline", () => {
  it("says an incident opened, was observed worsening, and resolved with how long it ran", () => {
    show([
      { type: "opened", at: "2026-08-21T09:00:00Z" },
      { type: "observed", at: "2026-08-21T09:30:00Z", status: "major_outage" },
      { type: "resolved", at: "2026-08-21T10:30:00Z" },
    ]);
    expect(screen.getByText(i18n.t("incident.event.opened"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("incident.event.observed"))).toBeInTheDocument();
    expect(screen.getByText(i18n.t("incident.event.resolved"))).toBeInTheDocument();
    expect(screen.getByText("1.5 hr")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });
});
