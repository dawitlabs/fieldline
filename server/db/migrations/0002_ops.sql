CREATE TABLE "client_error" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "client_error_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"day" date NOT NULL,
	"release" text NOT NULL,
	"page" text NOT NULL,
	"message" text NOT NULL,
	"stack" text NOT NULL,
	"count" integer NOT NULL,
	"fingerprint" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_count" (
	"day" date NOT NULL,
	"event" text NOT NULL,
	"page" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "daily_count_day_event_page_pk" PRIMARY KEY("day","event","page")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "client_error_fingerprint_day_idx" ON "client_error" USING btree ("fingerprint","day");--> statement-breakpoint
CREATE INDEX "client_error_at_idx" ON "client_error" USING btree ("at");