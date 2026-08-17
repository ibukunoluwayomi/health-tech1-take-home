import { and, asc, eq, lte } from "drizzle-orm";
import { db, DbTransaction } from "./db/client";
import { emailOutbox, forms } from "./db/schema";
import { logger } from "./logger";
import { HttpResponse } from "./providers/httpresponse";
import { sendEmail } from "./providers/sendgrid";

const BACKOFF_BASE_SECONDS = Number(process.env.BACKOFF_BASE_SECONDS ?? "1");


type ClaimedEmail = {
	id: string;
	attempts: number;
	sessionId: string;
	applicationReference: string | null;
};

// sends one due email. at least once delivery.
export async function sendNextEmail(): Promise<boolean> {
	return db.transaction(async (tx) => {
		const email = await claimDueEmail(tx);
		if (!email) return false;

		const response = await sendFormEmail(email);

		if (response.statusCode === 200) {
			await tx
				.update(emailOutbox)
				.set({ status: "sent", sentAt: new Date() })
				.where(eq(emailOutbox.id, email.id));
			logger.info({ sessionId: email.sessionId }, "email sent");
		} else {
			// exponential backoff, capped at a minute
			const attempts = email.attempts + 1;
			const delayMs = Math.min(BACKOFF_BASE_SECONDS * 2 ** attempts, 60) * 1000;
			await tx
				.update(emailOutbox)
				.set({
					attempts,
					lastError: `email provider returned ${response.statusCode}`,
					dueAt: new Date(Date.now() + delayMs),
				})
				.where(eq(emailOutbox.id, email.id));
			logger.warn({ sessionId: email.sessionId, statusCode: response.statusCode }, "email send failed, will retry");
		}
		return true;
	});
}

async function claimDueEmail(tx: DbTransaction): Promise<ClaimedEmail | undefined> {
	const [email] = await tx
		.select({
			id: emailOutbox.id,
			attempts: emailOutbox.attempts,
			sessionId: forms.sessionId,
			applicationReference: forms.applicationReference,
		})
		.from(emailOutbox)
		.innerJoin(forms, eq(forms.id, emailOutbox.formId))
		.where(and(eq(emailOutbox.status, "pending"), lte(emailOutbox.dueAt, new Date())))
		.orderBy(asc(emailOutbox.dueAt))
		.limit(1)
		.for("update", { of: emailOutbox, skipLocked: true });
	return email;
}

async function sendFormEmail(email: ClaimedEmail): Promise<HttpResponse<void>> {
	try {
		return await sendEmail({
			to: "happyforms@bots.com",
			from: "ingestion@healthtech1.com",
			subject: `Form ingested: ${email.applicationReference}`,
			body: `Form ${email.applicationReference} (session ${email.sessionId}) was ingested and transformed successfully.`,
		});
	} catch {
		// a thrown error is considered a failed attempt
		return { statusCode: 0 };
	}
}
