CREATE TYPE "public"."token_kind" AS ENUM('session', 'mcp');--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auth_tokens" ADD COLUMN "kind" "token_kind" DEFAULT 'mcp' NOT NULL;