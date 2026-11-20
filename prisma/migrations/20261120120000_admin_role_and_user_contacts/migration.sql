-- New top role (the "super admin" is simply called ADMIN).
ALTER TYPE "Role" ADD VALUE 'ADMIN';

-- Sign-in identity used to link a Clerk account to a user row.
ALTER TABLE "users" ADD COLUMN "phone" TEXT;
ALTER TABLE "users" ADD COLUMN "email" TEXT;
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
ALTER TABLE "users" ADD CONSTRAINT "users_phone_chk" CHECK ("phone" ~ '^[0-9]{10}$');
ALTER TABLE "users" ADD CONSTRAINT "users_email_chk" CHECK ("email" = lower("email") AND "email" LIKE '_%@_%._%');
