-- CreateEnum
CREATE TYPE "AccessStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
-- CreateTable
CREATE TABLE "access_requests" (
    "id" SERIAL NOT NULL,
    "clerk_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "requested_role" "Role" NOT NULL,
    "status" "AccessStatus" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMP(3),
    "decided_by" INTEGER,
    "result_user_id" INTEGER,
    CONSTRAINT "access_requests_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "access_requests_status_idx" ON "access_requests"("status");
-- AddForeignKey
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_result_user_id_fkey" FOREIGN KEY ("result_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Rules the database enforces on its own.
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_phone_chk" CHECK ("phone" ~ '^[0-9]{10}$');
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_email_chk" CHECK ("email" = lower("email") AND "email" LIKE '_%@_%._%');
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_role_chk" CHECK ("requested_role" <> 'ADMIN');
-- at most one waiting request per Clerk account and per email
CREATE UNIQUE INDEX "access_requests_one_pending_clerk" ON "access_requests"("clerk_id") WHERE "status" = 'PENDING';
CREATE UNIQUE INDEX "access_requests_one_pending_email" ON "access_requests"("email") WHERE "status" = 'PENDING';
