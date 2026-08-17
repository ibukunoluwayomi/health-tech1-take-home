import "./setup-env";
import { Client } from "pg";

// creates + migrates the test db once per run. needs: docker compose up -d postgres
export default async function globalSetup() {
	const databaseUrl = process.env.DATABASE_URL!;
	const databaseName = new URL(databaseUrl).pathname.slice(1);

	const adminUrl = new URL(databaseUrl);
	adminUrl.pathname = "/postgres";
	const admin = new Client({ connectionString: adminUrl.toString() });
	await admin.connect();
	const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [databaseName]);
	if (exists.rowCount === 0) {
		await admin.query(`CREATE DATABASE "${databaseName}"`);
	}
	await admin.end();

	// import after DATABASE_URL is set
	const { runMigrations } = await import("../src/db/migrate");
	const { pool } = await import("../src/db/client");
	await runMigrations();
	await pool.end();
}
