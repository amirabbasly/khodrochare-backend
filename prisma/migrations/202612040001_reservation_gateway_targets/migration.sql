-- Existing production databases still have the original REQUEST/WALLET checks.
-- Extend them without removing ownership, target or positive-amount protections.
ALTER TABLE "GatewayCheckout" DROP CONSTRAINT IF EXISTS "gateway_purpose";
ALTER TABLE "GatewayCheckout" ADD CONSTRAINT "gateway_purpose"
 CHECK (purpose IN ('REQUEST','WALLET','RESERVATION'));
ALTER TABLE "GatewayCheckout" DROP CONSTRAINT IF EXISTS "gateway_target";
ALTER TABLE "GatewayCheckout" ADD CONSTRAINT "gateway_target" CHECK (
 (purpose='REQUEST' AND "paymentId" IS NOT NULL AND "reservationId" IS NULL)
 OR (purpose='WALLET' AND "paymentId" IS NULL AND "reservationId" IS NULL)
 OR (purpose='RESERVATION' AND "paymentId" IS NULL AND "reservationId" IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS "gateway_one_pending_reservation"
 ON "GatewayCheckout"("reservationId") WHERE status IN ('CREATING','PENDING');
