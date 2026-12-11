-- Some imported drivers have no mobile number on the source sheet. The phone is now optional; when present the
-- existing CHECK (exactly 10 digits) still applies (a NULL passes a CHECK).
ALTER TABLE "drivers" ALTER COLUMN "phone" DROP NOT NULL;

-- Alert sent to the site supervisor when a driver profile is incomplete (e.g. no contact number).
ALTER TYPE "NotificationKind" ADD VALUE 'INCOMPLETE_PROFILE';
