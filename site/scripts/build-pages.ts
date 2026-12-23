// Builds the Pages output: the static site plus the API worker, bundled as _worker.js and routed for /api/*
// only, so static pages never start a worker.
import { cpSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const site = join(import.meta.dir, "..");
const dist = join(site, "pages", "dist");
rmSync(dist, { recursive: true, force: true });
cpSync(join(site, "public"), dist, { recursive: true });
const built = await Bun.build({
  entrypoints: [join(site, "src", "worker.ts")],
  outdir: dist,
  naming: "_worker.js",
  target: "browser",
  format: "esm",
});
if (!built.success) {
  for (const log of built.logs) console.error(log);
  process.exit(1);
}
writeFileSync(join(dist, "_routes.json"), JSON.stringify({ version: 1, include: ["/api/*"], exclude: [] }) + "\n");
console.log(`built ${dist}`);
