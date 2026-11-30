import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { providerFixture, renderWithProviders } from "@/test/harness.tsx";
import { Settings } from "@/views/Settings.tsx";

/*
 * The adapter-specific fields of the service dialog: pick an adapter by hand,
 * fill what its options render, submit, and read the body the add sent.
 */

type RecordedCall = { path: string; method: string; body?: unknown };

function interceptWrites(): RecordedCall[] {
  const calls: RecordedCall[] = [];
  const base = globalThis.fetch as typeof fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body =
        init?.body === undefined ? undefined : JSON.parse(String(init.body));
      calls.push({ path, method, body });
      if (method === "POST" && path === "/config/services") {
        return { ok: true, status: 200, text: async () => "{}" };
      }
      if (method === "POST" && path.endsWith("/test")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({ ok: true, overallStatus: "operational" }),
        };
      }
      return base(input, init);
    }),
  );
  return calls;
}

const fixtures = {
  config: {
    polling: {
      intervalMinutes: 5,
      requestTimeoutSeconds: 10,
      maxRetries: 3,
      failureThreshold: 3,
    },
    retention: { days: 120 },
    locale: "en",
    services: [],
    channels: [],
    routing: { rules: [], invalidRules: 0 },
  },
  catalog: { providers: [] },
  status: {
    providers: [providerFixture()],
    pollIntervalMinutes: 5,
    lastPollAt: null,
    nextPollAt: null,
  },
};

afterEach(() => vi.unstubAllGlobals());

const label = (dialog: HTMLElement, key: string) =>
  within(dialog).getByLabelText(i18n.t(key));

/** Opens the add dialog, picks `adapter` by hand and steps on to the fields. */
async function start(adapter: string, baseUrl = "https://x.example.com") {
  renderWithProviders(<Settings />, fixtures, "/settings/services");
  await userEvent.click(
    await screen.findByRole("button", { name: i18n.t("action.add-service") }),
  );
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(
    within(dialog).getByRole("radio", { name: i18n.t("source.manual") }),
  );
  await userEvent.click(within(dialog).getByRole("radio", { name: adapter }));
  fireEvent.change(label(dialog, "field.base-url"), {
    target: { value: baseUrl },
  });
  await userEvent.click(
    within(dialog).getByRole("button", { name: i18n.t("action.continue") }),
  );
  fireEvent.change(label(dialog, "field.name"), {
    target: { value: "Probe X" },
  });
  await userEvent.click(
    within(dialog).getByRole("button", {
      name: new RegExp(i18n.t("add.advanced")),
    }),
  );
  return { dialog };
}

/** Fills each labelled field, then submits and returns the added service's body. */
async function fillAndSubmit(
  adapter: string,
  fill: (dialog: HTMLElement) => Promise<void> | void,
  baseUrl?: string,
): Promise<{ options: Record<string, string>; adapter: string }> {
  const { dialog } = await start(adapter, baseUrl);
  // After the render: it installs its own fetch stub, which would replace ours.
  const calls = interceptWrites();
  await fill(dialog);
  await userEvent.click(
    within(dialog).getByRole("button", { name: i18n.t("action.add") }),
  );
  await waitFor(() =>
    expect(
      calls.some((c) => c.method === "POST" && c.path === "/config/services"),
    ).toBe(true),
  );
  return calls.find(
    (c) => c.method === "POST" && c.path === "/config/services",
  )?.body as { options: Record<string, string>; adapter: string };
}

const typeAll = (dialog: HTMLElement, rows: [string, string][]) => {
  for (const [key, value] of rows)
    fireEvent.change(label(dialog, key), { target: { value } });
};

const pick = (dialog: HTMLElement, name: string) =>
  userEvent.click(within(dialog).getByRole("radio", { name }));

describe("the declared JSON mapping's fields", () => {
  // `json` is not offered when adding, but a service already using it is
  // edited through the same dialog.
  it("submits every path and the status table of an existing mapping, with credentials beside them", async () => {
    const jsonConfig = {
      ...fixtures.config,
      services: [
        {
          id: "mapped",
          name: "Mapped",
          adapter: "json",
          baseUrl: "https://api.example.com/status",
          enabled: true,
          components: [],
          scopeToComponents: false,
        },
      ],
    };
    renderWithProviders(
      <Settings />,
      { ...fixtures, config: jsonConfig },
      "/settings/services",
    );
    const row = (await screen.findByText("Mapped")).closest(
      ".service-row",
    ) as HTMLElement;
    await userEvent.click(within(row).getByText("Mapped"));
    await userEvent.click(
      await screen.findByRole("button", { name: i18n.t("action.edit") }),
    );
    const dialog = await screen.findByRole("dialog");
    const calls = interceptWrites();
    typeAll(dialog, [
      ["jsonmap.path", "$.data"],
      ["jsonmap.status-path", "status"],
      ["jsonmap.status-map", "ok=operational"],
      ["jsonmap.incidents-path", "incidents"],
      ["jsonmap.incident-name", "title"],
      ["jsonmap.incident-id", "id"],
      ["jsonmap.incident-status", "state"],
      ["jsonmap.incident-impact", "impact"],
      ["jsonmap.incident-updated", "updated"],
      ["auth.token-env", "MY_TOKEN"],
      ["auth.oauth-token-url", "https://auth.example.com/token"],
      ["auth.oauth-client-id", "client"],
      ["auth.oauth-secret-env", "CLIENT_SECRET"],
      ["auth.oauth-scope", "read"],
      ["probe.header-name", "X-Key"],
      ["probe.header-value", "abc"],
    ]);
    await userEvent.click(
      within(dialog).getByRole("button", { name: i18n.t("action.save") }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH")).toBe(true),
    );
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.path).toBe("/config/services/mapped");
    expect(
      (patch?.body as { options: Record<string, string> }).options,
    ).toMatchObject({
      path: "$.data",
      statusPath: "status",
      statusMap: "ok=operational",
      incidentsPath: "incidents",
      incidentName: "title",
      incidentId: "id",
      incidentStatus: "state",
      incidentImpact: "impact",
      incidentUpdatedAt: "updated",
      tokenEnv: "MY_TOKEN",
      oauthTokenUrl: "https://auth.example.com/token",
      oauthClientId: "client",
      oauthClientSecretEnv: "CLIENT_SECRET",
      oauthScope: "read",
      "header.X-Key": "abc",
    });
  });
});

describe("the page adapters' plain options", () => {
  it("submits the workflow, branch and API base of a GitHub Actions source", async () => {
    const body = await fillAndSubmit("githubactions", (dialog) => {
      typeAll(dialog, [
        ["option.workflow", "ci.yml"],
        ["option.branch", "main"],
        ["option.apiBase", "https://gh.example.com/api/v3"],
      ]);
    });
    expect(body.options).toMatchObject({
      workflow: "ci.yml",
      branch: "main",
      apiBase: "https://gh.example.com/api/v3",
    });
  });

  it("shows only the credentials for an adapter with no option of its own", async () => {
    await start("rss");
    expect(
      screen.getByLabelText(i18n.t("auth.token-env")),
    ).toBeInTheDocument();
  });

  it("offers a Statuspage-less adapter's single field and no probe fields", async () => {
    const { dialog } = await start("statusio");
    expect(label(dialog, "option.pageId")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(i18n.t("probe.path"))).toBeNull();
  });
});

describe("the http probe's less common fields", () => {
  it("submits a HEAD probe with the redirect switch off, the status and TLS window", async () => {
    const body = await fillAndSubmit("http", async (dialog) => {
      await pick(dialog, "HEAD");
      typeAll(dialog, [
        ["probe.expect-status", "200-204"],
        ["probe.tls-warn-days", "14"],
      ]);
      await userEvent.click(
        within(dialog).getByRole("switch", {
          name: i18n.t("probe.follow-redirects"),
        }),
      );
    });
    expect(body.options).toMatchObject({
      method: "HEAD",
      expectStatus: "200-204",
      tlsWarnDays: "14",
      followRedirects: "no",
    });
  });

  it("submits the absent-body match a GET offers, and turning redirects back on clears the flag", async () => {
    const body = await fillAndSubmit("http", async (dialog) => {
      typeAll(dialog, [["probe.absent-body", "maintenance"]]);
      const toggle = within(dialog).getByRole("switch", {
        name: i18n.t("probe.follow-redirects"),
      });
      await userEvent.click(toggle);
      await userEvent.click(toggle);
    });
    expect(body.options).toMatchObject({ absentBody: "maintenance" });
    expect(body.options["followRedirects"] ?? "").toBe("");
  });
});

describe("the tcp probe's fields", () => {
  it("explains a bare connect with its own warning, not the handshake one", async () => {
    const { dialog } = await start("tcp");
    expect(
      within(dialog).getByText(i18n.t("tcp.warning")),
    ).toBeInTheDocument();
  });

  it("submits the TLS check's expiry window and the verification switch", async () => {
    const body = await fillAndSubmit("tcp", async (dialog) => {
      await pick(dialog, i18n.t("tcp.check-tls"));
      expect(
        within(dialog).getByText(i18n.t("tcp.warning-check")),
      ).toBeInTheDocument();
      typeAll(dialog, [
        ["tcp.port", "443"],
        ["probe.slow-ms", "800"],
        ["tcp.tls-warn-days", "21"],
      ]);
      await pick(dialog, i18n.t("tcp.verify-no"));
    });
    expect(body.options).toMatchObject({
      check: "tls",
      port: "443",
      slowMs: "800",
      tlsWarnDays: "21",
      verify: "no",
    });
  });

  it("asks for a path only on the websocket check", async () => {
    const body = await fillAndSubmit("tcp", async (dialog) => {
      await pick(dialog, i18n.t("tcp.check-websocket"));
      typeAll(dialog, [["tcp.path", "/socket"]]);
    });
    expect(body.options).toMatchObject({ check: "websocket", path: "/socket" });
  });

  it("asks for the service name only on the gRPC check", async () => {
    const body = await fillAndSubmit("tcp", async (dialog) => {
      await pick(dialog, i18n.t("tcp.check-grpc"));
      expect(within(dialog).queryByLabelText(i18n.t("tcp.path"))).toBeNull();
      typeAll(dialog, [["tcp.service", "pkg.Health"]]);
    });
    expect(body.options).toMatchObject({ check: "grpc", service: "pkg.Health" });
  });
});

describe("the dns probe's fields", () => {
  it("submits the record type, the expected value, the resolver and the slow threshold", async () => {
    const body = await fillAndSubmit("dns", async (dialog) => {
      await pick(dialog, "MX");
      typeAll(dialog, [
        ["dns.expect-value", "mail.example.com"],
        ["dns.resolver", "1.1.1.1"],
        ["probe.slow-ms", "300"],
      ]);
    });
    expect(body.options).toMatchObject({
      recordType: "MX",
      expectValue: "mail.example.com",
      resolver: "1.1.1.1",
      slowMs: "300",
    });
  });
});

describe("the mailbox adapter's fields", () => {
  it("submits the login, the filter and the TLS switch turned off", async () => {
    const body = await fillAndSubmit("imap", async (dialog) => {
      typeAll(dialog, [
        ["imap.user", "me@example.com"],
        ["imap.password-env", "IMAP_PASSWORD"],
        ["tcp.port", "993"],
        ["imap.mailbox", "Status"],
        ["imap.from", "status@vendor.com"],
        ["imap.subject", "incident"],
        ["imap.window-hours", "12"],
      ]);
      await userEvent.click(
        within(dialog).getByRole("switch", { name: i18n.t("imap.tls") }),
      );
    });
    expect(body.options).toMatchObject({
      user: "me@example.com",
      passwordEnv: "IMAP_PASSWORD",
      port: "993",
      mailbox: "Status",
      from: "status@vendor.com",
      subject: "incident",
      windowHours: "12",
      tls: "no",
    });
  });
});

describe("the registry probe's fields", () => {
  it("submits the registry picked, the package and the pinned version", async () => {
    const body = await fillAndSubmit("registry", async (dialog) => {
      await pick(dialog, "pypi");
      typeAll(dialog, [
        ["registry.package", "requests"],
        ["registry.pinned", "2.31.0"],
      ]);
    });
    expect(body.options).toMatchObject({
      registry: "pypi",
      package: "requests",
      pinned: "2.31.0",
    });
  });
});

describe("the transactional probe's fields", () => {
  const field = (dialog: HTMLElement, key: string, step: number) =>
    within(dialog).getAllByLabelText(i18n.t(key))[step - 1] as HTMLElement;

  it("submits two steps: a POST with a body and headers, and the verdict", async () => {
    const body = await fillAndSubmit("sequence", async (dialog) => {
      fireEvent.change(field(dialog, "sequence.path", 1), {
        target: { value: "/login" },
      });
      fireEvent.change(field(dialog, "sequence.expect-status", 1), {
        target: { value: "200" },
      });
      await userEvent.click(
        within(dialog).getAllByRole("radio", { name: "POST" })[0]!,
      );
      fireEvent.change(field(dialog, "sequence.body", 1), {
        target: { value: "user=me" },
      });
      fireEvent.change(field(dialog, "sequence.headers", 1), {
        target: { value: "Authorization: Bearer abc\nno colon here" },
      });
      fireEvent.change(field(dialog, "sequence.extract", 1), {
        target: { value: "token=json:data.token" },
      });
      fireEvent.change(field(dialog, "sequence.path", 2), {
        target: { value: "/me" },
      });
      typeAll(dialog, [
        ["probe.expect-body", "ok"],
        ["probe.slow-ms", "900"],
      ]);
    });
    expect(body.options).toMatchObject({
      "step1.method": "POST",
      "step1.path": "/login",
      "step1.expectStatus": "200",
      "step1.body": "user=me",
      "step1.header.Authorization": "Bearer abc",
      "step1.extract": "token=json:data.token",
      "step2.path": "/me",
      expectBody: "ok",
      slowMs: "900",
    });
  });

  it("adds a third step, and dropping it again clears what was typed in it", async () => {
    const body = await fillAndSubmit("sequence", async (dialog) => {
      await userEvent.click(
        within(dialog).getByRole("button", { name: i18n.t("sequence.add-step") }),
      );
      expect(
        within(dialog).getAllByLabelText(i18n.t("sequence.path")),
      ).toHaveLength(3);
      fireEvent.change(field(dialog, "sequence.path", 3), {
        target: { value: "/third" },
      });
      fireEvent.change(field(dialog, "sequence.headers", 3), {
        target: { value: "X-A: 1" },
      });
      await userEvent.click(
        within(dialog).getByRole("button", {
          name: i18n.t("sequence.remove-step"),
        }),
      );
      expect(
        within(dialog).getAllByLabelText(i18n.t("sequence.path")),
      ).toHaveLength(2);
      fireEvent.change(field(dialog, "sequence.path", 1), {
        target: { value: "/first" },
      });
      // A header line edited away is cleared, not left behind.
      fireEvent.change(field(dialog, "sequence.headers", 1), {
        target: { value: "X-B: 2" },
      });
      fireEvent.change(field(dialog, "sequence.headers", 1), {
        target: { value: "" },
      });
    });
    expect(body.options["step3.path"] ?? "").toBe("");
    expect(body.options["step1.header.X-B"] ?? "").toBe("");
    expect(body.options["step1.path"]).toBe("/first");
  });
});
