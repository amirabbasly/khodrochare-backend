-- Add the operator-created payment link as a valid, exclusive gateway target.
ALTER TABLE "GatewayCheckout" DROP CONSTRAINT IF EXISTS "gateway_purpose";
ALTER TABLE "GatewayCheckout" ADD CONSTRAINT "gateway_purpose"
  CHECK (purpose IN ('REQUEST','WALLET','RESERVATION','VIOLATION','STORE','OPERATOR_LINK'));

ALTER TABLE "GatewayCheckout" DROP CONSTRAINT IF EXISTS "gateway_target";
ALTER TABLE "GatewayCheckout" ADD CONSTRAINT "gateway_target" CHECK (
  (purpose='REQUEST' AND "paymentId" IS NOT NULL AND "reservationId" IS NULL AND "violationOrderId" IS NULL AND "storeOrderId" IS NULL AND "operatorPaymentLinkId" IS NULL)
  OR (purpose='WALLET' AND "paymentId" IS NULL AND "reservationId" IS NULL AND "violationOrderId" IS NULL AND "storeOrderId" IS NULL AND "operatorPaymentLinkId" IS NULL)
  OR (purpose='RESERVATION' AND "paymentId" IS NULL AND "reservationId" IS NOT NULL AND "violationOrderId" IS NULL AND "storeOrderId" IS NULL AND "operatorPaymentLinkId" IS NULL)
  OR (purpose='VIOLATION' AND "paymentId" IS NULL AND "reservationId" IS NULL AND "violationOrderId" IS NOT NULL AND "storeOrderId" IS NULL AND "operatorPaymentLinkId" IS NULL)
  OR (purpose='STORE' AND "paymentId" IS NULL AND "reservationId" IS NULL AND "violationOrderId" IS NULL AND "storeOrderId" IS NOT NULL AND "operatorPaymentLinkId" IS NULL)
  OR (purpose='OPERATOR_LINK' AND "paymentId" IS NULL AND "reservationId" IS NULL AND "violationOrderId" IS NULL AND "storeOrderId" IS NULL AND "operatorPaymentLinkId" IS NOT NULL)
);
