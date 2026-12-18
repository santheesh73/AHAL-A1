CREATE TABLE "calibration_runs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"scope" text NOT NULL,
	"repo_key" text,
	"intercept" double precision NOT NULL,
	"terms" jsonb NOT NULL,
	"ece" double precision,
	"ece_interval" jsonb,
	"reliability" jsonb NOT NULL,
	"fit_n" integer NOT NULL,
	"held_out_n" integer NOT NULL,
	"positives" integer NOT NULL,
	"calibrated" boolean NOT NULL,
	"active" boolean DEFAULT false NOT NULL,
	"input_digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "calibration_runs_version_idx" ON "calibration_runs" USING btree ("version");--> statement-breakpoint
CREATE UNIQUE INDEX "calibration_runs_active_idx" ON "calibration_runs" USING btree ("scope",coalesce("repo_key", '')) WHERE "calibration_runs"."active";