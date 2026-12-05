-- Preserve historical paid prices; new purchases use 39k and 49k.
ALTER TABLE "VehicleViolationOrder" DROP CONSTRAINT IF EXISTS "VehicleViolationOrder_check";
ALTER TABLE "VehicleViolationOrder" DROP CONSTRAINT IF EXISTS "VehicleViolationOrder_variant_check";
ALTER TABLE "VehicleViolationOrder" DROP CONSTRAINT IF EXISTS "VehicleViolationOrder_amountToman_check";
ALTER TABLE "VehicleViolationOrder" ADD CONSTRAINT "VehicleViolationOrder_variant_check" CHECK("variant" IN ('SUMMARY','DETAIL','DRIVING_SCORE','TOLLS'));
ALTER TABLE "VehicleViolationOrder" ADD CONSTRAINT "VehicleViolationOrder_amountToman_check"
 CHECK ((("variant" IN ('SUMMARY','DRIVING_SCORE','TOLLS')) AND "amountToman" IN (39000,40000)) OR ("variant"='DETAIL' AND "amountToman" IN (49000,50000)));
