import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { z } from "zod";
import { db, DbTransaction } from "./db/client";
import { emailOutbox, forms } from "./db/schema";
import { logger } from "./logger";
import { HttpResponse } from "./providers/httpresponse";
import { lookupPostcode } from "./providers/idealpostcodes";

// pipeline: received -> validated|failed_validation -> geocoded|failed_geocode -> transformed|failed_transform

const BACKOFF_BASE_SECONDS = Number(process.env.BACKOFF_BASE_SECONDS ?? "1");

// what we expect from the provider
const ingestedFormSchema = z.object({
	session_id: z.string().min(1),
	application_reference: z.string(),
	name: z.string().min(1),
	email: z.string(),
	gender: z.enum(["male", "female", "other"]),
	date_of_birth: z.iso.date(), // a dob is a date, not a datetime. yyyy-mm-dd also parses as UTC everywhere
	phone_number: z.string().optional(),
	mobile_number: z.string(),
	address: z.object({
		address_line_1: z.string(),
		address_line_2: z.string(),
		address_line_3: z.string().optional(),
		postcode: z.string().min(1),
		country: z.string(),
	}),
});

type IngestedForm = z.infer<typeof ingestedFormSchema>;

// what the FORM-BOT gets
export type TransformedForm = {
	sessionId: string;
	applicationReference: string;
	firstName: string;
	lastName: string;
	email: string;
	gender: "male" | "female" | "prefer-not-to-say";
	dateOfBirth: string; // iso string, a Date doesn't survive jsonb
	phoneNumber: string | undefined;
	mobileNumber: string;
	addressLine1: string;
	addressLine2: string;
	addressLine3: string | undefined;
	postcode: string;
	country: string;
	longitude: number;
	latitude: number;
};

// what the claim query returns
type ClaimedForm = {
	id: string;
	sessionId: string;
	status: "received" | "validated" | "geocoded"; // the claim query only selects these
	rawPayload: unknown;
	longitude: number | null;
	latitude: number | null;
	attempts: number;
};

// claims the oldest due form and moves it one step: received -> validated -> geocoded -> transformed
export async function advanceNextForm(): Promise<boolean> {
	return db.transaction(async (tx) => {
		const form = await claimDueForm(tx);
		if (!form) return false;

		if (form.status === "received") {
			await validateForm(tx, form);
		}
		else if (form.status === "validated") {
			await geocodeForm(tx, form);
		}
		else {
			await transformForm(tx, form);
		}
		return true;
	});
}

async function claimDueForm(tx: DbTransaction): Promise<ClaimedForm | undefined> {
	const [form] = await tx
		.select({
			id: forms.id,
			sessionId: forms.sessionId,
			status: forms.status,
			rawPayload: forms.rawPayload,
			longitude: forms.longitude,
			latitude: forms.latitude,
			attempts: forms.attempts,
		})
		.from(forms)
		.where(and(inArray(forms.status, ["received", "validated", "geocoded"]), lte(forms.dueAt, new Date())))
		.orderBy(asc(forms.dueAt))
		.limit(1)
		.for("update", { skipLocked: true });
	return form as ClaimedForm | undefined;
}

// received -> validated | failed_validation
async function validateForm(tx: DbTransaction, form: ClaimedForm): Promise<void> {
	const result = ingestedFormSchema.safeParse(form.rawPayload);
	if (!result.success) {
		await tx
			.update(forms)
			.set({ status: "failed_validation", error: { issues: result.error.issues } })
			.where(eq(forms.id, form.id));
		logger.warn({ sessionId: form.sessionId }, "form failed validation");
		return;
	}
	await tx
		.update(forms)
		.set({ status: "validated", error: null, attempts: 0, dueAt: new Date() })
		.where(eq(forms.id, form.id));
	logger.info({ sessionId: form.sessionId }, "form validated");
}

// validated -> geocoded | failed_geocode
async function geocodeForm(tx: DbTransaction, form: ClaimedForm): Promise<void> {
	const payload = form.rawPayload as IngestedForm;

	let response: HttpResponse<{ longitude: number; latitude: number }>;
	try {
		response = await lookupPostcode(payload.address.postcode);
	} catch {
		// a thrown error (timeout etc) counts as a failed attempt
		response = { statusCode: 0 };
	}

	if (response.statusCode === 200 && response.body) {
		await tx
			.update(forms)
			.set({
				status: "geocoded",
				longitude: response.body.longitude,
				latitude: response.body.latitude,
				error: null,
				attempts: 0,
				dueAt: new Date(),
			})
			.where(eq(forms.id, form.id));
		logger.info({ sessionId: form.sessionId }, "form geocoded");
		return;
	}

	const attempts = form.attempts + 1;
	if (attempts >= 10) {
		await tx
			.update(forms)
			.set({
				status: "failed_geocode",
				attempts,
				error: { message: `geocoding failed after ${attempts} attempts`, lastStatusCode: response.statusCode },
			})
			.where(eq(forms.id, form.id));
		logger.warn({ sessionId: form.sessionId, attempts }, "gave up geocoding, form parked");
		return;
	}
	// exponential backoff, capped at a minute
	const delayMs = Math.min(BACKOFF_BASE_SECONDS * 2 ** attempts, 60) * 1000;
	await tx
		.update(forms)
		.set({ attempts, dueAt: new Date(Date.now() + delayMs) })
		.where(eq(forms.id, form.id));
	logger.warn({ sessionId: form.sessionId, attempts, statusCode: response.statusCode }, "geocode failed, will retry");
}

// geocoded -> transformed | failed_transform
async function transformForm(tx: DbTransaction, form: ClaimedForm): Promise<void> {
	try {
		const transformed = toTransformedForm(form.rawPayload as IngestedForm, form.longitude, form.latitude);
		await tx
			.update(forms)
			.set({ status: "transformed", transformed, error: null, attempts: 0, dueAt: new Date() })
			.where(eq(forms.id, form.id));
		// one email per form, ever
		await tx.insert(emailOutbox).values({ formId: form.id, dueAt: new Date() }).onConflictDoNothing();
		logger.info({ sessionId: form.sessionId }, "form transformed, email queued");
	} catch (err) {
		await tx
			.update(forms)
			.set({ status: "failed_transform", error: { message: (err as Error).message } })
			.where(eq(forms.id, form.id));
		logger.warn({ sessionId: form.sessionId, error: (err as Error).message }, "form failed transform");
	}
}

function toTransformedForm(payload: IngestedForm, longitude: number | null, latitude: number | null): TransformedForm {
	if (longitude == null || latitude == null) throw new Error("geocoded form has no coordinates");

	const [firstName, ...remainingNames] = payload.name.trim().split(/\s+/);
	const lastName = remainingNames.join(" ");
	// parked for human review
	if (!lastName) throw new Error(`cannot split "${payload.name}" into a first and last name`);

	return {
		sessionId: payload.session_id,
		applicationReference: payload.application_reference,
		firstName,
		lastName,
		email: payload.email,
		gender: payload.gender === "other" ? "prefer-not-to-say" : payload.gender,
		dateOfBirth: new Date(payload.date_of_birth).toISOString(),
		phoneNumber: payload.phone_number,
		mobileNumber: payload.mobile_number,
		addressLine1: payload.address.address_line_1,
		addressLine2: payload.address.address_line_2,
		addressLine3: payload.address.address_line_3,
		postcode: payload.address.postcode,
		country: payload.address.country,
		longitude,
		latitude,
	};
}
