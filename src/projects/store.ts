import { ToolFailure } from "../mcp/failure.js";

export type ProjectItem = {
  id: string;
  handle: string;
  title: string;
  priceCents: number;
  imageUrl: string | null;
};

export type ProjectStore = {
  add(userId: string, item: ProjectItem): { item: ProjectItem; alreadyThere: boolean };
  remove(userId: string, ref: { id?: string; handle?: string }): ProjectItem;
  list(userId: string): ProjectItem[];
  totalCents(userId: string): number;
};

// One map per process. Restart the server and the lists are gone.
export function createProjectStore(): ProjectStore {
  const byUser = new Map<string, Map<string, ProjectItem>>();

  function listFor(userId: string): Map<string, ProjectItem> {
    let list = byUser.get(userId);
    if (!list) {
      list = new Map();
      byUser.set(userId, list);
    }
    return list;
  }

  return {
    add(userId, item) {
      const list = listFor(userId);
      const existing = list.get(item.id);
      if (existing) return { item: existing, alreadyThere: true };
      list.set(item.id, item);
      return { item, alreadyThere: false };
    },
    remove(userId, ref) {
      const list = byUser.get(userId);
      if (!list) throw new ToolFailure("That piece is not on the project list.");
      let key: string | undefined;
      if (ref.id && list.has(ref.id)) {
        key = ref.id;
      } else if (ref.handle) {
        for (const [id, item] of list) {
          if (item.handle === ref.handle) {
            key = id;
            break;
          }
        }
      }
      if (!key) throw new ToolFailure("That piece is not on the project list.");
      const item = list.get(key);
      if (!item) throw new ToolFailure("That piece is not on the project list.");
      list.delete(key);
      return item;
    },
    list(userId) {
      return [...(byUser.get(userId)?.values() ?? [])];
    },
    totalCents(userId) {
      let cents = 0;
      for (const item of byUser.get(userId)?.values() ?? []) cents += item.priceCents;
      return cents;
    },
  };
}
