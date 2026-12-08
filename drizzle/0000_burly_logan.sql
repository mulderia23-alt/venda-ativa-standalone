CREATE TABLE "ad_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"name" text NOT NULL,
	"account_id" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'conectada' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "campaign_metrics" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"level" text NOT NULL,
	"account_name" text DEFAULT '' NOT NULL,
	"campaign_name" text DEFAULT '' NOT NULL,
	"adset_name" text DEFAULT '' NOT NULL,
	"ad_name" text DEFAULT '' NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'ativo' NOT NULL,
	"spend_cents" integer DEFAULT 0 NOT NULL,
	"budget_cents" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"initiate_checkout" integer DEFAULT 0 NOT NULL,
	"utm_campaign" text DEFAULT '' NOT NULL,
	"utm_medium" text DEFAULT '' NOT NULL,
	"utm_source" text DEFAULT '' NOT NULL,
	"utm_content" text DEFAULT '' NOT NULL,
	"utm_term" text DEFAULT '' NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dashboards" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"revenue_type" text DEFAULT 'liquido' NOT NULL,
	"timezone" text DEFAULT 'America/Sao_Paulo' NOT NULL,
	"currency" text DEFAULT 'BRL' NOT NULL,
	"count_interest" boolean DEFAULT false NOT NULL,
	"count_shipping" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "goals" (
	"id" serial PRIMARY KEY NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"type" text DEFAULT 'liquido' NOT NULL,
	"target_cents" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"sales_approved" boolean DEFAULT true NOT NULL,
	"sales_pending" boolean DEFAULT true NOT NULL,
	"report_times" text DEFAULT '08:00,12:00,18:00,23:00' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"external_id" text,
	"status" text DEFAULT 'pendente' NOT NULL,
	"product" text NOT NULL,
	"payment_type" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"gateway_fee_cents" integer DEFAULT 0 NOT NULL,
	"partner_fee_cents" integer DEFAULT 0 NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"customer_name" text DEFAULT '' NOT NULL,
	"customer_phone" text DEFAULT '' NOT NULL,
	"customer_document" text DEFAULT '' NOT NULL,
	"checkout_id" text DEFAULT '' NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"utm_source" text DEFAULT '' NOT NULL,
	"utm_medium" text DEFAULT '' NOT NULL,
	"utm_campaign" text DEFAULT '' NOT NULL,
	"utm_content" text DEFAULT '' NOT NULL,
	"utm_term" text DEFAULT '' NOT NULL,
	"src" text DEFAULT '' NOT NULL,
	"sck" text DEFAULT '' NOT NULL,
	"fbc" text DEFAULT '' NOT NULL,
	"fbp" text DEFAULT '' NOT NULL,
	"ip" text DEFAULT '' NOT NULL,
	"user_agent" text DEFAULT '' NOT NULL,
	"raw_payload" jsonb,
	"is_demo" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_fees" (
	"id" serial PRIMARY KEY NOT NULL,
	"payment_type" text NOT NULL,
	"pct" real DEFAULT 0 NOT NULL,
	"basis" text DEFAULT 'faturamento' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pixel_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_name" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pixels" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"name" text NOT NULL,
	"pixel_id" text DEFAULT '' NOT NULL,
	"purchase_trigger" text DEFAULT 'aprovadas' NOT NULL,
	"value_mode" text DEFAULT 'total' NOT NULL,
	"checkout_event" text DEFAULT 'botao_pagina' NOT NULL,
	"access_token" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_costs" (
	"id" serial PRIMARY KEY NOT NULL,
	"product" text NOT NULL,
	"cost_cents" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profile" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"email" text DEFAULT '' NOT NULL,
	"plan" text DEFAULT 'Profissional' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"product" text DEFAULT '' NOT NULL,
	"platform" text DEFAULT 'meta' NOT NULL,
	"target_type" text DEFAULT 'campaign' NOT NULL,
	"name_filter" text DEFAULT '' NOT NULL,
	"action" text NOT NULL,
	"action_value_cents" integer DEFAULT 0 NOT NULL,
	"metric" text DEFAULT 'cpa' NOT NULL,
	"operator" text DEFAULT '>' NOT NULL,
	"threshold" real DEFAULT 0 NOT NULL,
	"period_days" integer DEFAULT 7 NOT NULL,
	"frequency_minutes" integer DEFAULT 15 NOT NULL,
	"daily_limit" integer DEFAULT 10 NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tax_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"sales_tax_pct" real DEFAULT 6 NOT NULL,
	"ad_spend_tax_pct" real DEFAULT 0 NOT NULL,
	"extra_tax_pct" real DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"webhook_id" integer,
	"platform" text DEFAULT 'wiapy' NOT NULL,
	"event_label" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"raw_payload" jsonb,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" serial PRIMARY KEY NOT NULL,
	"platform" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'ativo' NOT NULL,
	"token" text DEFAULT '' NOT NULL,
	"last_event_at" timestamp with time zone,
	"last_event_label" text DEFAULT '' NOT NULL,
	"last_event_status" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE INDEX "campaign_metrics_platform_date_idx" ON "campaign_metrics" USING btree ("platform","date");--> statement-breakpoint
CREATE INDEX "expenses_date_idx" ON "expenses" USING btree ("date");--> statement-breakpoint
CREATE INDEX "goals_date_idx" ON "goals" USING btree ("date");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_external_id_unique" ON "orders" USING btree ("external_id");--> statement-breakpoint
CREATE INDEX "orders_date_idx" ON "orders" USING btree ("date");--> statement-breakpoint
CREATE INDEX "orders_status_idx" ON "orders" USING btree ("status");--> statement-breakpoint
CREATE INDEX "pixel_events_occurred_idx" ON "pixel_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "webhook_events_received_idx" ON "webhook_events" USING btree ("received_at");