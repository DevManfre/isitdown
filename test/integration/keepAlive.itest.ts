import { test } from "node:test";
import assert from "node:assert/strict";
import { createLogger } from "../../src/core/logger.ts";
import { useHttpDispatcher } from "../../src/core/proxy.ts";
import { withServer } from "../helpers/localServer.ts";

/**
 * Roadmap 8.6, against the real clock — which is why it lives here and not in
 * test/core: the four seconds being outlived are undici's own timer, and no
 * injected clock reaches it. Node's dispatcher drops an idle connection after
 * them, so the second read — like every cycle's read three minutes after the
 * last — opened a new one. Counted at the server, the only side that cannot be
 * fooled about how many connections it accepted.
 */
async function connectionsForTwoReads(gapMs: number): Promise<number> {
  let connections = 0;
  let count = 0;
  await withServer(
    (_req, res) => res.end("ok"),
    async (baseUrl, server) => {
      // No idle timeout, hence no `Keep-Alive: timeout=` hint either: none of
      // the measured status pages sent one, and undici would obey it over its
      // own setting, hiding the very difference under test.
      server.keepAliveTimeout = 0;
      server.on("connection", () => (connections += 1));
      const once = async (): Promise<void> => {
        const response = await fetch(`${baseUrl}/summary.json`);
        await response.text();
      };
      await once();
      await new Promise((resolve) => setTimeout(resolve, gapMs));
      await once();
      count = connections;
    },
  );
  return count;
}

test("an idle connection outlives Node's four-second default and the next read reuses it", async () => {
  const restore = useHttpDispatcher({}, createLogger("error", () => {}));
  try {
    assert.equal(await connectionsForTwoReads(4_500), 1);
  } finally {
    restore();
  }
});
