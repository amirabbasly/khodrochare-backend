BEGIN;
ALTER TABLE "WalletEntry" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'TOPUP';
CREATE TABLE "WalletBankCard" ("userId" TEXT PRIMARY KEY REFERENCES "User"("id"), "cardNumber" TEXT NOT NULL, "accountName" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE "WalletWithdrawal" ("id" TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"("id"),"idempotencyKey" TEXT NOT NULL,"amountToman" INTEGER NOT NULL CHECK ("amountToman">0),"cardNumber" TEXT NOT NULL,"accountName" TEXT NOT NULL,"status" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING','PAID','REJECTED')),"bankReference" TEXT UNIQUE,"reviewNote" TEXT,"reviewedAt" TIMESTAMP(3),"reviewedBy" TEXT,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE("userId","idempotencyKey"));
CREATE INDEX "WalletWithdrawal_status_createdAt_idx" ON "WalletWithdrawal"("status","createdAt");
ALTER TABLE "WalletEntry" ADD COLUMN IF NOT EXISTS "withdrawalId" TEXT REFERENCES "WalletWithdrawal"("id");
CREATE UNIQUE INDEX "WalletEntry_withdrawalId_kind_key" ON "WalletEntry"("withdrawalId","kind");
ALTER TABLE "WalletEntry" DROP CONSTRAINT IF EXISTS "WalletEntry_one_source";
ALTER TABLE "WalletEntry" ADD CONSTRAINT "WalletEntry_one_source" CHECK(num_nonnulls("checkoutId","receiptId","paymentId","withdrawalId")=1);
ALTER TABLE "WalletEntry" DROP CONSTRAINT IF EXISTS "wallet_amount_source_valid";
ALTER TABLE "WalletEntry" ADD CONSTRAINT "wallet_amount_source_valid" CHECK (
 ("withdrawalId" IS NOT NULL AND mode='live' AND ((kind='WITHDRAWAL' AND "amountToman"<0) OR (kind='WITHDRAWAL_REFUND' AND "amountToman">0)))
 OR ("withdrawalId" IS NULL AND kind='TOPUP' AND (("paymentId" IS NOT NULL AND "amountToman"<=0 AND mode='live') OR ("paymentId" IS NULL AND "amountToman">0)))
);
COMMIT;
