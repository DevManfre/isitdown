import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import * as api from "@/lib/api.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import type { ApiToken, ApiTokenList } from "@/lib/types.ts";
import { TokensSection } from "./TokensSection.tsx";
import { SettingsToastsProvider } from "./SettingsToasts.tsx";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const token = (over: Partial<ApiToken> = {}): ApiToken => ({
  id: 1,
  name: "GitHub Actions — deploys",
  scopes: ["read", "annotations:write"],
  createdAt: "2026-11-12T09:00:00.000Z",
  lastUsedAt: null,
  revokedAt: null,
  ...over,
});

/**
 * The empty state's button, asked for once the section has settled: the router
 * the harness mounts renders the view a second time on start, and a node found
 * during the first render is gone by the time it is clicked.
 */
async function openCreate(): Promise<void> {
  await screen.findByText(i18n.t("tokens.empty.title"));
  await waitFor(() => expect(screen.getByRole("button", { name: i18n.t("tokens.create") })).toBeInTheDocument());
  await new Promise((resolve) => setTimeout(resolve, 0));
  await userEvent.click(screen.getByRole("button", { name: i18n.t("tokens.create") }));
}

const list = (over: Partial<ApiTokenList> = {}): ApiTokenList => ({ tokens: [], envToken: false, ...over });

describe("Settings → API tokens (roadmap 9.11)", () => {
  it("shows a skeleton while loading, never the empty state", () => {
    vi.spyOn(api, "getApiTokens").mockReturnValue(new Promise(() => {}));
    renderWithProviders(<TokensSection />);
    expect(screen.queryByText(i18n.t("tokens.empty.title"))).toBeNull();
  });

  it("with no tokens, says so and offers to create one", async () => {
    renderWithProviders(<TokensSection />, { apiTokens: list() });
    expect(await screen.findByText(i18n.t("tokens.empty.title"))).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: i18n.t("tokens.create") })).toHaveLength(1);
  });

  it("a failed load says why and can be retried", async () => {
    renderWithProviders(<TokensSection />, { errors: { apiTokens: 500 } });
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("button", { name: i18n.t("action.retry") })).toBeInTheDocument();
  });

  it("lists tokens with their access as words, and API_TOKEN as a row it cannot revoke", async () => {
    renderWithProviders(<TokensSection />, { apiTokens: list({ tokens: [token()], envToken: true }) });
    const row = (await screen.findByText("GitHub Actions — deploys")).closest("tr") as HTMLElement;
    expect(within(row).getByText(i18n.t("tokens.scope.read"))).toBeInTheDocument();
    expect(within(row).getByText(i18n.t("tokens.scope.annotations"))).toBeInTheDocument();
    expect(within(row).getByText(i18n.t("tokens.never"))).toBeInTheDocument();

    const envRow = screen.getByText("API_TOKEN").closest("tr") as HTMLElement;
    expect(within(envRow).queryByRole("button")).toBeNull();
    expect(within(envRow).getByText(i18n.t("tokens.env.hint"))).toBeInTheDocument();
  });

  it("revoking asks first, naming the token, and only then calls the server", async () => {
    const revoke = vi.spyOn(api, "revokeApiToken").mockResolvedValue(undefined);
    renderWithProviders(<TokensSection />, { apiTokens: list({ tokens: [token({ id: 7 })] }) });
    await userEvent.click(
      await screen.findByRole("button", { name: i18n.t("tokens.revoke.label", { name: "GitHub Actions — deploys" }) }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(i18n.t("tokens.revoke.title", { name: "GitHub Actions — deploys" }))).toBeInTheDocument();
    expect(revoke).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("tokens.revoke.confirm") }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith(7, expect.anything()));
  });

  it("creates a token and shows it once; closing the view forgets it", async () => {
    const create = vi.spyOn(api, "createApiToken").mockResolvedValue({
      ...token({ id: 2, name: "Mute script", scopes: ["mute"] }),
      token: "iid_secret-value",
    });
    renderWithProviders(<TokensSection />, { apiTokens: list({ tokens: [token()] }) });
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("tokens.create") }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(i18n.t("tokens.dialog.name")), "Mute script");
    await userEvent.click(within(dialog).getByRole("checkbox", { name: new RegExp(i18n.t("tokens.scope.read")) }));
    await userEvent.click(within(dialog).getByRole("checkbox", { name: new RegExp(i18n.t("tokens.scope.mute")) }));
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("tokens.dialog.submit") }));

    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: "Mute script", scopes: ["mute"] }, expect.anything()));
    expect(await screen.findByLabelText(i18n.t("tokens.shown.label"))).toHaveTextContent("iid_secret-value");

    await userEvent.click(screen.getByRole("button", { name: i18n.t("tokens.shown.done") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("iid_secret-value")).toBeNull();
  });

  it("Admin implies every other scope and is the only one sent", async () => {
    const create = vi.spyOn(api, "createApiToken").mockResolvedValue({ ...token({ scopes: ["admin"] }), token: "iid_x" });
    renderWithProviders(<TokensSection />, { apiTokens: list() });
    await openCreate();
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(i18n.t("tokens.dialog.name")), "ops");
    await userEvent.click(within(dialog).getByRole("checkbox", { name: new RegExp(i18n.t("tokens.scope.admin")) }));

    const mute = within(dialog).getByRole("checkbox", { name: new RegExp(i18n.t("tokens.scope.mute")) });
    expect(mute).toBeChecked();
    expect(mute).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("tokens.dialog.submit") }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ name: "ops", scopes: ["admin"] }, expect.anything()));
  });

  it("a nameless token is refused in place, and Escape on a half-filled form asks first", async () => {
    const create = vi.spyOn(api, "createApiToken");
    renderWithProviders(<TokensSection />, { apiTokens: list() });
    await openCreate();
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("tokens.dialog.submit") }));
    expect(within(dialog).getByText(i18n.t("tokens.dialog.name-required"))).toBeInTheDocument();
    expect(within(dialog).getByLabelText(i18n.t("tokens.dialog.name"))).toHaveAttribute("aria-invalid", "true");
    expect(create).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByLabelText(i18n.t("tokens.dialog.name")), "half");
    await userEvent.keyboard("{Escape}");
    expect(await screen.findByText(i18n.t("dialog.discard.title"))).toBeInTheDocument();
  });
});

const mount = (fixtures: Parameters<typeof renderWithProviders>[1]) =>
  renderWithProviders(
    <SettingsToastsProvider>
      <TokensSection />
    </SettingsToastsProvider>,
    fixtures,
  );

const openForm = async (): Promise<HTMLElement> => {
  await userEvent.click(await screen.findByRole("button", { name: i18n.t("tokens.create") }));
  return screen.findByRole("dialog");
};

describe("Settings → API tokens: rows and the create dialog, edge by edge", () => {
  it("shows a revoked token without a revoke button, saying when it was revoked", async () => {
    const revokedAt = new Date(Date.now() - 3_600_000).toISOString();
    mount({ apiTokens: list({ tokens: [token({ revokedAt, lastUsedAt: revokedAt })] }) });
    const row = (await screen.findByText("GitHub Actions — deploys")).closest("tr") as HTMLElement;
    expect(within(row).queryByRole("button")).toBeNull();
    expect(row.textContent).toMatch(/ago|hour|1h|revoked/i);
    expect(within(row).queryByText(i18n.t("tokens.never"))).toBeNull();
  });

  it("lists every ability in the revoke prompt for an admin token", async () => {
    mount({ apiTokens: list({ tokens: [token({ name: "root", scopes: ["admin"] })] }) });
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("tokens.revoke.label", { name: "root" }) }));
    const dialog = await screen.findByRole("dialog");
    for (const key of ["tokens.can.read", "tokens.can.annotations", "tokens.can.push", "tokens.can.mute", "tokens.can.admin"]) {
      expect(dialog.textContent).toContain(i18n.t(key));
    }
  });

  it("cancelling the revoke prompt calls nothing", async () => {
    const revoke = vi.spyOn(api, "revokeApiToken").mockResolvedValue(undefined);
    mount({ apiTokens: list({ tokens: [token()] }) });
    await userEvent.click(await screen.findByRole("button", { name: i18n.t("tokens.revoke.label", { name: "GitHub Actions — deploys" }) }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(revoke).not.toHaveBeenCalled();
  });

  it("confirms a revoke with a receipt, and reports one the server refused", async () => {
    vi.spyOn(api, "revokeApiToken").mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("in use"));
    mount({ apiTokens: list({ tokens: [token()] }) });
    const revoke = async () => {
      await userEvent.click(await screen.findByRole("button", { name: i18n.t("tokens.revoke.label", { name: "GitHub Actions — deploys" }) }));
      await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: i18n.t("tokens.revoke.confirm") }));
    };
    await revoke();
    expect(await screen.findByText(i18n.t("tokens.revoke.done", { name: "GitHub Actions — deploys" }))).toBeInTheDocument();
    await revoke();
    expect(await screen.findByText(i18n.t("toast.failed", { error: "in use" }))).toBeInTheDocument();
  });

  it("refuses a token with no access chosen, naming the field, and sends nothing", async () => {
    const create = vi.spyOn(api, "createApiToken");
    mount({ apiTokens: list({ tokens: [token()] }) });
    const dialog = await openForm();
    await userEvent.type(within(dialog).getByLabelText(i18n.t("tokens.dialog.name")), "none");
    await userEvent.click(within(dialog).getByRole("checkbox", { name: new RegExp(i18n.t("tokens.scope.read")) }));
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("tokens.dialog.submit") }));
    expect(within(dialog).getByText(i18n.t("tokens.dialog.scope-required"))).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });

  it("shows why creation failed and stays on the form", async () => {
    vi.spyOn(api, "createApiToken").mockRejectedValue(new Error("name taken"));
    mount({ apiTokens: list({ tokens: [token()] }) });
    const dialog = await openForm();
    await userEvent.type(within(dialog).getByLabelText(i18n.t("tokens.dialog.name")), "dup");
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("tokens.dialog.submit") }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("name taken");
    expect(within(dialog).getByLabelText(i18n.t("tokens.dialog.name"))).toBeInTheDocument();
  });

  it("copies the shown token and says Copied until the label resets", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "createApiToken").mockResolvedValue({ ...token({ id: 3, name: "ci" }), token: "iid_copy-me" });
    mount({ apiTokens: list({ tokens: [token()] }) });
    const dialog = await openForm();
    await user.type(within(dialog).getByLabelText(i18n.t("tokens.dialog.name")), "ci");
    await user.click(within(dialog).getByRole("button", { name: i18n.t("tokens.dialog.submit") }));
    await user.click(await screen.findByRole("button", { name: i18n.t("tokens.shown.copy") }));
    expect(await navigator.clipboard.readText()).toBe("iid_copy-me");
    expect(await screen.findByRole("button", { name: i18n.t("tokens.shown.copied") })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: i18n.t("tokens.shown.copy") }, { timeout: 3500 })).toBeInTheDocument();
  });

  it("Cancel on a clean form closes it; on a dirty one it asks, and 'keep editing' keeps the input", async () => {
    mount({ apiTokens: list({ tokens: [token()] }) });
    let dialog = await openForm();
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("action.cancel") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    dialog = await openForm();
    await userEvent.type(within(dialog).getByLabelText(i18n.t("tokens.dialog.name")), "draft");
    await userEvent.click(within(dialog).getByRole("button", { name: i18n.t("action.cancel") }));
    const confirm = await screen.findByRole("dialog", { name: i18n.t("dialog.discard.title") });
    await userEvent.click(within(confirm).getByRole("button", { name: i18n.t("action.keep-editing") }));
    expect(screen.getByLabelText(i18n.t("tokens.dialog.name"))).toHaveValue("draft");

    await userEvent.click(screen.getByRole("button", { name: i18n.t("action.cancel") }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: i18n.t("dialog.discard.title") })).getByRole("button", { name: i18n.t("action.discard") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Reopened, the form is empty again.
    dialog = await openForm();
    expect(within(dialog).getByLabelText(i18n.t("tokens.dialog.name"))).toHaveValue("");
  });
});
