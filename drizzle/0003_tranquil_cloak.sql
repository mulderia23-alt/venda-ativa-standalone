ALTER TABLE "meta_connections" ALTER COLUMN "ad_account_id" SET DEFAULT '';--> statement-breakpoint
ALTER TABLE "ad_accounts" ADD COLUMN "source" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_accounts" ADD COLUMN "enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_accounts" ADD COLUMN "meta_status" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "meta_connections" ADD COLUMN "facebook_user_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "meta_connections" ADD COLUMN "profile_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "meta_connections" ADD COLUMN "token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meta_connections" ADD COLUMN "auth_type" text DEFAULT 'manual' NOT NULL;