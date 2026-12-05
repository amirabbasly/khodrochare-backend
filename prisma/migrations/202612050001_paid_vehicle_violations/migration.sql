CREATE TABLE "VehicleViolationOrder" (
 "id" TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"("id"),
 "idempotencyKey" TEXT NOT NULL,"variant" TEXT NOT NULL CHECK("variant" IN ('SUMMARY','DETAIL','DRIVING_SCORE')),
 "amountToman" INTEGER NOT NULL CHECK((("variant" IN ('SUMMARY','DRIVING_SCORE')) AND "amountToman"=39000) OR ("variant"='DETAIL' AND "amountToman"=49000)),
 "input" JSONB NOT NULL,"queryStatus" TEXT NOT NULL DEFAULT 'PENDING' CHECK("queryStatus" IN ('PENDING','QUERYING','READY','FAILED')),
 "queryStartedAt" TIMESTAMP(3),"attempts" INTEGER NOT NULL DEFAULT 0,
 "result" JSONB,"errorCode" TEXT,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE("userId","idempotencyKey")
);
CREATE INDEX "VehicleViolationOrder_userId_createdAt_idx" ON "VehicleViolationOrder"("userId","createdAt");
ALTER TABLE "GatewayCheckout" ADD COLUMN "violationOrderId" TEXT REFERENCES "VehicleViolationOrder"("id");
CREATE INDEX "GatewayCheckout_violationOrderId_status_idx" ON "GatewayCheckout"("violationOrderId","status");
ALTER TABLE "GatewayCheckout" DROP CONSTRAINT IF EXISTS "gateway_purpose";
ALTER TABLE "GatewayCheckout" ADD CONSTRAINT "gateway_purpose" CHECK(purpose IN ('REQUEST','WALLET','RESERVATION','VIOLATION'));
ALTER TABLE "GatewayCheckout" DROP CONSTRAINT IF EXISTS "gateway_target";
ALTER TABLE "GatewayCheckout" ADD CONSTRAINT "gateway_target" CHECK(
 (purpose='REQUEST' AND "paymentId" IS NOT NULL AND "reservationId" IS NULL AND "violationOrderId" IS NULL)
 OR (purpose='WALLET' AND "paymentId" IS NULL AND "reservationId" IS NULL AND "violationOrderId" IS NULL)
 OR (purpose='RESERVATION' AND "paymentId" IS NULL AND "reservationId" IS NOT NULL AND "violationOrderId" IS NULL)
 OR (purpose='VIOLATION' AND "paymentId" IS NULL AND "reservationId" IS NULL AND "violationOrderId" IS NOT NULL)
);
CREATE UNIQUE INDEX "gateway_one_pending_violation" ON "GatewayCheckout"("violationOrderId") WHERE status IN ('CREATING','PENDING');
