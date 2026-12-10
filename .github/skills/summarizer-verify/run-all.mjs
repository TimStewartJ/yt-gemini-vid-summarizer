// Single entry point for zero-footprint local & CI verification:
//   1. Fast Node unit/state-machine tests (zero browser)
//   2. Isolated Playwright Firefox E2E smoke test (sidebar open)
//   3. Isolated Playwright Firefox E2E smoke test (sidebar initially closed)

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const skillDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(skillDir, "..", "..", "..");

function run(label, args, extraEnv = {}) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(process.execPath, args, {
    cwd: repoRoot,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit"
  });
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}

run("Tier 1: Unit & state-machine tests", ["--test", path.join(".github", "tests", "extension.test.mjs")]);
run("Tier 2: Isolated Firefox E2E (sidebar open)", [path.join(".github", "skills", "summarizer-verify", "smoke.mjs")]);
run("Tier 3: Isolated Firefox E2E (sidebar closed)", [path.join(".github", "skills", "summarizer-verify", "smoke.mjs")], {
  START_CLOSED: "1"
});

console.log("\nALL ZERO-FOOTPRINT CHECKS PASSED");
