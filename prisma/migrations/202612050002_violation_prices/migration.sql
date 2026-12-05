-- Preserve historical purchases while allowing the new inquiry prices.
ALTER TABLE "VehicleViolationOrder" DROP CONSTRAINT "VehicleViolationOrder_check";
ALTER TABLE "VehicleViolationOrder" ADD CONSTRAINT "VehicleViolationOrder_check"
 CHECK (("variant"='SUMMARY' AND "amountToman" IN (39000,40000)) OR ("variant"='DETAIL' AND "amountToman" IN (49000,50000)));
