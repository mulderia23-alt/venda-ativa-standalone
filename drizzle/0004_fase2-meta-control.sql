CREATE TABLE "meta_action_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"action" text NOT NULL,
	"level" text DEFAULT '' NOT NULL,
	"meta_id" text DEFAULT '' NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"before_value" text DEFAULT '' NOT NULL,
	"after_value" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "campaign_metrics" ADD COLUMN "meta_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_metrics" ADD COLUMN "meta_account_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_metrics" ADD COLUMN "effective_status" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX "meta_action_log_created_idx" ON "meta_action_log" USING btree ("created_at");