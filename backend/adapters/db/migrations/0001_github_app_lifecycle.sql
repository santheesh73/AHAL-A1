ALTER TABLE "installations" ADD COLUMN "deletion_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "installations" ADD COLUMN "suspended_at" timestamp with time zone;