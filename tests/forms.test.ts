import { eq, sql } from "drizzle-orm";
import request from "supertest";
import app from "../src/app";
import { db, pool } from "../src/db/client";
import { emailOutbox, forms } from "../src/db/schema";
import personOne from "../src/forms/examples/person_one.json";
import personThree from "../src/forms/examples/person_three.json";
import personTwo from "../src/forms/examples/person_two.json";
import { sendNextEmail } from "../src/email-outbox";
import { advanceNextForm, TransformedForm } from "../src/form-pipeline";
import { lookupPostcode } from "../src/providers/idealpostcodes";
import { sendEmail } from "../src/providers/sendgrid";

jest.mock("../src/providers/idealpostcodes");
jest.mock("../src/providers/sendgrid");

const mockLookupPostcode = lookupPostcode as jest.MockedFunction<typeof lookupPostcode>;
const mockSendEmail = sendEmail as jest.MockedFunction<typeof sendEmail>;

const GEOCODE_OK = { statusCode: 200, body: { longitude: 50.05, latitude: -5.05 } };
const GEOCODE_DOWN = { statusCode: 500, body: undefined };

async function drainPipeline() {
	while (await advanceNextForm()) {}
}

async function getForm(sessionId: string) {
	const [form] = await db.select().from(forms).where(eq(forms.sessionId, sessionId));
	return form;
}

beforeEach(async () => {
	jest.clearAllMocks();
	mockLookupPostcode.mockResolvedValue(GEOCODE_OK);
	mockSendEmail.mockResolvedValue({ statusCode: 200, body: undefined });
	await db.execute(sql`TRUNCATE forms, email_outbox`);
});

afterAll(async () => {
	await pool.end();
});

describe("POST /ingest", () => {
	it("stores the raw payload and returns 202", async () => {
		const response = await request(app).post("/ingest").send(personOne);
		expect(response.status).toBe(202);
		expect(response.body).toEqual({ status: "accepted" });

		const form = await getForm(personOne.session_id);
		expect(form.status).toBe("received");
		expect(form.rawPayload).toEqual(personOne);
	});

	it("does not process a redelivered form twice", async () => {
		await request(app).post("/ingest").send(personOne);
		const duplicate = await request(app).post("/ingest").send({ ...personOne, email: "changed@example.com" });
		expect(duplicate.status).toBe(200);
		expect(duplicate.body).toEqual({ status: "duplicate" });

		const stored = await db.select().from(forms);
		expect(stored).toHaveLength(1);
		expect(stored[0].rawPayload).toEqual(personOne);

		await drainPipeline();
		expect(await db.select().from(forms)).toHaveLength(1);
		expect(await db.select().from(emailOutbox)).toHaveLength(1);
	});

	it("rejects only unidentifiable payloads", async () => {
		const missingId = await request(app).post("/ingest").send({ name: "No Session" });
		expect(missingId.status).toBe(400);

		const badJson = await request(app).post("/ingest").set("Content-Type", "application/json").send("{not json");
		expect(badJson.status).toBe(400);

		// session_id is only promised to be a string
		const nonUuid = await request(app).post("/ingest").send({ ...personOne, session_id: "session-42" });
		expect(nonUuid.status).toBe(202);
	});
});

describe("pipeline", () => {
	it("transforms all three example forms", async () => {
		for (const person of [personOne, personTwo, personThree]) {
			await request(app).post("/ingest").send(person);
		}
		await drainPipeline();

		const one = await getForm(personOne.session_id);
		expect(one.status).toBe("transformed");
		expect(one.transformed).toMatchObject({
			firstName: "John",
			lastName: "Doe",
			gender: "male",
			longitude: 50.05,
			latitude: -5.05,
			addressLine1: "Stratford Village Surgery",
			postcode: "E15 4BZ",
		});
		expect((one.transformed as TransformedForm).dateOfBirth).toBe(new Date(personOne.date_of_birth).toISOString());

		const two = (await getForm(personTwo.session_id)).transformed as TransformedForm;
		expect(two.firstName).toBe("Andy");
		expect(two.lastName).toBe("James Smith-Jones");
		expect(two.gender).toBe("prefer-not-to-say");

		// person_three omits the optional fields
		const three = (await getForm(personThree.session_id)).transformed as TransformedForm;
		expect(three.phoneNumber).toBeUndefined();
		expect(three.addressLine3).toBeUndefined();

		const outbox = await db.select().from(emailOutbox);
		expect(outbox).toHaveLength(3);
		expect(outbox.every((row) => row.status === "pending")).toBe(true);
	});

	it("quarantines a drifted payload, /retry re-runs it from raw", async () => {
		const { gender: _, ...drifted } = { ...personOne, session_id: "11111111-1111-1111-1111-111111111111" };
		await request(app).post("/ingest").send(drifted);
		await drainPipeline();

		const failed = await getForm(drifted.session_id);
		expect(failed.status).toBe("failed_validation");
		expect(failed.error).toHaveProperty("issues");

		const retry = await request(app).post("/retry").send({ session_id: drifted.session_id });
		expect(retry.status).toBe(200);
		expect((await getForm(drifted.session_id)).status).toBe("received");

		// nothing changed so it fails again - proves retry re-ran from the raw payload
		await drainPipeline();
		expect((await getForm(drifted.session_id)).status).toBe("failed_validation");
	});

	it("retries geocode failures until the provider recovers", async () => {
		mockLookupPostcode.mockResolvedValueOnce(GEOCODE_DOWN).mockResolvedValueOnce(GEOCODE_DOWN);
		await request(app).post("/ingest").send(personOne);
		await drainPipeline();

		const form = await getForm(personOne.session_id);
		expect(form.status).toBe("transformed");
		expect(form.attempts).toBe(0); // reset on transition
		expect(mockLookupPostcode).toHaveBeenCalledTimes(3);
	});

	it("parks a form after 10 failed geocodes", async () => {
		mockLookupPostcode.mockResolvedValue(GEOCODE_DOWN);
		await request(app).post("/ingest").send(personOne);
		await drainPipeline();

		const parked = await getForm(personOne.session_id);
		expect(parked.status).toBe("failed_geocode");
		expect(parked.attempts).toBe(10);

		mockLookupPostcode.mockResolvedValue(GEOCODE_OK);
		await request(app).post("/retry").send({ session_id: personOne.session_id });
		await drainPipeline();
		expect((await getForm(personOne.session_id)).status).toBe("transformed");
	});

	it("fails the transform for a single-word name", async () => {
		const mononym = { ...personOne, session_id: "22222222-2222-2222-2222-222222222222", name: "Madonna" };
		await request(app).post("/ingest").send(mononym);
		await drainPipeline();

		const form = await getForm(mononym.session_id);
		expect(form.status).toBe("failed_transform");
		expect(form.error).toMatchObject({ message: expect.stringContaining("Madonna") });

		// no email for failed forms
		expect(await db.select().from(emailOutbox)).toHaveLength(0);
	});

	it("skips a form another worker has claimed", async () => {
		await request(app).post("/ingest").send(personOne);

		await db.transaction(async (tx) => {
			await tx.execute(sql`SELECT id FROM forms FOR UPDATE`);
			expect(await advanceNextForm()).toBe(false);
		});

		expect(await advanceNextForm()).toBe(true);
		expect((await getForm(personOne.session_id)).status).toBe("validated");
	});
});

describe("email outbox", () => {
	it("retries a failed send until the email goes out", async () => {
		await request(app).post("/ingest").send(personOne);
		await drainPipeline();

		mockSendEmail.mockResolvedValueOnce({ statusCode: 500, body: undefined });
		await sendNextEmail();
		let [row] = await db.select().from(emailOutbox);
		expect(row.status).toBe("pending");
		expect(row.attempts).toBe(1);
		expect(row.lastError).toContain("500");

		await sendNextEmail();
		[row] = await db.select().from(emailOutbox);
		expect(row.status).toBe("sent");
		expect(row.sentAt).not.toBeNull();
		expect(mockSendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "happyforms@bots.com" }));
	});
});

describe("POST /retry", () => {
	it("409s forms that have not failed, 404s unknown forms", async () => {
		await request(app).post("/ingest").send(personOne);
		const notFailed = await request(app).post("/retry").send({ session_id: personOne.session_id });
		expect(notFailed.status).toBe(409);

		const unknown = await request(app).post("/retry").send({ session_id: "no-such-session" });
		expect(unknown.status).toBe(404);

		const noArgs = await request(app).post("/retry").send({});
		expect(noArgs.status).toBe(400);
	});
});

describe("GET /forms/:sessionId", () => {
	it("returns status and error for a form", async () => {
		await request(app).post("/ingest").send(personOne);
		const response = await request(app).get(`/forms/${personOne.session_id}`);
		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({ sessionId: personOne.session_id, status: "received", error: null });

		const missing = await request(app).get("/forms/unknown-session");
		expect(missing.status).toBe(404);
	});
});
