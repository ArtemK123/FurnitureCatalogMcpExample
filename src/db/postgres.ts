import { Pool, type PoolClient } from "pg";
import type { ClientRepository } from "../auth/client-store.js";
import type { RefreshRepository, RefreshSession } from "../auth/refresh-store.js";
import { cloneItem, lineKey, type ProjectItem, type ProjectOption, type ProjectRepository } from "../projects/store.js";
import type { AppDatabase } from "./memory.js";

export const databaseSchemaSql = `
CREATE TABLE IF NOT EXISTS project_lines (
  user_id text NOT NULL,
  product_id text NOT NULL,
  variant_id text NOT NULL,
  handle text NOT NULL,
  title text NOT NULL,
  variant_title text,
  options jsonb NOT NULL,
  quantity integer NOT NULL,
  price_cents integer NOT NULL,
  image_url text,
  line_no integer NOT NULL,
  PRIMARY KEY (user_id, product_id, variant_id)
);
CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_hash text PRIMARY KEY,
  family_id text NOT NULL,
  client_id text NOT NULL,
  user_id text NOT NULL,
  login text NOT NULL,
  resource text NOT NULL,
  expires_at timestamptz NOT NULL,
  rotated_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS refresh_tokens_family_idx ON refresh_tokens (family_id);
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id text PRIMARY KEY,
  client_name text,
  redirect_uris jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
`;

type ProjectRow = {
  product_id: string;
  variant_id: string;
  handle: string;
  title: string;
  variant_title: string | null;
  options: unknown;
  quantity: number;
  price_cents: number;
  image_url: string | null;
  line_no: number;
};

type RefreshRow = {
  family_id: string;
  client_id: string;
  user_id: string;
  login: string;
  resource: string;
  expires_at: Date;
  rotated_at: Date | null;
  revoked_at: Date | null;
};

export async function createPostgresDatabase(databaseUrl: string): Promise<AppDatabase> {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 5,
    connectionTimeoutMillis: 5_000,
  });
  let connected = false;
  for (let attempt = 0; attempt < 15; attempt += 1) {
    try {
      await pool.query("SELECT 1");
      connected = true;
      break;
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "error";
      console.error(`postgres connection failed (${code})`);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  if (!connected) {
    await pool.end().catch(() => undefined);
    throw new Error("Postgres did not accept a connection.");
  }
  await pool.query(databaseSchemaSql);
  return {
    projects: createProjectRepository(pool),
    refreshTokens: createRefreshRepository(pool),
    oauthClients: createOauthClientRepository({
      query: (text, values) => pool.query(text, values),
    }),
    close: () => pool.end(),
  };
}

function createProjectRepository(pool: Pool): ProjectRepository {
  return {
    async mutate(userId, run) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [userId]);
        const draft = await loadLines(client, userId);
        const result = run(draft);
        await saveLines(client, userId, draft);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async read(userId) {
      const result = await pool.query<ProjectRow>(
        `SELECT product_id, variant_id, handle, title, variant_title, options, quantity, price_cents, image_url, line_no
         FROM project_lines WHERE user_id = $1 ORDER BY line_no`,
        [userId],
      );
      return result.rows.map(rowToItem);
    },
  };
}

type Sql = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

type ClientRow = {
  client_id: string;
  client_name: string | null;
  redirect_uris: unknown;
  expires_at: Date | string;
};

export function createOauthClientRepository(db: Sql): ClientRepository {
  return {
    async save(client) {
      await db.query(
        `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, expires_at)
         VALUES ($1, $2, $3::jsonb, $4)`,
        [client.clientId, client.clientName, JSON.stringify(client.redirectUris), new Date(client.expiresAt)],
      );
    },
    async find(clientId) {
      const result = await db.query(
        `SELECT client_id, client_name, redirect_uris, expires_at
         FROM oauth_clients WHERE client_id = $1`,
        [clientId],
      );
      const raw = result.rows[0];
      if (!raw) return null;
      const row = raw as ClientRow;
      const redirectUris = readRedirectUris(row.redirect_uris);
      const expiresAt = readTime(row.expires_at);
      if (!redirectUris || expiresAt == null || typeof row.client_id !== "string") return null;
      const clientName = row.client_name == null ? null : String(row.client_name);
      return { clientId: row.client_id, clientName, redirectUris, expiresAt };
    },
  };
}

function readRedirectUris(value: unknown): string[] | null {
  const parsed = typeof value === "string" ? safeJson(value) : value;
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.some((item) => typeof item !== "string")) return null;
  return parsed as string[];
}

function readTime(value: unknown): number | null {
  const time = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : null;
}

function createRefreshRepository(pool: Pool): RefreshRepository {
  return {
    async save(tokenHash, session) {
      await pool.query(
        `INSERT INTO refresh_tokens (token_hash, family_id, client_id, user_id, login, resource, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          tokenHash,
          session.familyId,
          session.clientId,
          session.userId,
          session.login,
          session.resource,
          new Date(session.expiresAt),
        ],
      );
    },
    async rotate(oldHash, newHash, clientId, now, expiresAt) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const found = await client.query<RefreshRow>(
          `SELECT family_id, client_id, user_id, login, resource, expires_at, rotated_at, revoked_at
           FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE`,
          [oldHash],
        );
        const row = found.rows[0];
        if (!row) {
          await client.query("COMMIT");
          return { status: "invalid" };
        }
        if (row.rotated_at != null || row.revoked_at != null) {
          await client.query(
            `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, $2) WHERE family_id = $1`,
            [row.family_id, new Date(now)],
          );
          await client.query("COMMIT");
          return { status: "reuse" };
        }
        const rowExpires = row.expires_at.getTime();
        if (rowExpires <= now || row.client_id !== clientId) {
          await client.query("COMMIT");
          return { status: "invalid" };
        }
        const session: RefreshSession = {
          familyId: row.family_id,
          clientId: row.client_id,
          userId: row.user_id,
          login: row.login,
          resource: row.resource,
          expiresAt,
        };
        await client.query(`UPDATE refresh_tokens SET rotated_at = $2 WHERE token_hash = $1`, [
          oldHash,
          new Date(now),
        ]);
        await client.query(
          `INSERT INTO refresh_tokens (token_hash, family_id, client_id, user_id, login, resource, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            newHash,
            session.familyId,
            session.clientId,
            session.userId,
            session.login,
            session.resource,
            new Date(session.expiresAt),
          ],
        );
        await client.query("COMMIT");
        return { status: "ok", session };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

async function loadLines(client: PoolClient, userId: string): Promise<Map<string, ProjectItem>> {
  const result = await client.query<ProjectRow>(
    `SELECT product_id, variant_id, handle, title, variant_title, options, quantity, price_cents, image_url, line_no
     FROM project_lines WHERE user_id = $1 ORDER BY line_no FOR UPDATE`,
    [userId],
  );
  const lines = new Map<string, ProjectItem>();
  for (const row of result.rows) {
    const item = rowToItem(row);
    lines.set(lineKey(item.id, item.variantId), item);
  }
  return lines;
}

async function saveLines(client: PoolClient, userId: string, lines: Map<string, ProjectItem>): Promise<void> {
  await client.query(`DELETE FROM project_lines WHERE user_id = $1`, [userId]);
  let lineNo = 0;
  for (const item of lines.values()) {
    lineNo += 1;
    await client.query(
      `INSERT INTO project_lines (
         user_id, product_id, variant_id, handle, title, variant_title, options, quantity, price_cents, image_url, line_no
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)`,
      [
        userId,
        item.id,
        item.variantId ?? "",
        item.handle,
        item.title,
        item.variantTitle,
        JSON.stringify(item.options),
        item.quantity,
        item.priceCents,
        item.imageUrl,
        lineNo,
      ],
    );
  }
}

function rowToItem(row: ProjectRow): ProjectItem {
  const variantId = row.variant_id ? row.variant_id : null;
  return cloneItem({
    id: row.product_id,
    handle: row.handle,
    title: row.title,
    variantId,
    variantTitle: row.variant_title,
    options: readOptions(row.options),
    quantity: row.quantity,
    priceCents: row.price_cents,
    imageUrl: row.image_url,
  });
}

function readOptions(value: unknown): ProjectOption[] {
  const parsed = typeof value === "string" ? safeJson(value) : value;
  if (!Array.isArray(parsed)) return [];
  return parsed.map((option) => {
    if (!option || typeof option !== "object") return { name: "", value: "" };
    const record = option as { name?: unknown; value?: unknown };
    return {
      name: typeof record.name === "string" ? record.name : "",
      value: typeof record.value === "string" ? record.value : "",
    };
  });
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return [];
  }
}
