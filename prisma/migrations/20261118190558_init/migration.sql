-- CreateEnum
CREATE TYPE "Role" AS ENUM ('SUPERVISOR', 'SENIOR_MANAGER', 'DGM');

-- CreateEnum
CREATE TYPE "Source" AS ENUM ('IMPORT', 'MANUAL');

-- CreateEnum
CREATE TYPE "LicenseStatus" AS ENUM ('PENDING', 'VERIFIED');

-- CreateEnum
CREATE TYPE "BlacklistAction" AS ENUM ('BLACKLIST', 'UNBLOCK');

-- CreateEnum
CREATE TYPE "ConcernStatus" AS ENUM ('OPEN', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('EXPIRED', 'EXPIRING', 'BLACKLIST', 'UNBLOCK', 'CONCERN', 'CONCERN_UPDATE');

-- CreateTable
CREATE TABLE "clusters" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "clusters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sites" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "cluster_id" INTEGER,

    CONSTRAINT "sites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "site_id" INTEGER,
    "cluster_id" INTEGER,
    "dashboard_access" BOOLEAN NOT NULL DEFAULT true,
    "external_auth_id" TEXT,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drivers" (
    "id" SERIAL NOT NULL,
    "driver_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "birth_date" DATE,
    "blacklisted" BOOLEAN NOT NULL DEFAULT false,
    "source" "Source" NOT NULL DEFAULT 'MANUAL',
    "import_batch" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "drivers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assignments" (
    "id" SERIAL NOT NULL,
    "driver_id" INTEGER NOT NULL,
    "site_id" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "from_date" DATE NOT NULL,
    "to_date" DATE,
    "added_by" INTEGER,
    "released_by" INTEGER,

    CONSTRAINT "assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "licenses" (
    "id" SERIAL NOT NULL,
    "driver_id" INTEGER NOT NULL,
    "number" TEXT NOT NULL,
    "expiry" DATE NOT NULL,
    "status" "LicenseStatus" NOT NULL DEFAULT 'PENDING',
    "added_by" INTEGER,
    "verified_by" INTEGER,
    "verified_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "licenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "license_documents" (
    "id" SERIAL NOT NULL,
    "license_id" INTEGER NOT NULL,
    "s3_key" TEXT,
    "file_name" TEXT,
    "ocr_raw" JSONB,
    "ocr_confidence" DOUBLE PRECISION,
    "uploaded_by" INTEGER,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "license_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blacklist_events" (
    "id" SERIAL NOT NULL,
    "driver_id" INTEGER NOT NULL,
    "action" "BlacklistAction" NOT NULL,
    "remark" TEXT NOT NULL,
    "by_user" INTEGER NOT NULL,
    "role" "Role" NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blacklist_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "concerns" (
    "id" SERIAL NOT NULL,
    "driver_id" INTEGER NOT NULL,
    "site_id" INTEGER NOT NULL,
    "raised_by" INTEGER NOT NULL,
    "routed_to" INTEGER,
    "text" TEXT NOT NULL,
    "status" "ConcernStatus" NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "resolved_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "concerns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "message" TEXT NOT NULL,
    "driver_id" INTEGER,
    "dedupe_key" TEXT,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit" (
    "id" SERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_id" INTEGER,
    "action" TEXT NOT NULL,
    "driver_id" INTEGER,
    "detail" TEXT,

    CONSTRAINT "audit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sites_name_key" ON "sites"("name");

-- CreateIndex
CREATE UNIQUE INDEX "users_external_auth_id_key" ON "users"("external_auth_id");

-- CreateIndex
CREATE UNIQUE INDEX "drivers_driver_code_key" ON "drivers"("driver_code");

-- CreateIndex
CREATE INDEX "drivers_import_batch_idx" ON "drivers"("import_batch");

-- CreateIndex
CREATE INDEX "assignments_site_id_active_idx" ON "assignments"("site_id", "active");

-- CreateIndex
CREATE UNIQUE INDEX "licenses_driver_id_key" ON "licenses"("driver_id");

-- CreateIndex
CREATE UNIQUE INDEX "licenses_number_key" ON "licenses"("number");

-- CreateIndex
CREATE INDEX "licenses_expiry_idx" ON "licenses"("expiry");

-- CreateIndex
CREATE INDEX "license_documents_license_id_idx" ON "license_documents"("license_id");

-- CreateIndex
CREATE INDEX "blacklist_events_driver_id_at_idx" ON "blacklist_events"("driver_id", "at");

-- CreateIndex
CREATE INDEX "concerns_status_site_id_idx" ON "concerns"("status", "site_id");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_dedupe_key_key" ON "notifications"("dedupe_key");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_idx" ON "notifications"("user_id", "read");

-- CreateIndex
CREATE INDEX "audit_driver_id_idx" ON "audit"("driver_id");

-- CreateIndex
CREATE INDEX "audit_at_idx" ON "audit"("at");

-- AddForeignKey
ALTER TABLE "sites" ADD CONSTRAINT "sites_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "clusters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "clusters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "license_documents" ADD CONSTRAINT "license_documents_license_id_fkey" FOREIGN KEY ("license_id") REFERENCES "licenses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blacklist_events" ADD CONSTRAINT "blacklist_events_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blacklist_events" ADD CONSTRAINT "blacklist_events_by_user_fkey" FOREIGN KEY ("by_user") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concerns" ADD CONSTRAINT "concerns_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concerns" ADD CONSTRAINT "concerns_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concerns" ADD CONSTRAINT "concerns_raised_by_fkey" FOREIGN KEY ("raised_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concerns" ADD CONSTRAINT "concerns_routed_to_fkey" FOREIGN KEY ("routed_to") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit" ADD CONSTRAINT "audit_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Rules Prisma cannot express. Enforced by the database itself, so they hold
-- even for imports, scripts or app bugs.
-- ---------------------------------------------------------------------------

-- A driver is active at only one site at a time.
CREATE UNIQUE INDEX "one_active_site" ON "assignments" ("driver_id") WHERE "active";

-- Assignment dates make sense; an active stay has no end date.
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_dates_chk"
  CHECK (("to_date" IS NULL OR "to_date" >= "from_date") AND (NOT "active" OR "to_date" IS NULL));

-- Contact number: exactly 10 digits.
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_phone_chk" CHECK ("phone" ~ '^[0-9]{10}$');

-- License number: normalized (upper-case), exactly 15 alphanumeric characters,
-- with at least one letter and at least one digit.
ALTER TABLE "licenses" ADD CONSTRAINT "licenses_number_chk"
  CHECK ("number" ~ '^[A-Z0-9]{15}$' AND "number" ~ '[A-Z]' AND "number" ~ '[0-9]');

-- Blacklist history must always carry a remark.
ALTER TABLE "blacklist_events" ADD CONSTRAINT "blacklist_events_remark_chk" CHECK (length(btrim("remark")) > 0);
