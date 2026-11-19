import fs from "fs/promises";
import path from "path";
import crypto from "crypto";

// Document storage behind one small interface. Today: a private local folder (never served as static files;
// every download goes through /api/files with a permission check). Phase 4 swaps these two functions for a
// private S3 bucket + short-lived signed URLs, without touching the callers.
const DIR = path.join(process.env.DRIVER_DATA_DIR || path.join(process.cwd(), "data"), "uploads");

/** Stores the file and returns its storage key (saved in license_documents.s3_key). */
export async function putFile(name: string, buf: Buffer): Promise<string> {
  await fs.mkdir(DIR, { recursive: true });
  const key = crypto.randomUUID() + path.extname(name).toLowerCase();
  await fs.writeFile(path.join(DIR, key), buf);
  return key;
}

export const getFile = (key: string) => fs.readFile(path.join(DIR, path.basename(key)));
export const deleteFile = (key: string) => fs.rm(path.join(DIR, path.basename(key)), { force: true });
