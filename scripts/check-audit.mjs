// Fail the build on high or critical advisories.
// GHSA-mrhx-c7xc-m3w5 is the one exclusion: Zod 3 via the MCP SDK.
// Zod 4 is a breaking SDK dependency, so that advisory stays open on purpose.
import { spawnSync } from "node:child_process";

const ALLOWED = new Set(["GHSA-mrhx-c7xc-m3w5"]);

const result = spawnSync("npm", ["audit", "--json"], {
  encoding: "utf8",
  shell: process.platform === "win32",
});

let report;
try {
  report = JSON.parse(result.stdout || "");
} catch {
  console.error(result.stderr || "npm audit did not return JSON");
  process.exit(1);
}

const vulnerabilities = report.vulnerabilities ?? {};
const blocked = [];
const ignored = [];

for (const info of Object.values(vulnerabilities)) {
  const via = Array.isArray(info.via) ? info.via : [];
  for (const item of via) {
    if (!item || typeof item !== "object") continue;
    if (item.severity !== "high" && item.severity !== "critical") continue;
    const url = String(item.url ?? "");
    const id = url.split("/").filter(Boolean).at(-1) ?? "";
    const label = `${id || item.name} (${item.severity}) ${item.title ?? ""}`.trim();
    if (id && ALLOWED.has(id)) {
      ignored.push(label);
      continue;
    }
    blocked.push(label);
  }
}

if (ignored.length > 0) {
  console.log(`Ignored advisory: ${ignored.join("; ")}`);
}
if (blocked.length > 0) {
  console.error("High or critical advisories:");
  for (const line of blocked) console.error(`- ${line}`);
  process.exit(1);
}

console.log("Dependency audit passed.");
