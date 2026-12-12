CREATE TABLE "StoreProduct" (
  "id" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "sku" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "brand" TEXT NOT NULL DEFAULT '',
  "description" TEXT NOT NULL,
  "priceToman" INTEGER NOT NULL,
  "stock" INTEGER NOT NULL DEFAULT 0,
  "imageKey" TEXT,
  "specifications" JSONB NOT NULL DEFAULT '{}',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StoreProduct_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StoreProduct_category_check" CHECK ("category" IN ('oil-motor','battery','consumables')),
  CONSTRAINT "StoreProduct_priceToman_check" CHECK ("priceToman" > 0),
  CONSTRAINT "StoreProduct_stock_check" CHECK ("stock" >= 0)
);
CREATE UNIQUE INDEX "StoreProduct_slug_key" ON "StoreProduct"("slug");
CREATE UNIQUE INDEX "StoreProduct_sku_key" ON "StoreProduct"("sku");
CREATE INDEX "StoreProduct_active_category_createdAt_idx" ON "StoreProduct"("active","category","createdAt");

CREATE TABLE "StoreOrder" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
  "paymentMode" TEXT,
  "items" JSONB NOT NULL,
  "totalToman" INTEGER NOT NULL,
  "recipientName" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "province" TEXT NOT NULL,
  "city" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "postalCode" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "reserveUntil" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "paidAt" TIMESTAMP(3),
  "shippedAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  CONSTRAINT "StoreOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "StoreOrder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "StoreOrder_totalToman_check" CHECK ("totalToman" > 0),
  CONSTRAINT "StoreOrder_status_check" CHECK ("status" IN ('PENDING_PAYMENT','PAID','TEST_PAID','PROCESSING','SHIPPED','DELIVERED','CANCELLED','PAYMENT_REVIEW'))
);
CREATE UNIQUE INDEX "StoreOrder_userId_idempotencyKey_key" ON "StoreOrder"("userId","idempotencyKey");
CREATE INDEX "StoreOrder_userId_createdAt_idx" ON "StoreOrder"("userId","createdAt");
CREATE INDEX "StoreOrder_status_createdAt_idx" ON "StoreOrder"("status","createdAt");

ALTER TABLE "GatewayCheckout" ADD COLUMN "storeOrderId" TEXT;
ALTER TABLE "GatewayCheckout" ADD CONSTRAINT "GatewayCheckout_storeOrderId_fkey" FOREIGN KEY ("storeOrderId") REFERENCES "StoreOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "GatewayCheckout_storeOrderId_status_idx" ON "GatewayCheckout"("storeOrderId","status");
