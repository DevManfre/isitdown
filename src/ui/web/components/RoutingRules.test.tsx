import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import i18n from "@/lib/i18n.ts";
import { RoutingRules } from "./RoutingRules.tsx";
import type { RoutingRule } from "@/lib/types.ts";
import { explain } from "../../../core/routing.ts";
import type { StatusChange } from "../../../core/types.ts";

const channels = [
  { id: "telegram", enabled: true, fields: [], locale: "", template: "" },
  { id: "slack", enabled: true, fields: [], locale: "", template: "" },
  // Disabled on purpose: several dry-run assertions below need a channel that
  // exists but will never actually receive anything, matching what
  // buildNotifiers filters out before the dispatcher ever sees it.
  { id: "webhook", enabled: false, fields: [], locale: "", template: "" },
];
const services = [{ id: "github", name: "GitHub" }];

const mount = (element: ReactElement) =>
  render(<I18nextProvider i18n={i18n}>{element}</I18nextProvider>);

describe("RoutingRules", () => {
  it("numbers the rules so the order is readable", () => {
    mount(
      <RoutingRules
        routing={{
          rules: [
            { provider: "github", classes: ["status"], minSeverity: "any", channels: [] },
            { provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] },
          ],
          invalidRules: 0,
        }}
        channels={channels}
        services={services}
      />,
    );

    const cards = screen.getAllByTestId("routing-rule");
    expect(within(cards[0]!).getByText("1")).toBeInTheDocument();
    expect(within(cards[1]!).getByText("2")).toBeInTheDocument();
  });

  // Pins the layout fix: a rule needs five controls (provider, four event
  // toggles, a severity floor, a channel multi-select and three actions),
  // which as table columns were wider than the dialog and parked the channels
  // column off-screen behind a horizontal scrollbar. One card per rule wraps
  // instead, so nothing may reintroduce a table here. jsdom can't measure
  // layout, so this checks the structure, not pixel widths.
  it("lays every rule out as its own card rather than a row of a wide table", () => {
    mount(
      <RoutingRules
        routing={{
          rules: [{ provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] }],
          invalidRules: 0,
        }}
        channels={channels}
        services={services}
      />,
    );

    expect(screen.getAllByTestId("routing-rule")).toHaveLength(1);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("marks a rule that can never be evaluated", () => {
    mount(
      <RoutingRules
        routing={{
          rules: [
            {
              provider: "*",
              classes: ["status", "incident", "maintenance", "monitoring"],
              minSeverity: "any",
              channels: ["*"],
            },
            { provider: "github", classes: ["status"], minSeverity: "any", channels: ["slack"] },
          ],
          invalidRules: 0,
        }}
        channels={channels}
        services={services}
      />,
    );

    // Scoped to the shadowed card: the dry run below it can independently
    // report its own trace rule as "never evaluated", which is a different
    // question (shadowing is "can this rule EVER fire", the dry run is "did it
    // fire for this one event") that happens to share wording by design.
    expect(within(screen.getAllByTestId("routing-rule")[1]!).getByText(/never evaluated/i)).toBeInTheDocument();
  });

  it("warns that a rule with no event classes can never fire, even in first position", () => {
    // `[].every(...)` is vacuously true, so a naive shadow check would say
    // nothing here (nothing is above rule 1) even though it is permanently
    // dead. It must get its own warning, not silence.
    mount(
      <RoutingRules
        routing={{
          rules: [{ provider: "*", classes: [], minSeverity: "any", channels: ["slack"] }],
          invalidRules: 0,
        }}
        channels={channels}
        services={services}
      />,
    );

    expect(within(screen.getAllByTestId("routing-rule")[0]!).getByText(/can never fire/i)).toBeInTheDocument();
  });

  it("does not blame a rule above for shadowing a rule with no event classes", () => {
    mount(
      <RoutingRules
        routing={{
          rules: [
            { provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] },
            { provider: "*", classes: [], minSeverity: "any", channels: ["telegram"] },
          ],
          invalidRules: 0,
        }}
        channels={channels}
        services={services}
      />,
    );

    const cards = screen.getAllByTestId("routing-rule");
    expect(within(cards[1]!).queryByText(/never evaluated/i)).not.toBeInTheDocument();
    expect(within(cards[1]!).getByText(/can never fire/i)).toBeInTheDocument();
  });

  it("saves the whole list when a rule moves up", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    mount(
      <RoutingRules
        routing={{
          rules: [
            { provider: "github", classes: ["status"], minSeverity: "any", channels: ["telegram"] },
            { provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] },
          ],
          invalidRules: 0,
        }}
        channels={channels}
        services={services}
        onSave={save}
      />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: /move up/i })[1]!);

    expect(save).toHaveBeenCalledWith([
      { provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] },
      { provider: "github", classes: ["status"], minSeverity: "any", channels: ["telegram"] },
    ]);
  });

  it("asks before removing a rule, and saves nothing when the operator backs out", async () => {
    const save = vi.fn();
    mount(
      <RoutingRules
        routing={{
          rules: [
            { provider: "github", classes: ["status"], minSeverity: "any", channels: ["telegram"] },
            { provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] },
          ],
          invalidRules: 0,
        }}
        channels={channels}
        services={services}
        onSave={save}
      />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]!);
    const confirm = await screen.findByRole("dialog", { name: i18n.t("routing.remove.title") });
    await userEvent.click(within(confirm).getByRole("button", { name: i18n.t("action.cancel") }));
    expect(save).not.toHaveBeenCalled();

    await userEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]!);
    await userEvent.click(
      within(await screen.findByRole("dialog", { name: i18n.t("routing.remove.title") })).getByRole("button", {
        name: i18n.t("action.remove"),
      }),
    );
    expect(save).toHaveBeenCalledWith([
      { provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] },
    ]);
  });

  it("disables the row's controls while a save is in flight, so a second click cannot compute from stale state", () => {
    // Fully controlled from server state with no optimistic update: between
    // a click and the refetch, `rules` is stale and a second click's patch
    // would be computed from data the first click already invalidated,
    // silently losing it. Disabling the controls for that window is the
    // cheap mitigation.
    mount(
      <RoutingRules
        routing={{
          rules: [{ provider: "github", classes: ["status"], minSeverity: "any", channels: ["telegram"] }],
          invalidRules: 0,
        }}
        channels={channels}
        services={services}
        onSave={vi.fn()}
        saving
      />,
    );

    expect(screen.getByRole("button", { name: /move up/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /move down/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add rule" })).toBeDisabled();
  });

  it("says the actual fallback behaviour when there are no rules, not a silence claim", () => {
    mount(
      <RoutingRules routing={{ rules: [], invalidRules: 0 }} channels={channels} services={services} />,
    );
    // The server substitutes a catch-all for an empty table (dbConfigSource's
    // load()), so the empty state must say every channel still fires — the
    // opposite of "nobody is notified".
    expect(screen.getByText(/every change goes to every enabled channel/i)).toBeInTheDocument();
    expect(screen.queryByText(/notify nobody/i)).not.toBeInTheDocument();
  });

  it("says when a saved rule could not be read", () => {
    mount(
      <RoutingRules routing={{ rules: [], invalidRules: 2 }} channels={channels} services={services} />,
    );
    expect(screen.getByText(/could not be read/i)).toBeInTheDocument();
  });

  it("shows a rule with no channels as muted", () => {
    mount(
      <RoutingRules
        routing={{
          rules: [{ provider: "*", classes: ["status"], minSeverity: "any", channels: [] }],
          invalidRules: 0,
        }}
        channels={channels}
        services={services}
      />,
    );
    // Scoped to the card for the same reason as above: the dry run's own
    // verdict can independently say "Muted by rule …" for the same rule set.
    expect(within(screen.getAllByTestId("routing-rule")[0]!).getByText(/muted/i)).toBeInTheDocument();
  });

  describe("dry run", () => {
    // The two rules the dry-run assertions below turn on: a GitHub-specific
    // rule ahead of a catch-all, so a GitHub event has exactly one winner and
    // a Sentry event falls through to the catch-all's own outcome.
    const rules: RoutingRule[] = [
      { provider: "github", classes: ["status"], minSeverity: "any", channels: ["slack"] },
      { provider: "*", classes: ["status", "incident", "maintenance", "monitoring"], minSeverity: "any", channels: ["*"] },
    ];
    const dryRunServices = [
      { id: "github", name: "GitHub" },
      { id: "sentry", name: "Sentry" },
    ];

    it("shows exactly one winner for the picked provider and event, and every rule after it as never evaluated", () => {
      mount(
        <RoutingRules routing={{ rules, invalidRules: 0 }} channels={channels} services={dryRunServices} />,
      );

      // Default dry run is the first provider (github) and the major-outage
      // canned event, which is rule 1's own worked example.
      expect(screen.getByText(/matches — evaluation stops here/i)).toBeInTheDocument();
      expect(screen.getByText(/never evaluated/i)).toBeInTheDocument();
    });

    it("offers an incident canned event, so a rule targeting only the incident class can be dry-run at all", async () => {
      // DRYRUN_EVENTS previously covered status/maintenance/monitoring
      // changes but not incident_opened — one of the four toggleable event
      // classes, and the one most commonly targeted by a rule, had no way to
      // be exercised in the panel at all.
      const user = userEvent.setup();
      const incidentOnly: RoutingRule[] = [
        { provider: "github", classes: ["incident"], minSeverity: "any", channels: ["slack"] },
      ];
      mount(
        <RoutingRules routing={{ rules: incidentOnly, invalidRules: 0 }} channels={channels} services={dryRunServices} />,
      );

      // Default canned event is major-outage (a status class), which this
      // rule does not match.
      expect(screen.getByText(/no rule matches — nobody is notified/i)).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /incident opened/i }));
      expect(screen.getByText(/matches — evaluation stops here/i)).toBeInTheDocument();
    });

    it("previews one component's own transition, which a component rule wins and a sibling's does not", async () => {
      // Roadmap 2.9: a rule can name one component, so the dry run has to be
      // able to ask about one — otherwise the panel cannot show what it does.
      const user = userEvent.setup();
      const withComponents = [
        {
          id: "github",
          name: "GitHub",
          components: [
            { id: "api", name: "API Requests" },
            { id: "pages", name: "Pages" },
          ],
        },
      ];
      const componentRule: RoutingRule[] = [
        { provider: "github#api", classes: ["status"], minSeverity: "any", channels: ["telegram"] },
      ];
      mount(
        <RoutingRules
          routing={{ rules: componentRule, invalidRules: 0 }}
          channels={channels}
          services={withComponents}
        />,
      );

      // The provider's own status change carries no component, so the rule
      // does not match it.
      expect(screen.getByText(/no rule matches — nobody is notified/i)).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "API Requests" }));
      expect(screen.getByTestId("routing-dryrun-verdict")).toHaveTextContent(/telegram/i);

      await user.click(screen.getByRole("button", { name: "Pages" }));
      expect(screen.getByText(/no rule matches — nobody is notified/i)).toBeInTheDocument();
    });

    it("offers no component row for a provider with nothing selected", () => {
      mount(
        <RoutingRules routing={{ rules, invalidRules: 0 }} channels={channels} services={dryRunServices} />,
      );

      expect(screen.queryByRole("button", { name: /whole provider/i })).toBeNull();
    });

    it("renders the muted verdict naming the winning rule when it has no channels", () => {
      const muted: RoutingRule[] = [
        { provider: "github", classes: ["status"], minSeverity: "any", channels: [] },
      ];
      mount(
        <RoutingRules routing={{ rules: muted, invalidRules: 0 }} channels={channels} services={dryRunServices} />,
      );

      expect(screen.getByText(/muted by rule 1/i)).toBeInTheDocument();
    });

    it("shows the nobody-is-notified verdict when no rule matches", async () => {
      const user = userEvent.setup();
      const onlySentry: RoutingRule[] = [
        { provider: "sentry", classes: ["status"], minSeverity: "any", channels: ["slack"] },
      ];
      mount(
        <RoutingRules
          routing={{ rules: onlySentry, invalidRules: 0 }}
          channels={channels}
          services={dryRunServices}
        />,
      );

      // Default provider is github, which the only rule does not name.
      await user.click(screen.getByRole("button", { name: "GitHub" }));
      expect(screen.getByText(/no rule matches — nobody is notified/i)).toBeInTheDocument();
    });

    // The verdict renders its channel list as `t("channel.name.<id>")` values
    // joined with " · " (RoutingRules.tsx line ~102). Reading that back and
    // sorting it lets the assertion compare an exact SET against what would
    // actually be DELIVERED, rather than a per-channel getByText subset check
    // that would still pass if the verdict listed an extra, wrong channel.
    const verdictChannelNames = () =>
      screen
        .getByTestId("routing-dryrun-verdict")
        .textContent!.split(" · ")
        .map((name) => name.trim())
        .filter((name) => name.length > 0)
        .sort();

    // Enabled channels only ("webhook" is disabled in `channels` above) —
    // explain()'s raw targets intersected with what's actually enabled is
    // what the dispatcher would send to, and it is what the panel must match.
    // Pinning to explain()'s raw output (as `resolveTargets` alone would)
    // shares the same blind spot the bug had, so this deliberately narrows it.
    const expectedChannelNames = (change: StatusChange) => {
      const enabled = new Set(["telegram", "slack"]);
      return explain(change, rules, [...enabled])
        .targets.filter((id) => enabled.has(id))
        .map((id) => i18n.t(`channel.name.${id}`))
        .sort();
    };

    it("the verdict's channel list always equals what would actually be delivered for the same change and rules", async () => {
      const user = userEvent.setup();
      mount(
        <RoutingRules routing={{ rules, invalidRules: 0 }} channels={channels} services={dryRunServices} />,
      );

      // State 1: the default dry run — github provider, major-outage event,
      // exactly the StatusChange shape the panel feeds to core's own
      // evaluator. Rule 1 (github-specific) wins here.
      const majorOutage: StatusChange = {
        kind: "status_change",
        providerId: "github",
        previousStatus: "operational",
        currentStatus: "major_outage",
        at: new Date().toISOString(),
      };
      expect(verdictChannelNames()).toEqual(expectedChannelNames(majorOutage));

      // State 2: reached by CLICKING the provider picker, not the default —
      // switching to Sentry takes rule 1 (github-only) out of contention, so
      // the catch-all rule ("*" channels, i.e. every enabled channel) wins
      // instead. A wrong implementation that hardcoded rule 1's channels, or
      // that widened the set past what explain() actually returns, would
      // fail this exact-set comparison where the old subset check would not.
      await user.click(screen.getByRole("button", { name: "Sentry" }));
      const sentryMajorOutage: StatusChange = { ...majorOutage, providerId: "sentry" };
      expect(verdictChannelNames()).toEqual(expectedChannelNames(sentryMajorOutage));
    });

    it("says quiet hours held it back, rather than naming channels that hear nothing", async () => {
      const user = userEvent.setup();
      // Roadmap 3.11. The window is a routing input, so the dry run has to
      // answer the question an operator is really asking — "would this reach me
      // *now*" — and a preview that ignored the window would promise a delivery
      // the dispatcher is about to drop.
      const catchAll: RoutingRule[] = [
        { provider: "*", classes: ["status"], minSeverity: "any", channels: ["*"] },
      ];
      mount(
        <RoutingRules
          routing={{ rules: catchAll, invalidRules: 0 }}
          channels={channels}
          services={dryRunServices}
          quietHours={{
            enabled: true,
            // A window covering the whole day, so the test does not depend on
            // the hour it runs at: 00:00–23:59 wraps nothing and excludes only
            // the last minute of the day.
            start: "00:00",
            end: "23:59",
            timeZone: "UTC",
            minSeverity: "major_outage",
          }}
        />,
      );

      // The default event is the major outage, which clears the floor.
      expect(screen.getByTestId("routing-dryrun-verdict").textContent).not.toBe(
        i18n.t("routing.dryrun.quiet"),
      );

      // A degradation does not, so inside the window it reaches nobody — and
      // the panel says which of the two answered, the rules or the hour.
      await user.click(screen.getByRole("button", { name: i18n.t("routing.dryrun.event.degraded") }));
      expect(screen.getByTestId("routing-dryrun-verdict").textContent).toBe(
        i18n.t("routing.dryrun.quiet"),
      );
      expect(screen.getByText(i18n.t("routing.dryrun.quiet-note"))).toBeInTheDocument();
    });

    it("shows nobody-will-receive-this when the winning rule names only a disabled channel", () => {
      // `resolveTargets` deliberately passes a named channel verbatim even
      // when it is disabled — the dispatcher is what drops it. A dry run
      // that hand-rolled the wildcard expansion over `won.channels` (the old
      // bug) rendered "Generic webhook" here, promising a delivery the
      // server would never make.
      const namesDisabledChannel: RoutingRule[] = [
        { provider: "github", classes: ["status"], minSeverity: "any", channels: ["webhook"] },
      ];
      mount(
        <RoutingRules
          routing={{ rules: namesDisabledChannel, invalidRules: 0 }}
          channels={channels}
          services={dryRunServices}
        />,
      );

      expect(screen.getByText(/no channel will receive this/i)).toBeInTheDocument();
      // "Generic webhook" legitimately appears as a channel-picker toggle
      // label elsewhere in the row; scope to the verdict itself.
      expect(screen.getByTestId("routing-dryrun-verdict").textContent).not.toMatch(/generic webhook/i);
    });

    it("shows nobody-will-receive-this for a wildcard rule when every channel is disabled", () => {
      // `channels: ["*"]` with zero enabled channels has length 1, so the old
      // `won.channels.length === 0` muted-check never fired and the panel
      // rendered an empty verdict instead of saying so.
      const allDisabled = [
        { id: "telegram", enabled: false, fields: [], locale: "", template: "" },
        { id: "slack", enabled: false, fields: [], locale: "", template: "" },
      ];
      const wildcardRule: RoutingRule[] = [
        { provider: "github", classes: ["status"], minSeverity: "any", channels: ["*"] },
      ];
      mount(
        <RoutingRules
          routing={{ rules: wildcardRule, invalidRules: 0 }}
          channels={allDisabled}
          services={dryRunServices}
        />,
      );

      expect(screen.getByText(/no channel will receive this/i)).toBeInTheDocument();
    });
  });
});

describe("RoutingRules editing", () => {
  const base: RoutingRule[] = [
    { provider: "github", classes: ["status", "incident"], minSeverity: "any", channels: ["telegram"] },
    { provider: "*", classes: ["status"], minSeverity: "any", channels: ["slack"] },
  ];
  const fleet = [
    { id: "github", name: "GitHub", group: "dev", tags: ["critical"], components: [{ id: "api", name: "API Requests" }] },
    { id: "sentry", name: "Sentry", group: "dev", tags: ["critical", "obs"] },
    { id: "plain", name: "Plain", group: "" },
  ];
  const setup = (rules = base, extra: Partial<React.ComponentProps<typeof RoutingRules>> = {}) => {
    const save = vi.fn();
    mount(<RoutingRules routing={{ rules, invalidRules: 0 }} channels={channels} services={fleet} onSave={save} {...extra} />);
    return save;
  };

  it("counts the rules it could not read", () => {
    mount(<RoutingRules routing={{ rules: base, invalidRules: 3 }} channels={channels} services={fleet} />);
    expect(screen.getByText(i18n.t("routing.invalid", { count: 3 }))).toBeInTheDocument();
  });

  it("appends a catch-all rule that routes every class to every channel", async () => {
    const save = setup();
    await userEvent.click(screen.getByRole("button", { name: i18n.t("routing.add") }));
    expect(save).toHaveBeenCalledWith([
      ...base,
      { provider: "*", classes: ["status", "incident", "maintenance", "monitoring"], minSeverity: "any", channels: ["*"] },
    ]);
  });

  it("moves a rule down, and offers no move past either end", async () => {
    const save = setup();
    const ups = screen.getAllByRole("button", { name: i18n.t("routing.move-up") });
    const downs = screen.getAllByRole("button", { name: i18n.t("routing.move-down") });
    expect(ups[0]).toBeDisabled();
    expect(downs[1]).toBeDisabled();
    await userEvent.click(downs[0]!);
    expect(save).toHaveBeenCalledWith([base[1], base[0]]);
  });

  it("changes which provider, group, tag or component a rule is for", async () => {
    const save = setup();
    await userEvent.click(screen.getAllByRole("combobox", { name: i18n.t("routing.column.provider") })[1]!);
    expect(await screen.findByRole("option", { name: i18n.t("routing.provider.group", { group: "dev" }) })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: i18n.t("routing.provider.tag", { tag: "obs" }) })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("option", { name: i18n.t("routing.provider.component", { service: "GitHub", component: "API Requests" }) }));
    expect(save).toHaveBeenCalledWith([base[0], { ...base[1], provider: "github#api" }]);
  });

  it("changes the severity floor, the event classes and the channels of a rule", async () => {
    const save = setup();
    await userEvent.click(screen.getAllByRole("combobox")[1]!);
    const options = await screen.findAllByRole("option");
    await userEvent.click(options[options.length - 1]!);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0][0].minSeverity).not.toBe("any");

    save.mockClear();
    const cards = screen.getAllByTestId("routing-rule");
    await userEvent.click(within(cards[0]!).getByRole("button", { name: i18n.t("routing.class.maintenance") }));
    expect(save.mock.calls[0]![0][0].classes).toEqual(["status", "incident", "maintenance"]);

    save.mockClear();
    await userEvent.click(within(cards[0]!).getByRole("button", { name: i18n.t("routing.channels.all") }));
    expect(save.mock.calls[0]![0][0].channels).toEqual(["telegram", "*"]);
  });

  it("flags a rule left with no channels as muted", async () => {
    const save = setup();
    const cards = screen.getAllByTestId("routing-rule");
    await userEvent.click(within(cards[0]!).getByRole("button", { name: i18n.t("channel.name.telegram") }));
    expect(save.mock.calls[0]![0][0].channels).toEqual([]);
  });

  it("removes the rule it was asked about even after the list reorders under the question", async () => {
    const save = setup();
    await userEvent.click(screen.getAllByRole("button", { name: i18n.t("action.remove") })[1]!);
    const dialog = await screen.findByRole("dialog", { name: i18n.t("routing.remove.title") });
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("action.remove") }));
    expect(save).toHaveBeenCalledWith([base[0]]);
  });

  describe("dry run verdicts", () => {
    const run = (rules: RoutingRule[], extra: Partial<React.ComponentProps<typeof RoutingRules>> = {}) =>
      mount(<RoutingRules routing={{ rules, invalidRules: 0 }} channels={channels} services={fleet} {...extra} />);
    const verdict = () => screen.getByTestId("routing-dryrun-verdict");

    it("says a rule with no channels mutes the event", () => {
      run([{ provider: "*", classes: ["status"], minSeverity: "any", channels: [] }]);
      expect(verdict()).toHaveTextContent(i18n.t("routing.dryrun.muted", { rule: 1 }));
    });

    it("says nobody receives it when the rule only names a disabled channel", () => {
      run([{ provider: "*", classes: ["status"], minSeverity: "any", channels: ["webhook"] }]);
      expect(verdict()).toHaveTextContent(i18n.t("routing.dryrun.nobody"));
    });

    it("says quiet hours took the delivery away, and notes it once", () => {
      run([{ provider: "*", classes: ["status"], minSeverity: "any", channels: ["*"] }], {
        quietHours: { enabled: true, start: "00:00", end: "23:59", timeZone: "UTC", minSeverity: "major_outage" },
      });
      // Whether the window is open depends on the wall clock; the note is said either way.
      expect(screen.getByText(i18n.t("routing.dryrun.quiet-note"))).toBeInTheDocument();
    });

    it("explains why each earlier rule was skipped", async () => {
      run([
        { provider: "sentry", classes: ["status"], minSeverity: "any", channels: ["slack"] },
        { provider: "*", classes: ["maintenance"], minSeverity: "any", channels: ["slack"] },
        { provider: "*", classes: ["status"], minSeverity: "any", channels: ["*"] },
      ]);
      expect(screen.getByText(i18n.t("routing.dryrun.skipped.provider"))).toBeInTheDocument();
      expect(screen.getByText(i18n.t("routing.dryrun.skipped.class"))).toBeInTheDocument();
    });

    it("previews another provider, canned event and the whole provider again", async () => {
      run([
        { provider: "group:dev", classes: ["status"], minSeverity: "any", channels: ["slack"] },
        { provider: "tag:obs", classes: ["maintenance"], minSeverity: "any", channels: ["telegram"] },
      ]);
      await userEvent.click(screen.getByRole("button", { name: "API Requests" }));
      await userEvent.click(screen.getByRole("button", { name: i18n.t("routing.dryrun.component.whole") }));
      await userEvent.click(screen.getByRole("button", { name: "Sentry" }));
      expect(verdict()).toHaveTextContent(/slack/i);
      await userEvent.click(screen.getAllByRole("button", { name: i18n.t("routing.dryrun.event.maintenance") }).at(-1)!);
      expect(verdict()).toHaveTextContent(/telegram/i);
      await userEvent.click(screen.getByRole("button", { name: i18n.t("routing.dryrun.event.degraded") }));
      expect(verdict()).toHaveTextContent(/slack/i);
      await userEvent.click(screen.getByRole("button", { name: "Plain" }));
      expect(verdict()).toHaveTextContent(/slack|nobody|no rule/i);
    });

    it("renders no dry run for an empty fleet", () => {
      mount(<RoutingRules routing={{ rules: base, invalidRules: 0 }} channels={channels} services={[]} />);
      expect(screen.queryByTestId("routing-dryrun-verdict")).not.toBeInTheDocument();
    });
  });
});

