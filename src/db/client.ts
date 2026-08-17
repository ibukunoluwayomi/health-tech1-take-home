import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/forms";

export const pool = new Pool({
	connectionString: DATABASE_URL,
	statement_timeout: 30_000, // 30 seconds
	idle_in_transaction_session_timeout: 60_000,
});

export const db = drizzle(pool, { schema });

export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
