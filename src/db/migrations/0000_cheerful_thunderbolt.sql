CREATE TYPE "public"."email_status" AS ENUM('pending', 'sent');--> statement-breakpoint
CREATE TYPE "public"."form_status" AS ENUM('received', 'validated', 'geocoded', 'transformed', 'failed_validation', 'failed_transform', 'failed_geocode');--> statement-breakpoint
CREATE TABLE "email_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"form_id" uuid NOT NULL,
	"status" "email_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "email_outbox_form_id_unique" UNIQUE("form_id")
);
--> statement-breakpoint
CREATE TABLE "forms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" text NOT NULL,
	"application_reference" text,
	"raw_payload" jsonb NOT NULL,
	"longitude" double precision,
	"latitude" double precision,
	"transformed" jsonb,
	"status" "form_status" DEFAULT 'received' NOT NULL,
	"error" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forms_session_id_unique" UNIQUE("session_id")
);
--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_form_id_forms_id_fk" FOREIGN KEY ("form_id") REFERENCES "public"."forms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_outbox_status_due_at_idx" ON "email_outbox" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "forms_application_reference_idx" ON "forms" USING btree ("application_reference");--> statement-breakpoint
CREATE INDEX "forms_claim_idx" ON "forms" USING btree ("due_at") WHERE "forms"."status" IN ('received', 'validated', 'geocoded');