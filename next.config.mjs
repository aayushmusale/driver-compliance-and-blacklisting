/** @type {import('next').NextConfig} */
export default {
  distDir: process.env.NEXT_DIST_DIR || ".next", // lets a test build live beside a running dev server
  serverExternalPackages: ["better-sqlite3", "pg"],
  devIndicators: { position: "bottom-right" }, // the dev-only "N" badge sat on top of the user avatar
  experimental: { serverActions: { bodySizeLimit: "10mb" } },
};
