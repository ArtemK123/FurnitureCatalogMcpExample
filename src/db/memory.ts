import type { ClientRepository, StoredClient } from "../auth/client-store.js";
import type { RefreshRepository, RefreshSession } from "../auth/refresh-store.js";
import { cloneItem, type ProjectItem, type ProjectRepository } from "../projects/store.js";

type SavedRefresh = RefreshSession & {
  rotatedAt: number | null;
  revokedAt: number | null;
};

export type AppDatabase = {
  projects: ProjectRepository;
  refreshTokens: RefreshRepository;
  oauthClients: ClientRepository;
  close(): Promise<void>;
};

// Shared maps stand in for Postgres when DATABASE_URL is unset. A second store
// built from the same database sees project lines, refresh tokens, and dynamic
// clients, which is the restart check.
export function createMemoryDatabase(): AppDatabase {
  const users = new Map<string, Map<string, ProjectItem>>();
  const refreshes = new Map<string, SavedRefresh>();
  const clients = new Map<string, StoredClient>();

  const projects: ProjectRepository = {
    async mutate(userId, run) {
      const draft = new Map<string, ProjectItem>();
      const current = users.get(userId);
      if (current) {
        for (const [key, item] of current) draft.set(key, cloneItem(item));
      }
      const result = run(draft);
      if (draft.size === 0) users.delete(userId);
      else users.set(userId, draft);
      return result;
    },
    async read(userId) {
      const lines = users.get(userId);
      if (!lines) return [];
      return [...lines.values()].map((item) => cloneItem(item));
    },
  };

  const refreshTokens: RefreshRepository = {
    async save(tokenHash, session) {
      refreshes.set(tokenHash, { ...session, rotatedAt: null, revokedAt: null });
    },
    async rotate(oldHash, newHash, clientId, now, expiresAt) {
      const row = refreshes.get(oldHash);
      if (!row) return { status: "invalid" };
      if (row.rotatedAt != null || row.revokedAt != null) {
        revokeFamily(refreshes, row.familyId, now);
        return { status: "reuse" };
      }
      if (row.expiresAt <= now || row.clientId !== clientId) return { status: "invalid" };
      row.rotatedAt = now;
      const session: RefreshSession = {
        familyId: row.familyId,
        clientId: row.clientId,
        userId: row.userId,
        login: row.login,
        resource: row.resource,
        expiresAt,
      };
      refreshes.set(newHash, { ...session, rotatedAt: null, revokedAt: null });
      return { status: "ok", session };
    },
  };

  const oauthClients: ClientRepository = {
    async save(client) {
      clients.set(client.clientId, {
        clientId: client.clientId,
        clientName: client.clientName,
        redirectUris: [...client.redirectUris],
        expiresAt: client.expiresAt,
      });
    },
    async find(clientId) {
      const row = clients.get(clientId);
      if (!row) return null;
      return {
        clientId: row.clientId,
        clientName: row.clientName,
        redirectUris: [...row.redirectUris],
        expiresAt: row.expiresAt,
      };
    },
  };

  return {
    projects,
    refreshTokens,
    oauthClients,
    async close() {
      // The maps belong to this object. Closing does not drop them for an in-flight test.
    },
  };
}

function revokeFamily(rows: Map<string, SavedRefresh>, familyId: string, now: number): void {
  for (const row of rows.values()) {
    if (row.familyId === familyId) row.revokedAt = now;
  }
}
