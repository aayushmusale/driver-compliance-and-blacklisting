import fs from "fs/promises";
import path from "path";
import crypto from "crypto";

// Document storage behind one small interface: a private local folder (never served as static files; every
// download goes through /api/files with a permission check). This stays local storage: moving it to a cloud
// bucket is out of scope (bulk license data comes in via sheet import, verified before upload).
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
