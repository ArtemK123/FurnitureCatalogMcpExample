import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HavenCatalog } from "./catalog/client.js";
import { loadConfig } from "./config.js";
import { createProjectStore } from "./projects/store.js";
import { createFurnitureServer } from "./mcp/server.js";

const config = loadConfig();
const server = createFurnitureServer({
  catalog: new HavenCatalog(config.catalogUrl),
  projects: createProjectStore(config.projectStorePath),
  config,
});

await server.connect(new StdioServerTransport());
