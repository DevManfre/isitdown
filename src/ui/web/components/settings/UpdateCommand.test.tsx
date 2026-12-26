import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { renderWithProviders } from "@/test/harness.tsx";
import { UpdateCommand } from "@/components/settings/UpdateCommand.tsx";
import type { InstallMethod } from "@/lib/types.ts";

const t = (key: string) => i18n.t(key);
const mount = (installMethod?: InstallMethod) =>
  renderWithProviders(<UpdateCommand version="2.74.0" installMethod={installMethod} />);
const command = () => document.querySelector("code")?.textContent;
const picker = () => screen.getByRole("combobox", { name: t("update-command.method") });

/** After `userEvent.setup()`, which installs a clipboard of its own. */
const clipboard = (writeText: (text: string) => Promise<void>) =>
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

afterEach(() => void Reflect.deleteProperty(navigator, "clipboard"));

describe("UpdateCommand — roadmap 10.14", () => {
  it.each([
    ["container", "compose", "docker compose --profile ui pull\ndocker compose --profile ui up -d"],
    ["kubernetes", "helm", "helm upgrade isitdown deploy/helm/isitdown --reuse-values --set image.tag=ui-v2.74.0"],
    ["source", "source", "git pull\nnpm ci\nnpm run build:ui"],
    // A server from before the field existed.
    [undefined, "compose", "docker compose --profile ui pull\ndocker compose --profile ui up -d"],
  ] as const)("starts from what the instance detected: %s", (installed, method, expected) => {
    mount(installed);
    expect(picker()).toHaveTextContent(t(`update-command.method.${method}`));
    expect(command()).toBe(expected);
    expect(screen.getByText(t(`update-command.hint.${method}`))).toBeInTheDocument();
  });

  it.each([
    ["run", "docker pull ghcr.io/devmanfre/isitdown:ui-latest\ndocker stop isitdown-ui\ndocker rm isitdown-ui"],
    ["kubectl", "kubectl set image deployment/isitdown-ui isitdown=ghcr.io/devmanfre/isitdown:ui-v2.74.0"],
  ])("lets the operator pick what cannot be detected: %s", async (method, expected) => {
    const user = userEvent.setup();
    mount("container");
    await user.click(picker());
    await user.click(await screen.findByRole("option", { name: t(`update-command.method.${method}`) }));
    expect(command()).toBe(expected);
    expect(screen.getByText(t(`update-command.hint.${method}`))).toBeInTheDocument();
  });

  it("copies the command shown and says so", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    clipboard(writeText);
    mount("source");
    await user.click(screen.getByRole("button", { name: t("push.copy") }));
    expect(writeText).toHaveBeenCalledWith("git pull\nnpm ci\nnpm run build:ui");
    expect(await screen.findByRole("button", { name: t("push.copied") })).toBeInTheDocument();
  });

  it("says when the browser refuses to copy", async () => {
    const user = userEvent.setup();
    clipboard(async () => {
      throw new Error("denied");
    });
    mount("container");
    await user.click(screen.getByRole("button", { name: t("push.copy") }));
    expect(await screen.findByText(t("paste.no-clipboard"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("push.copy") })).toBeInTheDocument();
  });
});
