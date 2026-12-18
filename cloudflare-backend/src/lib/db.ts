import { Client, QueryResultRow } from "pg";
import { Env } from "../types";

export async function withDb<T>(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined,
  fn: (db: Client) => Promise<T>
): Promise<T> {
  const client = new Client({
    connectionString: env.HYPERDRIVE.connectionString,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    const closePromise = client.end().catch(() => {});
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(closePromise);
    } else {
      await closePromise;
    }
  }
}

export async function queryOne<T extends QueryResultRow = Record<string, unknown>>(
  db: Client,
  sql: string,
  params: unknown[] = []
): Promise<T | null> {
  const res = await db.query<T>(sql, params);
  return res.rows[0] ?? null;
}

export async function queryAll<T extends QueryResultRow = Record<string, unknown>>(
  db: Client,
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  const res = await db.query<T>(sql, params);
  return res.rows;
}

export async function withTransaction<T>(db: Client, fn: (tx: Client) => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

export async function ensureEncryptedObjectsTable(db: Client): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS encrypted_objects (
      object_key TEXT PRIMARY KEY,
      mime_type TEXT NOT NULL,
      ciphertext TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}
