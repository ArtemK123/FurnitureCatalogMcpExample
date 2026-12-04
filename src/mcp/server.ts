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
  type ToolDeps,
} from "./furniture.js";

const idField = z.string().min(1).optional().describe("Shopify product id, such as gid://shopify/Product/1");
const handleField = z.string().min(1).optional().describe("Product handle from the catalog");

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
        "Search the furniture catalog with a short brief and/or filters: keyword, category, max price in USD, and available only. Category, max price, and availability are applied here on the search hits. Returns a short list with price, one image, and a one-line reason.",
      inputSchema: {
        brief: z.string().optional().describe("Plain-language note, for example oak chair under 400"),
        keyword: z.string().optional().describe("Words to look for in the title, tags, and description"),
        category: z.string().optional().describe("Category or tag, matched in this process"),
        maxPrice: z.number().positive().optional().describe("Maximum price in USD"),
        availableOnly: z.boolean().optional().describe("Keep only pieces that are available for sale"),
        limit: z.number().int().min(1).max(20).optional().describe("How many pieces to return, default 8"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult({ items: await findFurniture(deps.catalog, args) });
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
      inputSchema: { id: idField, handle: handleField },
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
        "Add one catalog piece to the signed-in user's project list. One line per product. The USD price is snapshotted. Requires this server's bearer token.",
      inputSchema: { id: idField, handle: handleField },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    async (args, extra) => {
      try {
        return jsonResult(await projectAdd(tools, userId(extra), args));
      } catch (error) {
        return caught(error);
      }
    },
  );

  server.registerTool(
    "project_remove",
    {
      title: "Remove from project",
      description: "Remove one piece from the signed-in user's project list by id or handle.",
      inputSchema: { id: idField, handle: handleField },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args, extra) => {
      try {
        return jsonResult(await projectRemove(tools, userId(extra), args));
      } catch (error) {
        return caught(error);
      }
    },
  );

  server.registerTool(
    "project_list",
    {
      title: "List project",
      description: "List the signed-in user's project pieces. The list lives in memory and clears when this process restarts.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async (_args, extra) => {
      try {
        return jsonResult(projectList(tools, userId(extra)));
      } catch (error) {
        return caught(error);
      }
    },
  );

  server.registerTool(
    "project_total",
    {
      title: "Project total",
      description: "Sum the USD price amounts on the signed-in user's project list.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async (_args, extra) => {
      try {
        return jsonResult(projectTotal(tools, userId(extra)));
      } catch (error) {
        return caught(error);
      }
    },
  );

  return server;
}

function userId(extra: { authInfo?: AuthInfo }): string | null {
  const value = extra.authInfo?.extra?.userId;
  return typeof value === "string" ? value : null;
}

function jsonResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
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
