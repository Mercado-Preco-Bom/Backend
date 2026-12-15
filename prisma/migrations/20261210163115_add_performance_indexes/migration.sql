-- CreateIndex
CREATE INDEX "Delivery_driverId_status_createdAt_idx" ON "Delivery"("driverId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Delivery_status_createdAt_idx" ON "Delivery"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Delivery_createdAt_idx" ON "Delivery"("createdAt");

-- CreateIndex
CREATE INDEX "Delivery_finishedAt_idx" ON "Delivery"("finishedAt");

-- CreateIndex
CREATE INDEX "Delivery_tripId_idx" ON "Delivery"("tripId");

-- CreateIndex
CREATE INDEX "DriverTrip_driverId_returnedAt_idx" ON "DriverTrip"("driverId", "returnedAt");

-- CreateIndex
CREATE INDEX "DriverTrip_leftAt_idx" ON "DriverTrip"("leftAt");

-- CreateIndex
CREATE INDEX "User_role_idx" ON "User"("role");
