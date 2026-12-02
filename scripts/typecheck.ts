import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";

const ROOT = path.resolve(import.meta.dirname, "..");

function collectTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(fullPath));
    } else if (entry.name.endsWith(".ts")) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

function findTscBinary(): string | null {
  const localTsc = path.join(ROOT, "node_modules", ".bin", "tsc");
  if (fs.existsSync(localTsc)) return localTsc;
  const which = spawnSync("which", ["tsc"], { encoding: "utf8" });
  if (which.status === 0 && which.stdout.trim()) {
    return which.stdout.trim();
  }
  return null;
}

const tscBin = findTscBinary();
if (tscBin) {
  const res = spawnSync(tscBin, ["--noEmit"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  process.exit(res.status ?? 1);
}

// Offline fallback when tsc is not installed: verify all TypeScript files parse
// cleanly under Node 22's erasable syntax stripper and contain valid JS syntax.
const roots = ["src", "scripts", "tests"].map((d) => path.join(ROOT, d));
const files = roots.flatMap((d) => collectTsFiles(d));
let errors = 0;

for (const file of files) {
  try {
    const source = fs.readFileSync(file, "utf8");
    const stripped = stripTypeScriptTypes(source, { mode: "strip" });
    // Validate stripped JS syntax via node --check on stdin
    const check = spawnSync(process.execPath, ["--input-type=module", "--check"], {
      input: stripped,
      encoding: "utf8",
    });
    if (check.status !== 0) {
      console.error(`Syntax error in ${path.relative(ROOT, file)}:\n${check.stderr}`);
      errors++;
    }
  } catch (err) {
    console.error(`TypeScript erasable-syntax error in ${path.relative(ROOT, file)}:`, err);
    errors++;
  }
}

if (errors > 0) {
  console.error(`Typecheck fallback failed with ${errors} error(s).`);
  process.exit(1);
}

console.log(
  `Verified ${files.length} TypeScript files via Node native syntax checker (install typescript for full tsc --noEmit).`,
);
