import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { createQueryClient } from "@/lib/queryClient.ts";
import { announceLocked } from "@/lib/session.ts";
import { PassphraseGate, usePassphraseOn } from "./PassphraseGate.tsx";

afterEach(() => vi.unstubAllGlobals());

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Answers `/auth/session` with `session`, and `/auth/login` with each of `logins` in turn. */
function stubServer(session: { required: boolean; authenticated: boolean }, logins: Response[] = []) {
  const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/auth/session")) return json(200, session);
    if (url.endsWith("/auth/login")) return logins.shift() ?? json(204);
    if (url.endsWith("/auth/logout")) return json(204);
    return json(200, {});
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function Dashboard() {
  // i18n-ignore — test content
  return <p>{usePassphraseOn() ? "dashboard, locked behind a passphrase" : "dashboard, open"}</p>;
}

const mount = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient({ retry: false })}>
        <PassphraseGate>
          <Dashboard />
        </PassphraseGate>
      </QueryClientProvider>
    </I18nextProvider>,
  );

const field = () => screen.getByLabelText(i18n.t("passphrase.label"));
const unlock = () => screen.getByRole("button", { name: i18n.t("passphrase.unlock") });

describe("PassphraseGate", () => {
  it("renders the dashboard as before when no passphrase is set", async () => {
    stubServer({ required: false, authenticated: false });
    mount();
    expect(await screen.findByText("dashboard, open")).toBeInTheDocument();
    expect(screen.queryByLabelText(i18n.t("passphrase.label"))).not.toBeInTheDocument();
  });

  it("renders the dashboard when this browser already has a session", async () => {
    stubServer({ required: true, authenticated: true });
    mount();
    expect(await screen.findByText("dashboard, locked behind a passphrase")).toBeInTheDocument();
  });

  it("asks for the passphrase instead of the dashboard, and opens it on the right one", async () => {
    const fetch = stubServer({ required: true, authenticated: false });
    mount();
    expect(await screen.findByRole("heading", { name: i18n.t("passphrase.title") })).toBeInTheDocument();
    expect(screen.queryByText(/dashboard,/)).not.toBeInTheDocument();
    expect(unlock()).toBeDisabled();

    await userEvent.type(field(), "correct horse");
    await userEvent.click(unlock());

    expect(await screen.findByText("dashboard, locked behind a passphrase")).toBeInTheDocument();
    const login = fetch.mock.calls.find(([url]) => String(url).endsWith("/auth/login"));
    expect(JSON.parse(String(login?.[1]?.body))).toEqual({ passphrase: "correct horse" });
  });

  it("says a wrong passphrase is wrong, marks the field, and keeps the screen", async () => {
    stubServer({ required: true, authenticated: false }, [
      json(401, { error: { message: "no", code: "passphrase_wrong" } }),
    ]);
    mount();
    await userEvent.type(await screen.findByLabelText(i18n.t("passphrase.label")), "guess");
    await userEvent.click(unlock());

    expect(await screen.findByText(i18n.t("passphrase.wrong"))).toBeInTheDocument();
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(field()).toHaveAccessibleDescription(i18n.t("passphrase.wrong"));
    expect(screen.queryByText(/dashboard,/)).not.toBeInTheDocument();
  });

  it("holds the button off after too many attempts", async () => {
    stubServer({ required: true, authenticated: false }, [json(429, { error: { message: "slow down" } })]);
    mount();
    await userEvent.type(await screen.findByLabelText(i18n.t("passphrase.label")), "guess");
    await userEvent.click(unlock());

    expect(await screen.findByText(i18n.t("passphrase.limited"))).toBeInTheDocument();
    expect(unlock()).toBeDisabled();
  });

  it("shows and hides what was typed", async () => {
    stubServer({ required: true, authenticated: false });
    mount();
    await screen.findByLabelText(i18n.t("passphrase.label"));
    expect(field()).toHaveAttribute("type", "password");
    await userEvent.click(screen.getByRole("button", { name: i18n.t("passphrase.show") }));
    expect(field()).toHaveAttribute("type", "text");
  });

  it("comes back when a session ends while the dashboard is open", async () => {
    stubServer({ required: true, authenticated: true });
    mount();
    await screen.findByText("dashboard, locked behind a passphrase");
    act(() => announceLocked());
    await waitFor(() => expect(screen.queryByText(/dashboard,/)).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { name: i18n.t("passphrase.title") })).toBeInTheDocument();
  });
});
