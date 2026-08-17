import { and, eq, inArray } from "drizzle-orm";
import express, { Request, Response } from "express";
import { db } from "./db/client";
import { forms } from "./db/schema";
import { logger } from "./logger";

const app = express();

app.use(express.json());

// store anything with a session_id - stored forms can be fixed and retried later
app.post("/ingest", async (req: Request, res: Response) => {
	try {
		const payload = req.body;
		const sessionId = payload?.session_id;
		if (typeof sessionId !== "string" || sessionId === "") {
			return res.status(400).json({ error: "session_id is required" });
		}

		const inserted = await db
			.insert(forms)
			.values({
				sessionId,
				applicationReference: typeof payload.application_reference === "string" ? payload.application_reference : null,
				rawPayload: payload,
				dueAt: new Date(),
			})
			.onConflictDoNothing({ target: forms.sessionId })
			.returning({ id: forms.id });

		if (inserted.length > 0) {
			logger.info({ sessionId }, "form accepted");
			return res.status(202).json({ status: "accepted" });
		}

		return res.status(200).json({ status: "duplicate" });
	} catch (err) {
		return internalError(res, err);
	}
});

// back to 'received' so the form re-validates against the fixed schema
app.post("/retry", async (req: Request, res: Response) => {
	try {
		const sessionId = req.body?.session_id;
		if (typeof sessionId !== "string" || sessionId === "") {
			return res.status(400).json({ error: "session_id is required" });
		}

		// guarded update so we don't race the worker
		const retried = await db
			.update(forms)
			.set({ status: "received", error: null, attempts: 0, dueAt: new Date() })
			.where(and(eq(forms.sessionId, sessionId), inArray(forms.status, ["failed_validation", "failed_transform", "failed_geocode"])))
			.returning({ id: forms.id });

		if (retried.length === 1) {
			logger.info({ sessionId }, "form reset for retry");
			return res.json({ status: "retrying" });
		}

		const [existing] = await db.select({ status: forms.status }).from(forms).where(eq(forms.sessionId, sessionId));
		if (!existing) return res.status(404).json({ error: "form not found" });
		return res.status(409).json({ error: `form is ${existing.status}, only failed forms can be retried` });
	} catch (err) {
		return internalError(res, err);
	}
});

app.get("/forms/:sessionId", async (req: Request, res: Response) => {
	try {
		const sessionId = String(req.params.sessionId); // @types/express v5 types params as string | string[]
		const [form] = await db
			.select({
				sessionId: forms.sessionId,
				applicationReference: forms.applicationReference,
				status: forms.status,
				error: forms.error,
				attempts: forms.attempts,
				createdAt: forms.createdAt,
				updatedAt: forms.updatedAt,
			})
			.from(forms)
			.where(eq(forms.sessionId, sessionId));
		if (!form) return res.status(404).json({ error: "form not found" });
		return res.json(form);
	} catch (err) {
		return internalError(res, err);
	}
});

function internalError(res: Response, err: unknown) {
	logger.error(err);
	return res.status(500).json({ error: "internal error" });
}

export default app;
