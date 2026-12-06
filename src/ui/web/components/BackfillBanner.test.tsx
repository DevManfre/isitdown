import { render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n.ts";
import { createQueryClient } from "@/lib/queryClient.ts";
import { stubApi } from "@/test/harness.tsx";
import { BackfillBanner } from "./BackfillBanner.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
});

const status = (backfilling?: boolean) => ({
  providers: [],
  pollIntervalMinutes: 3,
  lastPollAt: null,
  nextPollAt: null,
  ...(backfilling === undefined ? {} : { backfilling }),
});

function mount(backfilling?: boolean) {
  stubApi({ status: status(backfilling) });
  const client = createQueryClient({ retry: false });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <BackfillBanner />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return client;
}

describe("BackfillBanner", () => {
  it("says the history is being rebuilt while the server says so", async () => {
    mount(true);
    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("backfill.running"));
  });

  it("says nothing once it is done, or when an older server never says", async () => {
    mount(false);
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("re-reads the charts when the rebuild finishes, so the bars fill in without a reload", async () => {
    const client = mount(true);
    await screen.findByRole("status");
    const invalidate = vi.spyOn(client, "invalidateQueries");
    stubApi({ status: status(false) });
    await client.refetchQueries({ queryKey: ["status"] });
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
    expect(invalidate).toHaveBeenCalled();
  });
});
