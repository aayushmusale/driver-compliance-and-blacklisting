-- A SUPER_ADMIN sits above the Admin: the last stop of an unanswered concern, with authority over everything.
-- (Enum values are added in their own migration: a new value cannot be used in the transaction that adds it.)
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'SUPER_ADMIN';
ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'CONCERN_ESCALATED';
