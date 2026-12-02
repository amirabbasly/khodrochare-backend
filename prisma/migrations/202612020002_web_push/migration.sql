CREATE TABLE "PushSubscription" (
 "id" TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
 "sessionHash" TEXT NOT NULL,"endpointHash" TEXT NOT NULL UNIQUE,"endpoint" TEXT NOT NULL,
 "p256dh" TEXT NOT NULL,"auth" TEXT NOT NULL,"appOrigin" TEXT NOT NULL,"available" BOOLEAN NOT NULL DEFAULT FALSE,"hasOffers" BOOLEAN,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");
CREATE TABLE "PushNotice" (
 "id" TEXT PRIMARY KEY,"userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
 "eventKey" TEXT NOT NULL,"requestId" TEXT,"kind" TEXT NOT NULL,"title" TEXT NOT NULL,"body" TEXT NOT NULL,"url" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"readAt" TIMESTAMP(3),UNIQUE("userId","eventKey")
);
CREATE INDEX "PushNotice_userId_createdAt_idx" ON "PushNotice"("userId","createdAt");
CREATE TABLE "PushDelivery" (
 "id" TEXT PRIMARY KEY,"noticeId" TEXT NOT NULL REFERENCES "PushNotice"("id") ON DELETE CASCADE,
 "subscriptionId" TEXT NOT NULL REFERENCES "PushSubscription"("id") ON DELETE CASCADE,
 "status" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING','SENDING','SENT','FAILED')),
 "attempts" INTEGER NOT NULL DEFAULT 0,"nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"deliveredAt" TIMESTAMP(3),
 UNIQUE("noticeId","subscriptionId")
);
CREATE INDEX "PushDelivery_status_nextAttemptAt_idx" ON "PushDelivery"("status","nextAttemptAt");
