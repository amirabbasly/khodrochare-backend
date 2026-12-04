ALTER TABLE "AssistanceRequest"
 ADD COLUMN "resolutionOutcome" TEXT,
 ADD COLUMN "resolutionNote" TEXT,
 ADD COLUMN "resolvedBy" TEXT,
 ADD COLUMN "resolvedAt" TIMESTAMP(3);
ALTER TABLE "AssistanceRequest" ADD CONSTRAINT "request_resolution_outcome"
 CHECK ("resolutionOutcome" IS NULL OR "resolutionOutcome" IN ('CASH_PAID','NO_AGREEMENT'));
