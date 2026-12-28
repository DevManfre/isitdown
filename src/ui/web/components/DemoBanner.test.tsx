import { render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { createQueryClient } from "@/lib/queryClient.ts";
import { stubApi } from "@/test/harness.tsx";
import { DemoBanner } from "./DemoBanner.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
});

function mount(demo?: boolean) {
  stubApi({
    status: { providers: [], pollIntervalMinutes: 3, lastPollAt: null, nextPollAt: null, ...(demo === undefined ? {} : { demo }) },
  });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient({ retry: false })}>
        <DemoBanner />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe("DemoBanner", () => {
  it("says the demo is read-only and its data made up", async () => {
    mount(true);
    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("demo.banner"));
  });

  it.each([false, undefined])("says nothing on an operator's own instance (demo: %s)", async (demo) => {
    mount(demo);
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
