import { test } from "node:test";
import assert from "node:assert/strict";
import { openDatabase, savepoint } from "../../src/ui/db/open.ts";
import { migrate } from "../../src/ui/db/migrate.ts";
import { seedDefaults } from "../../src/ui/db/seed.ts";
import { replaceRecipients, replaceRoutingRules } from "../../src/ui/dbRouting.ts";

/** SEED_CONFIG and CONFIG_SOURCE both write a whole file inside one savepoint. */
test("rules and recipients can be replaced inside a savepoint already open", () => {
  const db = openDatabase(":memory:");
  migrate(db, {});
  seedDefaults(db, { providers: false });
  savepoint(db, "outer", () => {
    replaceRoutingRules(db, [{ provider: "*", classes: ["status"], minSeverity: "any", channels: ["*"] }]);
    replaceRecipients(db, [{ id: "ann", name: "Ann", channels: ["telegram", "webhook"] }]);
  });
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM routing_rules").get() as { n: number }).n, 1);
});
