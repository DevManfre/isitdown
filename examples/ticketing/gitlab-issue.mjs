// Turns IsItDown's webhook into GitLab issues, from a pipeline it triggers.
// Setup: docs/recipes/ticketing.md
//
// One issue per provider incident: opened creates it, updated adds a comment,
// resolved comments and closes it. No dependencies.
import { readFile } from "node:fs/promises";

const { TRIGGER_PAYLOAD, CI_API_V4_URL, CI_PROJECT_ID, ISITDOWN_GITLAB_TOKEN } = process.env;
if (!ISITDOWN_GITLAB_TOKEN) throw new Error("ISITDOWN_GITLAB_TOKEN is not set (or the branch is not protected and the variable is)");

const issues = `${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/issues`;

async function api(method, url, body) {
  const response = await fetch(url, {
    method,
    headers: { "content-type": "application/json", "private-token": ISITDOWN_GITLAB_TOKEN },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} issues: HTTP ${response.status}`);
  return response.json();
}

// GitLab hands the webhook's body over as a file, and the variable is its path.
const { schemaVersion, change, service, message } = JSON.parse(await readFile(TRIGGER_PAYLOAD, "utf8"));
if (schemaVersion !== 1) throw new Error(`unknown schemaVersion ${schemaVersion}`);

if (change.drill || !change.incident) {
  // Drills are pretend, and every other kind is not about one incident.
  console.log(`ignored: ${change.kind}`);
} else {
  const key = `isitdown/${change.providerId}/incident/${change.incident.id}`;
  const query = new URLSearchParams({ state: "opened", labels: "isitdown", in: "description", search: key });
  // Search is loose, so the key is checked again.
  const open = (await api("GET", `${issues}?${query}`)).find((issue) => issue.description?.includes(`\`${key}\``));
  const comment = () => api("POST", `${issues}/${open.iid}/notes`, { body: message });

  if (change.kind === "incident_resolved") {
    if (open) {
      await comment();
      await api("PUT", `${issues}/${open.iid}`, { state_event: "close" });
    }
    console.log(open ? `closed #${open.iid}` : "nothing open");
  } else if (open) {
    await comment();
    console.log(`commented on #${open.iid}`);
  } else {
    const created = await api("POST", issues, {
      title: `${service.name}: ${change.incident.name || "incident"}`,
      description: `${message}\n\n\`${key}\``,
      labels: "isitdown",
    });
    console.log(`opened #${created.iid}`);
  }
}
