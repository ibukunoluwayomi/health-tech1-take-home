import { migrate } from "drizzle-orm/node-postgres/migrator";
import path from "path";
import { logger } from "../logger";
import { db, pool } from "./client";

const MIGRATION_LOCK_KEY = 723001;

// run via `npm run db:migrate` or the compose migrate service. advisory lock because
// drizzle's migrator isn't safe if two runs overlap
export async function runMigrations(): Promise<void> {
	const client = await pool.connect();
	try {
		await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
		await migrate(db, { migrationsFolder: path.join(__dirname, "migrations") });
	} finally {
		await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
		client.release();
	}
}

if (require.main === module) {
	runMigrations()
		.then(() => {
			logger.info("migrations applied");
			return pool.end();
		})
		.catch((err) => {
			logger.error(err, "migration failed");
			process.exit(1);
		});
}
