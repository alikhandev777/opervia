CREATE TABLE "platform_announcements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"severity" text DEFAULT 'INFO' NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "platform_announcements_title_chk" CHECK (length(btrim("platform_announcements"."title")) between 1 and 120),
	CONSTRAINT "platform_announcements_message_chk" CHECK (length(btrim("platform_announcements"."message")) between 1 and 1000),
	CONSTRAINT "platform_announcements_severity_chk" CHECK ("platform_announcements"."severity" in ('INFO', 'WARNING', 'CRITICAL')),
	CONSTRAINT "platform_announcements_window_chk" CHECK ("platform_announcements"."ends_at" is null or "platform_announcements"."ends_at" > "platform_announcements"."starts_at"),
	CONSTRAINT "platform_announcements_version_chk" CHECK ("platform_announcements"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "platform_settings" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"signups_enabled" boolean DEFAULT true NOT NULL,
	"support_email" text,
	"updated_by_user_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "platform_settings_singleton_chk" CHECK ("platform_settings"."singleton"),
	CONSTRAINT "platform_settings_support_email_chk" CHECK ("platform_settings"."support_email" is null or (length("platform_settings"."support_email") <= 254 and "platform_settings"."support_email" ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
	CONSTRAINT "platform_settings_version_chk" CHECK ("platform_settings"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "platform_announcements" ADD CONSTRAINT "platform_announcements_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_announcements_window_idx" ON "platform_announcements" USING btree ("active","starts_at");
--> statement-breakpoint
INSERT INTO "platform_settings" ("singleton") VALUES (true) ON CONFLICT DO NOTHING;
