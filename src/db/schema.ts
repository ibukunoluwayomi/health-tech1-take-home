import { sql } from "drizzle-orm";
import { doublePrecision, index, integer, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const formStatus = pgEnum("form_status", [
	"received",
	"validated",
	"geocoded",
	"transformed", // ready for FORM-BOT
	"failed_validation", // needs a code fix, then POST /retry
	"failed_transform", // needs a code fix, then POST /retry
	"failed_geocode", // transient retries exhausted; POST /retry to try again
]);

export const emailStatus = pgEnum("email_status", ["pending", "sent"]);

export const forms = pgTable(
	"forms",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		sessionId: text("session_id").notNull().unique(),
		applicationReference: text("application_reference"),
		rawPayload: jsonb("raw_payload").notNull(),
		longitude: doublePrecision("longitude"),
		latitude: doublePrecision("latitude"),
		transformed: jsonb("transformed"),
		status: formStatus("status").notNull().default("received"),
		error: jsonb("error"),
		// attempts in the current stage, reset on every transition
		attempts: integer("attempts").notNull().default(0),
		dueAt: timestamp("due_at", { withTimezone: true }).notNull().defaultNow(),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => new Date()),
	},
	// indexes
	(table) => [
		index("forms_application_reference_idx").on(table.applicationReference),
		index("forms_claim_idx")
			.on(table.dueAt)
			.where(sql`${table.status} IN ('received', 'validated', 'geocoded')`),
	],
);

export const emailOutbox = pgTable(
	"email_outbox",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// one row per form, sends are at-least-once
		formId: uuid("form_id")
			.notNull()
			.unique()
			.references(() => forms.id),
		status: emailStatus("status").notNull().default("pending"),
		attempts: integer("attempts").notNull().default(0),
		dueAt: timestamp("due_at", { withTimezone: true }).notNull().defaultNow(),
		lastError: text("last_error"),
		createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		sentAt: timestamp("sent_at", { withTimezone: true }),
	},
	(table) => [
		index("email_outbox_status_due_at_idx").on(table.status, table.dueAt)
	],
);
