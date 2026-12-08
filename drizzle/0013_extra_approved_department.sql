ALTER TABLE "shifts" ADD COLUMN "extra_approved" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "timekeeping_records" ADD COLUMN "external_department" text;--> statement-breakpoint
-- Shifts added outside the budget were approved in full.
UPDATE "shifts" SET "extra_approved" = "required_count" WHERE "source" = 'manual';
