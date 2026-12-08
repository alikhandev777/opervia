CREATE TABLE "organization_branding" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"style" text DEFAULT 'classic' NOT NULL,
	"logo_png" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "org_branding_style_chk" CHECK ("organization_branding"."style" in ('classic', 'maritime', 'woodland')),
	CONSTRAINT "org_branding_logo_chk" CHECK (length("organization_branding"."logo_png") between 1 and 349528),
	CONSTRAINT "org_branding_version_chk" CHECK ("organization_branding"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "organization_branding" ADD CONSTRAINT "organization_branding_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;