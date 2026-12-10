CREATE TABLE "lifecycle_runs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"ok" boolean NOT NULL,
	"counts" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "installations" ADD COLUMN "purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "installations" ADD COLUMN "purge_counts" jsonb;--> statement-breakpoint
CREATE INDEX "lifecycle_runs_kind_finished_idx" ON "lifecycle_runs" USING btree ("kind","finished_at");