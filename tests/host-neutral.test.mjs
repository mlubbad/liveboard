// Static guard inspired by Plannotator's tests/shape-surface-host-neutral.test.ts.
// Guarantees @liveboard/ui never touches network, EventSource, WebSocket, location,
// history, cookies, or browser storage — so the exact same UI runs standalone AND
// embedded inside Plannotator Inbox through LiveboardHost.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const uiSrc = join(root, "packages/ui/src");

function listSourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)) out.push(full);
  }
  return out;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/(^|[^:'"`\\])\/\/.*$/gmu, "$1");
}

const FORBIDDEN = [
  [/\bfetch\s*\(|\bEventSource\b|\bXMLHttpRequest\b|\bnew\s+WebSocket\b|\/api\//u, "network/API access"],
  [/\blocation\.(hash|href|search|pathname)\b|\bhashchange\b|\bhistory\.(push|replace)State\b/u, "URL/history access"],
  [/\bdocument\.cookie\b|\blocalStorage\b|\bsessionStorage\b/u, "browser storage access"],
  [/from\s+["']@liveboard\/core\/store["']|from\s+["']node:/u, "server/Node import"],
];

const files = listSourceFiles(uiSrc);
if (files.length < 3) {
  console.error(`FAIL: expected at least 3 files in ${uiSrc}, found ${files.length}`);
  process.exit(1);
}

const violations = [];
for (const file of files) {
  const lines = stripComments(readFileSync(file, "utf8")).split("\n");
  lines.forEach((line, i) => {
    for (const [pattern, label] of FORBIDDEN) {
      if (pattern.test(line)) {
        violations.push(`${relative(root, file)}:${i + 1} [${label}]: ${line.trim()}`);
      }
    }
  });
}

if (violations.length > 0) {
  console.error("FAIL: @liveboard/ui violates host-neutral contract:\n" + violations.join("\n"));
  process.exit(1);
}

console.log(`PASS host-neutral guard: checked ${files.length} files in packages/ui/src (0 violations)`);
