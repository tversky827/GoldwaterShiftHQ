ALTER TABLE "report_subscriptions" ALTER COLUMN "weekday" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD COLUMN "frequency" text DEFAULT 'weekly' NOT NULL;--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD COLUMN "day_of_month" integer;--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD COLUMN "range" text DEFAULT 'last_week' NOT NULL;--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD COLUMN "range_days" integer;--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD COLUMN "recipients" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD CONSTRAINT "report_subscriptions_dom_ck" CHECK ("report_subscriptions"."day_of_month" between 1 and 28);--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD CONSTRAINT "report_subscriptions_frequency_ck" CHECK ("report_subscriptions"."frequency" in ('daily', 'weekly', 'monthly'));--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD CONSTRAINT "report_subscriptions_range_days_ck" CHECK ("report_subscriptions"."range_days" between 1 and 62);--> statement-breakpoint
-- Existing schedules (Hours by day, weekly) went to the person who set them up.
UPDATE "report_subscriptions" s SET "recipients" = jsonb_build_array(u."email") FROM "users" u WHERE u."id" = s."user_id" AND s."recipients" = '[]'::jsonb;
