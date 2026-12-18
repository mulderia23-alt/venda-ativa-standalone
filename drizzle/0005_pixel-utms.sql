ALTER TABLE "orders" ADD COLUMN "xcod" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "public_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "nickname" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "test_event_code" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "google_ic_conversion" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "google_purchase_conversion" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "tiktok_domain" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "tiktok_web_events" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "lead_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "add_to_cart_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "initiate_checkout_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "ic_rule_type" text DEFAULT 'contem_texto' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "ic_rule_text" text DEFAULT 'COMPRAR AGORA' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "keyword_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "product" text DEFAULT 'Qualquer' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "ip_mode" text DEFAULT 'ipv6_ipv4' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "checkout_domains" text DEFAULT 'pay.wiapy.com' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "pixel_ref_id" integer;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "visitor_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "event_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "url" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "utm_source" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "utm_medium" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "utm_campaign" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "utm_content" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "utm_term" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "src" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "sck" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "click_ids" jsonb;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "fbc" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "fbp" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "ip" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixel_events" ADD COLUMN "user_agent" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX "pixel_events_dedup_idx" ON "pixel_events" USING btree ("visitor_id","event_name","occurred_at");
