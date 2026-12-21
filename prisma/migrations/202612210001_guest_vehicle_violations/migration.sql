CREATE TABLE "GuestVehicleViolationOrder" (
  "id" TEXT PRIMARY KEY,
  "idempotencyKey" TEXT NOT NULL UNIQUE,
  "accessTokenHash" TEXT NOT NULL,
  "accessExpiresAt" TIMESTAMP(3) NOT NULL,
  "variant" TEXT NOT NULL CHECK ("variant" IN ('SUMMARY','DETAIL')),
  "amountToman" INTEGER NOT NULL CHECK (("variant"='SUMMARY' AND "amountToman"=39000) OR ("variant"='DETAIL' AND "amountToman"=49000)),
  "input" JSONB NOT NULL,
  "mode" TEXT NOT NULL,
  "merchantHash" TEXT NOT NULL,
  "authority" TEXT UNIQUE,
  "refId" TEXT,
  "paymentStatus" TEXT NOT NULL DEFAULT 'CREATING' CHECK ("paymentStatus" IN ('CREATING','PENDING','VERIFIED','CANCELLED','FAILED','REFUND_REQUIRED')),
  "queryStatus" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("queryStatus" IN ('PENDING','QUERYING','READY','FAILED')),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "queryStartedAt" TIMESTAMP(3),
  "result" JSONB,
  "errorCode" TEXT,
  "paidAt" TIMESTAMP(3),
  "claimedById" TEXT REFERENCES "User"("id") ON DELETE SET NULL,
  "claimedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "GuestVehicleViolationOrder_accessExpiresAt_paymentStatus_idx" ON "GuestVehicleViolationOrder"("accessExpiresAt","paymentStatus");
CREATE INDEX "GuestVehicleViolationOrder_claimedById_createdAt_idx" ON "GuestVehicleViolationOrder"("claimedById","createdAt");
