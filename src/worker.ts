import { setTimeout as sleep } from "node:timers/promises";
import { pool } from "./db/client";
import { sendNextEmail } from "./email-outbox";
import { advanceNextForm } from "./form-pipeline";
import { logger } from "./logger";

const POLL_INTERVAL_MS = 1000;

let running = true;
process.on("SIGTERM", () => (running = false));
process.on("SIGINT", () => (running = false));

async function main() {
	logger.info("worker started");
	while (running) {
		try {
			const [formAdvanced, emailSent] = await Promise.all([advanceNextForm(), sendNextEmail()]);
			if (!formAdvanced && !emailSent) {
				logger.debug("nothing to do, sleeping");
				await sleep(POLL_INTERVAL_MS);
			}
		} catch (err) {
			logger.error(err, "worker iteration failed");
			await sleep(POLL_INTERVAL_MS);
		}
	}
	await pool.end();
	logger.info("worker stopped");
}

main();
