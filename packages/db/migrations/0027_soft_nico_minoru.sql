CREATE TABLE "mobile_push_deliveries" (
	"token" text NOT NULL,
	"event_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" text NOT NULL,
	"receipt_checked_at" timestamp with time zone,
	CONSTRAINT "mobile_push_deliveries_token_event_id_pk" PRIMARY KEY("token","event_id")
);
--> statement-breakpoint
CREATE TABLE "mobile_push_subscriptions" (
	"token" text PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mobile_push_token_chk" CHECK ("mobile_push_subscriptions"."token" ~ '^(ExponentPushToken|ExpoPushToken)[[][A-Za-z0-9_-]+[]]$')
);
--> statement-breakpoint
ALTER TABLE "mobile_push_deliveries" ADD CONSTRAINT "mobile_push_deliveries_token_mobile_push_subscriptions_token_fk" FOREIGN KEY ("token") REFERENCES "public"."mobile_push_subscriptions"("token") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobile_push_deliveries" ADD CONSTRAINT "mobile_push_deliveries_event_id_audit_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."audit_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobile_push_deliveries" ADD CONSTRAINT "mobile_push_deliveries_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobile_push_subscriptions" ADD CONSTRAINT "mobile_push_subscriptions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mobile_push_subscriptions" ADD CONSTRAINT "mobile_push_subscriptions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mobile_push_session_idx" ON "mobile_push_subscriptions" USING btree ("session_id");