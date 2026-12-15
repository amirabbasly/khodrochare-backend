BEGIN;

ALTER TABLE "HallOrder" DROP CONSTRAINT "HallOrder_status_check";
ALTER TABLE "HallOrder" ADD CONSTRAINT "HallOrder_status_check"
  CHECK (status IN ('CREATING','PENDING','VERIFIED','CANCELLED','FAILED','REVIEW_REQUIRED','WALLET_REFUNDED'));

ALTER TABLE "VehicleViolationOrder" DROP CONSTRAINT "VehicleViolationOrder_queryStatus_check";
ALTER TABLE "VehicleViolationOrder" ADD CONSTRAINT "VehicleViolationOrder_queryStatus_check"
  CHECK ("queryStatus" IN ('PENDING','QUERYING','READY','FAILED','REFUNDED'));

ALTER TABLE "WalletDebit"
  ADD COLUMN "storeOrderId" TEXT UNIQUE REFERENCES "StoreOrder"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "violationOrderId" TEXT UNIQUE REFERENCES "VehicleViolationOrder"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "reservationId" TEXT UNIQUE REFERENCES "RequestReservation"(id) ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "WalletDebit" DROP CONSTRAINT "wallet_debit_one_target";
ALTER TABLE "WalletDebit" ADD CONSTRAINT "wallet_debit_one_target"
  CHECK (num_nonnulls("paymentId","hallOrderId","goldFundingId","storeOrderId","violationOrderId","reservationId")=1);

ALTER TABLE "WalletEntry"
  ADD COLUMN "debitRefundId" TEXT UNIQUE REFERENCES "WalletDebit"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "hallOrderRefundId" TEXT UNIQUE REFERENCES "HallOrder"(id) ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
