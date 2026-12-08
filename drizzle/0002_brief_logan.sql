CREATE TABLE "meta_connections" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" text DEFAULT 'meta' NOT NULL,
	"ad_account_id" text NOT NULL,
	"access_token" text DEFAULT '' NOT NULL,
	"account_name" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'conectada' NOT NULL,
	"last_sync_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "meta_connections_account_unique" ON "meta_connections" USING btree ("platform","ad_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "campaign_metrics_upsert_unique" ON "campaign_metrics" USING btree ("platform","level","account_name","campaign_name","adset_name","ad_name","date");
--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "external_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "pixel_events_name_external_unique" ON "pixel_events" USING btree ("event_name","external_id");
