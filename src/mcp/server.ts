import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Catalog } from "../catalog/types.js";
import type { ProjectStore } from "../projects/store.js";
import {
  findFurniture,
  getFurniture,
  projectAdd,
  projectList,
  projectRemove,
  projectTotal,
  toolFailureMessage,
  type ProjectActor,
  type ToolDeps,
} from "./furniture.js";
import {
  findFurnitureOutput,
  getFurnitureInput,
  getFurnitureOutput,
  handleField,
  idField,
  projectAddOutput,
  projectListOutput,
  projectRemoveInput,
  projectRemoveOutput,
  projectTotalOutput,
  quantityField,
  variantField,
} from "./schemas.js";

export function createFurnitureServer(deps: {
  catalog: Catalog;
  projects: ProjectStore;
  config: AppConfig;
}): McpServer {
  const server = new McpServer({ name: "furniture-catalog", version: "0.1.0" });
  const tools: ToolDeps = {
    catalog: deps.catalog,
    projects: deps.projects,
    signInConfigured: deps.config.signInConfigured,
  };

  server.registerTool(
    "find_furniture",
    {
      title: "Find furniture",
      description:
        "Search the furniture catalog with a short brief and/or filters: keyword, category, max price in USD, and available only. Category, max price, and availability are applied here after each Shopify page is read. Returns up to the limit, how many matches were read, and whether more matches were withheld.",
      inputSchema: {
        brief: z.string().optional().describe("Plain-language note, for example oak chair under 400"),
        keyword: z.string().optional().describe("Words to look for in the title, tags, and description"),
        category: z.string().optional().describe("Category or tag, matched in this process"),
        maxPrice: z.number().positive().optional().describe("Maximum price in USD"),
        availableOnly: z.boolean().optional().describe("Keep only pieces that are available for sale"),
        limit: z.number().int().min(1).max(20).optional().describe("How many pieces to return, default 8"),
      },
      outputSchema: findFurnitureOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await findFurniture(deps.catalog, args));
      } catch (error) {
        return caught(error);
      }
    },
  );

  server.registerTool(
    "get_furniture",
    {
      title: "Get furniture",
      description:
        "Fetch one piece by Shopify id or handle. Includes the description, USD price, image, availableForSale, and variant options such as wood finish.",
      inputSchema: getFurnitureInput,
      outputSchema: getFurnitureOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await getFurniture(deps.catalog, args));
      } catch (error) {
        return caught(error);
      }
    },
  );

  server.registerTool(
    "project_add",
    {
      title: "Add to project",
      description:
        "Add a catalog piece to the signed-in user's project list. Pass a product id or handle, an optional variant id, and an optional quantity from 1 to 99. One line per product and variant. Adding that line again increases the quantity. The USD unit price is snapshotted on the first add. Requires this server's bearer token. The result names the GitHub user id.",
      inputSchema: { id: idField, handle: handleField, variantId: variantField, quantity: quantityField },
      outputSchema: projectAddOutput,
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async (args, extra) => {
      try {
        return jsonResult(await projectAdd(tools, account(extra), args));
      } catch (error) {
        return caught(error);
      }
    },
  );

  server.registerTool(
    "project_remove",
    {
      title: "Remove from project",
      description:
        "Remove one line from the signed-in user's project list by product id or handle. Pass variantId when more than one finish of that piece is on the list.",
      inputSchema: projectRemoveInput,
      outputSchema: projectRemoveOutput,
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args, extra) => {
      try {
        return jsonResult(await projectRemove(tools, account(extra), args));
      } catch (error) {
        return caught(error);
      }
    },
  );

  server.registerTool(
    "project_list",
    {
      title: "List project",
      description:
        "List the signed-in user's project lines, including variant, quantity, and the GitHub user id. Lines stay across a process restart.",
      inputSchema: {},
      outputSchema: projectListOutput,
      annotations: { readOnlyHint: true },
    },
    async (_args, extra) => {
      try {
        return jsonResult(await projectList(tools, account(extra)));
      } catch (error) {
        return caught(error);
      }
    },
  );

  server.registerTool(
    "project_total",
    {
      title: "Project total",
      description:
        "Sum snapshotted USD unit prices times quantities for the signed-in user. Includes the GitHub user id.",
      inputSchema: {},
      outputSchema: projectTotalOutput,
      annotations: { readOnlyHint: true },
    },
    async (_args, extra) => {
      try {
        return jsonResult(await projectTotal(tools, account(extra)));
      } catch (error) {
        return caught(error);
      }
    },
  );

  return server;
}

function account(extra: { authInfo?: AuthInfo }): ProjectActor | null {
  const userId = extra.authInfo?.extra?.userId;
  if (typeof userId !== "string" || !userId) return null;
  const login = extra.authInfo?.extra?.login;
  return { userId, login: typeof login === "string" && login ? login : null };
}

function jsonResult(value: object) {
  const structuredContent = value as Record<string, unknown>;
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
    structuredContent,
  };
}

function caught(error: unknown) {
  const message = toolFailureMessage(error);
  if (message) return { isError: true as const, content: [{ type: "text" as const, text: message }] };
  console.error("tool failed", error instanceof Error ? error.name : "error");
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: "Something went wrong while I was looking at the catalog." }],
  };
}
