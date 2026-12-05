import { createMemoryDatabase, type AppDatabase } from "./memory.js";
import { createPostgresDatabase } from "./postgres.js";

export type { AppDatabase };

export async function openDatabase(databaseUrl: string | null): Promise<AppDatabase> {
  if (!databaseUrl) return createMemoryDatabase();
  return createPostgresDatabase(databaseUrl);
}
