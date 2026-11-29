import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useViewReady } from "./useViewReady.ts";

function Gate({ held = false, enabled = true, fetcher }: { held?: boolean; enabled?: boolean; fetcher: () => Promise<string> }) {
  useQuery({ queryKey: ["probe"], queryFn: fetcher, enabled });
  return <p>{useViewReady(held) ? "ready" : "held"}</p>;
}

const mount = (props: Parameters<typeof Gate>[0], client = new QueryClient()) =>
  render(
    <QueryClientProvider client={client}>
      <Gate {...props} />
    </QueryClientProvider>,
  );

afterEach(() => vi.useRealTimers());

describe("useViewReady", () => {
  it("holds the view while its first load is on the wire, and releases it when it lands", async () => {
    let land: (value: string) => void = () => undefined;
    mount({ fetcher: () => new Promise<string>((resolve) => (land = resolve)) });
    expect(screen.getByText("held")).toBeInTheDocument();
    await act(async () => land("data"));
    expect(await screen.findByText("ready")).toBeInTheDocument();
  });

  it("shows a view straight away when its data is already cached", async () => {
    const client = new QueryClient();
    client.setQueryData(["probe"], "cached");
    mount({ fetcher: async () => "fresh" }, client);
    expect(await screen.findByText("ready")).toBeInTheDocument();
  });

  it("does not wait for a query that was never asked", async () => {
    mount({ enabled: false, fetcher: async () => "never" });
    expect(await screen.findByText("ready")).toBeInTheDocument();
  });

  it("keeps the view held for whatever else the caller is waiting on", async () => {
    mount({ held: true, enabled: false, fetcher: async () => "never" });
    await act(async () => void (await Promise.resolve()));
    expect(screen.getByText("held")).toBeInTheDocument();
  });

  it("shows the view anyway after the hold cap when a request never settles", async () => {
    vi.useFakeTimers();
    mount({ held: true, fetcher: () => new Promise<string>(() => undefined) });
    expect(screen.getByText("held")).toBeInTheDocument();
    await act(async () => void (await vi.advanceTimersByTimeAsync(1600)));
    expect(screen.getByText("ready")).toBeInTheDocument();
  });
});
