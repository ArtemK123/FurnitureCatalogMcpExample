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
  add(userId: string, item: ProjectItem): Promise<{ item: ProjectItem; alreadyThere: boolean }>;
  remove(userId: string, ref: { id?: string; handle?: string; variantId?: string }): Promise<ProjectItem>;
  list(userId: string): Promise<ProjectItem[]>;
  totalCents(userId: string): Promise<number>;
};

// Persistence for one user's lines. mutate runs inside one transaction.
export interface ProjectRepository {
  mutate<T>(userId: string, run: (lines: Map<string, ProjectItem>) => T): Promise<T>;
  read(userId: string): Promise<ProjectItem[]>;
}

export function createProjectStore(repository: ProjectRepository): ProjectStore {
  return {
    async add(userId, item) {
      assertQuantity(item.quantity);
      return repository.mutate(userId, (lines) => {
        const key = lineKey(item.id, item.variantId);
        const existing = lines.get(key);
        if (existing) {
          const quantity = existing.quantity + item.quantity;
          if (quantity > MAX_QUANTITY) {
            throw new ToolFailure("That line would go past 99. Remove it or add fewer.");
          }
          const next = { ...existing, quantity };
          lines.set(key, next);
          return { item: cloneItem(next), alreadyThere: true };
        }
        const stored = cloneItem(item);
        lines.set(key, stored);
        return { item: cloneItem(stored), alreadyThere: false };
      });
    },
    async remove(userId, ref) {
      return repository.mutate(userId, (lines) => {
        const matches: string[] = [];
        for (const [key, item] of lines) {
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
        const item = key ? lines.get(key) : undefined;
        if (!key || !item) throw new ToolFailure("That piece is not on the project list.");
        lines.delete(key);
        return cloneItem(item);
      });
    },
    list(userId) {
      return repository.read(userId);
    },
    async totalCents(userId) {
      const items = await repository.read(userId);
      let cents = 0;
      for (const item of items) {
        cents = addLine(cents, item.priceCents, item.quantity);
      }
      return cents;
    },
  };
}

export function lineAmountCents(priceCents: number, quantity: number): number {
  return addLine(0, priceCents, quantity);
}

export function lineKey(id: string, variantId: string | null): string {
  return `${id}\n${variantId ?? ""}`;
}

export function cloneItem(item: ProjectItem): ProjectItem {
  return {
    ...item,
    options: item.options.map((option) => ({ name: option.name, value: option.value })),
  };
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
