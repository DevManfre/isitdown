import { render, screen } from "@testing-library/react";
import { createHashRouter, RouterProvider } from "react-router";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import i18n from "@/lib/i18n.ts";
import type { Lifeline, Verdict } from "@/lib/incidentStory.ts";
import type { IncidentDetail } from "@/lib/types.ts";
import { IncidentHero } from "./IncidentHero.tsx";

const detail: IncidentDetail = {
  incident: {
    providerId: "github",
    incidentId: "inc1",
    name: "API errors",
    impact: "major",
    status: "investigating",
    startedAt: "2026-08-21T09:00:00Z",
    updatedAt: "2026-08-21T09:10:00Z",
    resolvedAt: null,
  },
  timeline: [],
  actionLog: [],
  polls: [],
  otherActiveIncidents: [],
  notes: [],
};
const line: Lifeline = { fromIso: detail.incident.startedAt, toIso: detail.incident.updatedAt, open: true, segments: ["down"], markers: [] };
const verdict: Verdict = { kind: "active", sent: 0, failed: 0 };

const show = (copied: string | undefined) => {
  const router = createHashRouter([
    {
      path: "*",
      element: (
        <I18nextProvider i18n={i18n}>
          <IncidentHero
            detail={detail}
            providerName="GitHub"
            verdict={verdict}
            line={line}
            follow={{ pending: false, error: undefined, onToggle: () => {} }}
            onCopyPayload={() => {}}
            copied={copied}
          />
        </I18nextProvider>
      ),
    },
  ]);
  return render(<RouterProvider router={router} />);
};

describe("IncidentHero", () => {
  it("says nothing about the clipboard until something was copied", async () => {
    show(undefined);
    await screen.findByRole("heading", { name: "API errors" });
    expect(screen.queryByText("Copied the payload")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("status").some((el) => el.textContent === "Copied the payload")).toBe(false);
  });

  it("announces what was copied", async () => {
    show("Copied the payload");
    expect(await screen.findByText("Copied the payload")).toHaveAttribute("role", "status");
  });
});
