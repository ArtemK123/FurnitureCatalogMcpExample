import { HavenCatalog } from "./catalog/client.js";
import { loadConfig } from "./config.js";
import { createAuthService } from "./auth/service.js";
import { createApp } from "./http/app.js";
import { createProjectStore } from "./projects/store.js";

const config = loadConfig();
if ((process.env.GITHUB_CLIENT_ID?.trim() || process.env.GITHUB_CLIENT_SECRET?.trim()) && !config.signInConfigured) {
  console.error("GitHub login needs both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET. Project tools stay off.");
}

const app = createApp({
  config,
  catalog: new HavenCatalog(config.catalogUrl),
  projects: createProjectStore(config.projectStorePath),
  auth: createAuthService(config),
});

const server = app.listen(config.port, config.host, () => {
  console.log(`furniture catalog mcp on ${config.publicBaseUrl} (sign-in ${config.signInConfigured ? "on" : "off"})`);
});

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.message);
  process.exit(1);
});

function shutdown(): void {
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
