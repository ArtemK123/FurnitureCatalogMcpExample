import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HavenCatalog } from "./catalog/client.js";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db/open.js";
import { createProjectStore } from "./projects/store.js";
import { createFurnitureServer } from "./mcp/server.js";

const config = loadConfig();
const database = await openDatabase(config.databaseUrl);
const server = createFurnitureServer({
  catalog: new HavenCatalog(config.catalogUrl),
  projects: createProjectStore(database.projects),
  config,
});

await server.connect(new StdioServerTransport());
