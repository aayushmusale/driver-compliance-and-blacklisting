-- A concern starts with the cluster's Senior Manager (level 1). Every 48 hours without action it moves up:
-- 1 Senior Manager -> 2 DGM -> 3 Admin -> 4 Super Admin (+ an email to the VP). `level` is the highest level it has reached.
ALTER TABLE "concerns" ADD COLUMN "level" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "concerns" ADD COLUMN "level_since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "concerns" ADD CONSTRAINT "concerns_level_chk" CHECK ("level" BETWEEN 1 AND 4);

-- Concerns that already exist: open ones restart their 48 hours now; a cluster with no Senior Manager starts at the DGM;
-- closed ones keep the level of whoever closed them, so that person still sees them.
UPDATE "concerns" c SET "level" = 2
  WHERE c."status" = 'OPEN' AND NOT EXISTS (SELECT 1 FROM "users" u JOIN "sites" s ON s."cluster_id" = u."cluster_id" WHERE u."role" = 'SENIOR_MANAGER' AND s."id" = c."site_id");
UPDATE "concerns" c SET "level" = CASE u."role"::text WHEN 'DGM' THEN 2 WHEN 'ADMIN' THEN 3 ELSE c."level" END
  FROM "users" u WHERE u."id" = c."resolved_by";

-- Every step up is written down, with the note about who did not act.
CREATE TABLE "concern_escalations" (
    "id" SERIAL NOT NULL,
    "concern_id" INTEGER NOT NULL,
    "level" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "note" TEXT NOT NULL,
    CONSTRAINT "concern_escalations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "concern_escalations_concern_id_idx" ON "concern_escalations"("concern_id");
ALTER TABLE "concern_escalations" ADD CONSTRAINT "concern_escalations_concern_id_fkey" FOREIGN KEY ("concern_id") REFERENCES "concerns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Nobody can ask for the top roles through an access request.
ALTER TABLE "access_requests" DROP CONSTRAINT "access_requests_role_chk";
ALTER TABLE "access_requests" ADD CONSTRAINT "access_requests_role_chk" CHECK ("requested_role" NOT IN ('ADMIN', 'SUPER_ADMIN'));
