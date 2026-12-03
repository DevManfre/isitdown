import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router";
import { I18nextProvider } from "react-i18next";
import i18n, { i18nReady } from "@/lib/i18n.ts";
import { createQueryClient } from "@/lib/queryClient.ts";
import { BusyProvider } from "@/hooks/useBusy.tsx";
import { LiveProvider } from "@/hooks/useLive.tsx";
import { ThemeProvider } from "@/hooks/useTheme.tsx";
import { PassphraseGate } from "@/components/PassphraseGate.tsx";
import { stampStyleNonces } from "@/lib/cspNonce.ts";
import { registerServiceWorker } from "@/lib/pwa.ts";
import { router } from "@/routes.tsx";
import "./css/base.css";

// Roadmap 9.10: before anything renders, so the first <style> a library writes
// already carries the nonce the page's Content-Security-Policy asks for.
stampStyleNonces();

const client = createQueryClient();

// Roadmap 5.21. Before the first render, so the shell is cached on this visit
// rather than on the next one. Does nothing where the browser has no worker.
registerServiceWorker();

const root = document.getElementById("root");
if (root === null) throw new Error("#root is missing from index.html");

// Roadmap 8.4: a language other than English is a chunk of its own now, and
// the first frame should already be in it. A catalog that fails to load leaves
// i18next on the English fallback, which still renders every string.
await i18nReady.catch(() => undefined);

createRoot(root).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <ThemeProvider>
          {/* Roadmap 9.2: nothing below mounts until the passphrase, when one
              is set, has been given — the live stream included. */}
          <PassphraseGate>
            {/* Inside the query provider (it invalidates through the client) and
                outside the router, so one stream serves every view. */}
            <LiveProvider>
              <BusyProvider>
                <RouterProvider router={router} />
              </BusyProvider>
            </LiveProvider>
          </PassphraseGate>
        </ThemeProvider>
      </QueryClientProvider>
    </I18nextProvider>
  </StrictMode>,
);
