ALTER TYPE "RequestStatus" ADD VALUE IF NOT EXISTS 'AWAITING_RESERVATION';
ALTER TABLE "AssistanceRequest" ADD COLUMN IF NOT EXISTS "reservationRequiredToman" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Payment" ADD COLUMN IF NOT EXISTS "reservationToman" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS "ServiceEntryFee" (
 "service" "Service" PRIMARY KEY,"amountToman" INTEGER NOT NULL CHECK ("amountToman" BETWEEN 10000 AND 100000000),
 "version" INTEGER NOT NULL DEFAULT 1,"updatedBy" TEXT,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "ServiceEntryFee" ("service","amountToman") VALUES ('REPAIR',800000) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS "RequestReservation" (
 "id" TEXT PRIMARY KEY,"requestId" TEXT NOT NULL UNIQUE REFERENCES "AssistanceRequest"("id"),
 "amountToman" INTEGER NOT NULL CHECK ("amountToman" BETWEEN 10000 AND 100000000),
 "status" TEXT NOT NULL DEFAULT 'AWAITING' CHECK ("status" IN ('AWAITING','HELD','APPLIED','REFUNDED')),
 "mode" TEXT,"verifiedAt" TIMESTAMP(3),"refundedAt" TIMESTAMP(3),"appliedAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE "GatewayCheckout" ADD COLUMN IF NOT EXISTS "reservationId" TEXT REFERENCES "RequestReservation"("id");
CREATE INDEX IF NOT EXISTS "GatewayCheckout_reservationId_status_idx" ON "GatewayCheckout"("reservationId","status");
ALTER TABLE "WalletEntry" ADD COLUMN IF NOT EXISTS "reservationRefundId" TEXT UNIQUE REFERENCES "RequestReservation"("id");
ALTER TABLE "Payment" ADD CONSTRAINT "payment_reservation_valid" CHECK ("reservationToman">=0 AND "reservationToman"<="amountToman");
ALTER TABLE "WalletEntry" DROP CONSTRAINT IF EXISTS "WalletEntry_one_source";
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_one_source" CHECK(num_nonnulls("checkoutId","receiptId","paymentId","withdrawalId","reservationRefundId")=1);
ALTER TABLE "WalletEntry" DROP CONSTRAINT IF EXISTS "wallet_amount_source_valid";
ALTER TABLE "WalletEntry" ADD CONSTRAINT "wallet_amount_source_valid" CHECK (
 ("withdrawalId" IS NOT NULL AND mode='live' AND ((kind='WITHDRAWAL' AND "amountToman"<0) OR (kind='WITHDRAWAL_REFUND' AND "amountToman">0)))
 OR (kind='TOPUP' AND "withdrawalId" IS NULL AND "reservationRefundId" IS NULL AND (("paymentId" IS NOT NULL AND "amountToman"<=0 AND mode='live') OR ("paymentId" IS NULL AND "amountToman">0)))
 OR (kind='RESERVATION_REFUND' AND "amountToman">0 AND ("reservationRefundId" IS NOT NULL OR "checkoutId" IS NOT NULL))
 OR (kind='CASH_SETTLEMENT' AND "paymentId" IS NOT NULL AND mode='live')
);
