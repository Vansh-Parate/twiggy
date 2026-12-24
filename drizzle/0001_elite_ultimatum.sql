ALTER TABLE "confirmations" ADD COLUMN "cart_hash" text NOT NULL DEFAULT '';
ALTER TABLE "confirmations" ALTER COLUMN "cart_hash" DROP DEFAULT;
