import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { stripTypeScriptTypes } from "node:module";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const DIST_DIR = path.join(ROOT, "dist");

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function rewriteTsImports(jsSource: string): string {
  // Rewrite static & dynamic relative .ts specifiers to .js for native browser ESM.
  return jsSource.replace(
    /(from\s+["']|import\s*\(\s*["'])(\.\.?\/[^"']+?)\.ts(["'])/g,
    "$1$2.js$3",
  );
}

function collectFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else {
      results.push(fullPath);
    }
  }
  return results.sort();
}

export function buildClient(): { clientBuildHash: string; fileCount: number } {
  const hash = crypto.createHash("sha256");
  const targets = [
    path.join(SRC_DIR, "shared"),
    path.join(SRC_DIR, "client"),
  ];

  let fileCount = 0;

  for (const dir of targets) {
    for (const srcPath of collectFiles(dir)) {
      const rel = path.relative(SRC_DIR, srcPath);
      if (srcPath.endsWith(".ts")) {
        const tsSource = fs.readFileSync(srcPath, "utf8");
        const stripped = stripTypeScriptTypes(tsSource, { mode: "strip" });
        const jsSource = rewriteTsImports(stripped);
        const outPath = path.join(DIST_DIR, rel.replace(/\.ts$/, ".js"));
        ensureDir(path.dirname(outPath));
        fs.writeFileSync(outPath, jsSource, "utf8");
        hash.update(rel).update("\0").update(jsSource).update("\0");
        fileCount++;
      } else {
        const content = fs.readFileSync(srcPath);
        const outPath = path.join(DIST_DIR, rel);
        ensureDir(path.dirname(outPath));
        fs.writeFileSync(outPath, content);
        hash.update(rel).update("\0").update(content).update("\0");
        fileCount++;
      }
    }
  }

  const clientBuildHash = hash.digest("hex").slice(0, 12);
  ensureDir(path.join(DIST_DIR, "client"));
  fs.writeFileSync(
    path.join(DIST_DIR, "client", "build-meta.json"),
    JSON.stringify({ clientBuildHash, builtAt: new Date().toISOString() }, null, 2) + "\n",
    "utf8",
  );

  return { clientBuildHash, fileCount };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = buildClient();
  console.log(`Built ${result.fileCount} client/shared files (hash: ${result.clientBuildHash})`);
}
