ALTER TABLE "GatewayCheckout" ADD COLUMN "operatorPaymentLinkId" TEXT;
CREATE TABLE "OperatorPaymentLink" (
  "id" TEXT NOT NULL,
  "driverId" TEXT NOT NULL,
  "amountToman" INTEGER NOT NULL,
  "note" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdById" TEXT NOT NULL,
  "createdByName" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "paidAt" TIMESTAMP(3),
  CONSTRAINT "OperatorPaymentLink_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OperatorPaymentLink_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "GatewayCheckout_operatorPaymentLinkId_key" ON "GatewayCheckout"("operatorPaymentLinkId");
CREATE INDEX "GatewayCheckout_operatorPaymentLinkId_status_idx" ON "GatewayCheckout"("operatorPaymentLinkId", "status");
CREATE INDEX "OperatorPaymentLink_driverId_createdAt_idx" ON "OperatorPaymentLink"("driverId", "createdAt");
CREATE INDEX "OperatorPaymentLink_status_expiresAt_idx" ON "OperatorPaymentLink"("status", "expiresAt");
ALTER TABLE "GatewayCheckout" ADD CONSTRAINT "GatewayCheckout_operatorPaymentLinkId_fkey" FOREIGN KEY ("operatorPaymentLinkId") REFERENCES "OperatorPaymentLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;
