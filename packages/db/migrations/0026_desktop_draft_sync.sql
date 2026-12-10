CREATE TABLE "desktop_profiles" (
  "org_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "branch_id" uuid NOT NULL,
  "device_id" uuid NOT NULL,
  "public_key" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "revoked_at" timestamp with time zone,
  CONSTRAINT "desktop_profiles_pk" PRIMARY KEY ("org_id", "user_id", "branch_id", "device_id"),
  CONSTRAINT "desktop_profiles_key_chk" CHECK (length("public_key") = 59),
  CONSTRAINT "desktop_profiles_member_fk" FOREIGN KEY ("org_id", "user_id") REFERENCES "organization_memberships" ("org_id", "user_id") ON DELETE restrict,
  CONSTRAINT "desktop_profiles_branch_fk" FOREIGN KEY ("org_id", "branch_id") REFERENCES "branches" ("org_id", "id") ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE "desktop_command_receipts" (
  "org_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "branch_id" uuid NOT NULL,
  "device_id" uuid NOT NULL,
  "command_id" uuid NOT NULL,
  "command_hash" text NOT NULL,
  "result" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "desktop_command_receipts_pk" PRIMARY KEY ("org_id", "user_id", "branch_id", "device_id", "command_id"),
  CONSTRAINT "desktop_command_receipts_hash_chk" CHECK ("command_hash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "desktop_command_receipts_profile_fk" FOREIGN KEY ("org_id", "user_id", "branch_id", "device_id") REFERENCES "desktop_profiles" ("org_id", "user_id", "branch_id", "device_id") ON DELETE restrict
);
