CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"base_currency" text NOT NULL,
	"timezone" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "organizations_code_chk" CHECK ("organizations"."code" ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'),
	CONSTRAINT "organizations_name_chk" CHECK (length(btrim("organizations"."name")) between 1 and 200),
	CONSTRAINT "organizations_base_currency_chk" CHECK ("organizations"."base_currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "organizations_timezone_chk" CHECK (length("organizations"."timezone") between 1 and 64),
	CONSTRAINT "organizations_status_chk" CHECK ("organizations"."status" in ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "organizations_version_chk" CHECK ("organizations"."version" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_code_uq" ON "organizations" USING btree ("code");