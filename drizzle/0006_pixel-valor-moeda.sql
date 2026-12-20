ALTER TABLE "pixels" ADD COLUMN "value_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "currency" text DEFAULT 'BRL' NOT NULL;--> statement-breakpoint
ALTER TABLE "pixels" ADD COLUMN "content_name" text DEFAULT '' NOT NULL;
