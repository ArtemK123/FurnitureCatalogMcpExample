import { copyFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ToolFailure } from "../mcp/failure.js";

const MAX_QUANTITY = 99;

export type ProjectOption = {
  name: string;
  value: string;
};

export type ProjectItem = {
  id: string;
  handle: string;
  title: string;
  variantId: string | null;
  variantTitle: string | null;
  options: ProjectOption[];
  quantity: number;
  priceCents: number;
  imageUrl: string | null;
};

export type ProjectStore = {
  add(userId: string, item: ProjectItem): { item: ProjectItem; alreadyThere: boolean };
  remove(userId: string, ref: { id?: string; handle?: string; variantId?: string }): ProjectItem;
  list(userId: string): ProjectItem[];
  totalCents(userId: string): number;
};

type StoredFile = {
  version: 1;
  users: Record<string, ProjectItem[]>;
};

// File-backed when a path is set, so a restart keeps each user's lines. Omit the path in tests that want a blank memory store.
export function createProjectStore(filePath?: string): ProjectStore {
  const byUser = new Map<string, Map<string, ProjectItem>>();
  if (filePath) readStore(filePath, byUser);

  function listFor(userId: string): Map<string, ProjectItem> {
    let list = byUser.get(userId);
    if (!list) {
      list = new Map();
      byUser.set(userId, list);
    }
    return list;
  }

  function persist(): void {
    if (!filePath) return;
    const users = Object.create(null) as Record<string, ProjectItem[]>;
    for (const [userId, lines] of byUser) {
      if (lines.size === 0) continue;
      users[userId] = [...lines.values()];
    }
    writeStore(filePath, { version: 1, users });
  }

  return {
    add(userId, item) {
      assertQuantity(item.quantity);
      const list = listFor(userId);
      const key = lineKey(item.id, item.variantId);
      const existing = list.get(key);
      if (existing) {
        const quantity = existing.quantity + item.quantity;
        if (quantity > MAX_QUANTITY) {
          throw new ToolFailure("That line would go past 99. Remove it or add fewer.");
        }
        const next = { ...existing, quantity };
        list.set(key, next);
        persist();
        return { item: next, alreadyThere: true };
      }
      const stored: ProjectItem = {
        ...item,
        options: item.options.map((option) => ({ name: option.name, value: option.value })),
      };
      list.set(key, stored);
      persist();
      return { item: stored, alreadyThere: false };
    },
    remove(userId, ref) {
      const list = byUser.get(userId);
      if (!list) throw new ToolFailure("That piece is not on the project list.");
      const matches: string[] = [];
      for (const [key, item] of list) {
        const idOk = Boolean(ref.id) && item.id === ref.id;
        const handleOk = Boolean(ref.handle) && item.handle === ref.handle;
        if (!idOk && !handleOk) continue;
        if (ref.variantId && item.variantId !== ref.variantId) continue;
        matches.push(key);
      }
      if (matches.length === 0) throw new ToolFailure("That piece is not on the project list.");
      if (matches.length > 1) {
        throw new ToolFailure("That piece is on the list more than once. Pass the variant id.");
      }
      const key = matches[0];
      const item = key ? list.get(key) : undefined;
      if (!key || !item) throw new ToolFailure("That piece is not on the project list.");
      list.delete(key);
      if (list.size === 0) byUser.delete(userId);
      persist();
      return item;
    },
    list(userId) {
      return [...(byUser.get(userId)?.values() ?? [])];
    },
    totalCents(userId) {
      let cents = 0;
      for (const item of byUser.get(userId)?.values() ?? []) {
        cents = addLine(cents, item.priceCents, item.quantity);
      }
      return cents;
    },
  };
}

export function lineAmountCents(priceCents: number, quantity: number): number {
  return addLine(0, priceCents, quantity);
}

function addLine(sum: number, priceCents: number, quantity: number): number {
  const line = priceCents * quantity;
  const next = sum + line;
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(next)) {
    throw new ToolFailure("That line total is too large.");
  }
  return next;
}

function assertQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    throw new ToolFailure("Quantity must be a whole number from 1 to 99.");
  }
}

function lineKey(id: string, variantId: string | null): string {
  return `${id}\n${variantId ?? ""}`;
}

function readStore(filePath: string, byUser: Map<string, Map<string, ProjectItem>>): void {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isEnoent(error)) return;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("Project store file is not version 1.");
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.users)) {
    throw new Error("Project store file is not version 1.");
  }
  for (const [userId, lines] of Object.entries(parsed.users)) {
    if (typeof userId !== "string" || !userId || !Array.isArray(lines)) {
      throw new Error("Project store file is not version 1.");
    }
    const map = new Map<string, ProjectItem>();
    for (const line of lines) {
      const item = parseItem(line);
      const key = lineKey(item.id, item.variantId);
      if (map.has(key)) throw new Error("Project store file is not version 1.");
      map.set(key, item);
    }
    if (map.size > 0) byUser.set(userId, map);
  }
}

function writeStore(filePath: string, body: StoredFile): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(body), { encoding: "utf8", mode: 0o600 });
  try {
    copyFileSync(tmp, filePath);
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // The temp file is only there for this write.
    }
  }
}

function parseItem(value: unknown): ProjectItem {
  if (!isRecord(value)) throw new Error("Project store file is not version 1.");
  if (typeof value.id !== "string" || typeof value.handle !== "string" || typeof value.title !== "string") {
    throw new Error("Project store file is not version 1.");
  }
  if (typeof value.priceCents !== "number" || !Number.isInteger(value.priceCents)) {
    throw new Error("Project store file is not version 1.");
  }
  if (
    typeof value.quantity !== "number" ||
    !Number.isInteger(value.quantity) ||
    value.quantity < 1 ||
    value.quantity > MAX_QUANTITY
  ) {
    throw new Error("Project store file is not version 1.");
  }
  const variantId = nullableString(value.variantId);
  const variantTitle = nullableString(value.variantTitle);
  const imageUrl = nullableString(value.imageUrl);
  if (!Array.isArray(value.options)) throw new Error("Project store file is not version 1.");
  const options = value.options.map((option) => {
    if (!isRecord(option) || typeof option.name !== "string" || typeof option.value !== "string") {
      throw new Error("Project store file is not version 1.");
    }
    return { name: option.name, value: option.value };
  });
  return {
    id: value.id,
    handle: value.handle,
    title: value.title,
    variantId,
    variantTitle,
    options,
    quantity: value.quantity,
    priceCents: value.priceCents,
    imageUrl,
  };
}

function nullableString(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value === "string") return value;
  throw new Error("Project store file is not version 1.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isEnoent(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT";
}
