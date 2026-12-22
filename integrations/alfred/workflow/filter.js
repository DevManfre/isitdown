// IsItDown Alfred workflow: turns one `GET /status` answer into Script Filter items.
//
// ONE file, two hosts: Alfred runs it through `osascript -l JavaScript` (JXA,
// the only JSON-capable scripting language macOS ships), the tests run it under
// Node. So the logic is plain ES5-style JS with no imports, and the JXA glue
// (`run`) stays at the bottom. It shares no code with the server: it reads the
// documented JSON only, and ignores every field it does not know.

var STATUSES = ["major_outage", "partial_outage", "degraded", "unknown", "operational"]; // worst first
var LABEL = {
  operational: "Operational",
  degraded: "Degraded",
  partial_outage: "Partial outage",
  major_outage: "Major outage",
  unknown: "No data yet",
};

function errorItem(title, subtitle) {
  return { items: [{ title: title, subtitle: subtitle, valid: false, icon: { path: "icons/major_outage.png" } }] };
}

function trimBase(url) {
  return String(url || "").replace(/\/+$/, "");
}

function ago(fetchedAt, now) {
  if (!fetchedAt) return "never checked";
  var secs = Math.max(0, Math.round((now - Date.parse(fetchedAt)) / 1000));
  if (isNaN(secs)) return "never checked";
  if (secs < 90) return "checked just now";
  if (secs < 5400) return "checked " + Math.round(secs / 60) + " min ago";
  if (secs < 129600) return "checked " + Math.round(secs / 3600) + " h ago";
  return "checked " + Math.round(secs / 86400) + " d ago";
}

/** Hand-validated slice of /status: returns the providers array or null when the shape is wrong. */
function readProviders(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.providers)) return null;
  var out = [];
  for (var i = 0; i < body.providers.length; i++) {
    var p = body.providers[i];
    if (!p || typeof p.id !== "string" || typeof p.name !== "string") return null;
    if (typeof p.enabled !== "boolean" || STATUSES.indexOf(p.overallStatus) === -1) return null;
    out.push(p);
  }
  return out;
}

/**
 * @param {number} curlExit   curl's exit code (0 = got an HTTP answer)
 * @param {number} httpCode   HTTP status, 0 when none
 * @param {string} text       response body
 * @param {string} baseUrl    instance URL
 * @param {string} query      what the user typed after the keyword
 * @param {number} now        epoch ms
 */
function buildResponse(curlExit, httpCode, text, baseUrl, query, now) {
  var base = trimBase(baseUrl);
  if (curlExit !== 0 || httpCode === 0) {
    return errorItem("IsItDown is unreachable", "Could not connect to " + base + " (curl exit " + curlExit + ")");
  }
  if (httpCode === 401 || httpCode === 403) {
    return errorItem("The instance rejected the token", "Set isitdown_token in the workflow configuration");
  }
  if (httpCode < 200 || httpCode > 299) {
    return errorItem("Unexpected answer from " + base, "HTTP " + httpCode);
  }
  var body;
  try {
    body = JSON.parse(text);
  } catch (e) {
    return errorItem("Unexpected answer from " + base, "The body is not JSON: is this an IsItDown UI edition?");
  }
  var providers = readProviders(body);
  if (providers === null) {
    return errorItem("Unexpected /status shape", "Expected providers[] with id, name, enabled, overallStatus");
  }
  var needle = String(query || "").toLowerCase().trim();
  var items = providers
    .filter(function (p) {
      return p.enabled;
    })
    .sort(function (a, b) {
      return STATUSES.indexOf(a.overallStatus) - STATUSES.indexOf(b.overallStatus) || a.name.localeCompare(b.name);
    })
    .filter(function (p) {
      return needle === "" || (p.name + " " + p.id + " " + LABEL[p.overallStatus]).toLowerCase().indexOf(needle) !== -1;
    })
    .map(function (p) {
      var url = base + "/#/providers/" + encodeURIComponent(p.id);
      return {
        title: p.name,
        subtitle: LABEL[p.overallStatus] + " · " + ago(p.fetchedAt, now),
        arg: url,
        icon: { path: "icons/" + p.overallStatus + ".png" },
        quicklookurl: url,
        text: { copy: url },
      };
    });
  if (items.length === 0) {
    return errorItem(needle === "" ? "No providers yet" : "No provider matches “" + query + "”", base);
  }
  return { cache: { seconds: 20, loosereload: true }, items: items };
}

if (typeof module !== "undefined") module.exports = { buildResponse: buildResponse };

// JXA entry point, called by isitdown.zsh with:
//   curlExit httpCode bodyFile baseUrl query
function run(argv) {
  ObjC.import("Foundation");
  var text = "";
  if (argv[2]) {
    var s = $.NSString.stringWithContentsOfFileEncodingError(argv[2], $.NSUTF8StringEncoding, null);
    text = s.isNil() ? "" : ObjC.unwrap(s);
  }
  return JSON.stringify(buildResponse(Number(argv[0]), Number(argv[1]), text, argv[3], argv[4], Date.now()));
}
