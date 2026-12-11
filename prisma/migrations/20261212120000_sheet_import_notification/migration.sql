-- The DGM and the Senior Managers are told when a sheet import adds or changes drivers.
ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'SHEET_IMPORT';
