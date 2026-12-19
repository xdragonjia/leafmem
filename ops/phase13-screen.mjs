#!/usr/bin/env node
/**
 * Phase 13 机械初筛（TS/JS 产品仓；只出候选，不删）。
 *
 * 三路：
 *  1) src 模块 import 图 → 无任何入边的文件（排除 package.json#bin/exports 入口）
 *  2) export 名在「声明文件外」的仓内引用计数（src/test/ops/benchmarks + 前端 html/package.json）
 *  3) src/purpose/engine.js 从真实消费入口（src/core/purpose-manager.ts 的 import 清单）的正向可达性
 *
 * 用法：node phase13_screen.mjs [repoDir]  （默认 ~/projects/leafmem）
 * 输出 JSON 到 stdout；不修改仓库。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { homedir } from "node:os";

const repo = resolve(process.argv[2] ?? join(homedir(), "projects/leafmem"));
const SKIP = new Set(["node_modules", "dist", ".git", "release", ".workbuddy"]);
const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};
const rel = (p) => relative(repo, p);
const srcFiles = walk(join(repo, "src")).filter((f) => /\.(ts|mjs|js)$/.test(f) && !f.endsWith(".d.ts"));
const allTextFiles = [...srcFiles, ...walk(join(repo, "test")), ...walk(join(repo, "ops")), ...walk(join(repo, "benchmarks"))]
  .filter((f) => /\.(ts|mjs|js|html|json)$/.test(f));
const texts = new Map(allTextFiles.map((f) => [f, readFileSync(f, "utf8")]));
for (const f of [join(repo, "package.json"), join(repo, "src/console/index.html")]) texts.set(f, readFileSync(f, "utf8"));

const importPat = /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
const resolveImport = (fromFile, spec) => {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), spec);
  const cands = [base, base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".mjs"), base + ".ts", base + ".js", base + ".mjs", join(base, "index.ts"), join(base, "index.js")];
  for (const c of cands) { try { if (statSync(c).isFile()) return c; } catch { /* next */ } }
  return null;
};

// 1) import graph
const inEdges = new Map();
for (const f of srcFiles) {
  const t = texts.get(f);
  let m;
  importPat.lastIndex = 0;
  while ((m = importPat.exec(t))) {
    const tgt = resolveImport(f, m[1]);
    if (tgt) {
      const arr = inEdges.get(tgt) ?? [];
      arr.push(rel(f));
      inEdges.set(tgt, arr);
    }
  }
}
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
const entryPoints = new Set();
for (const v of Object.values(pkg.bin ?? {})) entryPoints.add(join(repo, v));
for (const spec of Object.values(pkg.exports ?? {})) {
  const d = typeof spec === "string" ? spec : spec?.default;
  if (typeof d === "string" && d.endsWith(".js")) entryPoints.add(join(repo, d.replace(/^\.\/dist\//, "src/").replace(/\.js$/, ".ts")));
}
const noInEdge = srcFiles.filter((f) => !inEdges.has(f) && !entryPoints.has(f)).map(rel);

// 2) export names with zero occurrences outside their declaring file
const exportDecl = /(?:^|\n)\s*export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|type|interface)\s+([A-Za-z_$][\w$]*)/g;
const allTexts = [...texts.entries()];
const exportZero = [];
for (const f of srcFiles) {
  const t = texts.get(f);
  const names = new Set();
  let m;
  exportDecl.lastIndex = 0;
  while ((m = exportDecl.exec(t))) names.add(m[1]);
  for (const name of names) {
    const re = new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b`, "g");
    let outside = 0;
    for (const [ff, txt] of allTexts) {
      if (ff === f) continue;
      if (txt.includes(name) && (txt.match(re) ?? []).length > 0) outside += 1;
    }
    if (outside === 0) exportZero.push({ name, file: rel(f) });
  }
}

// 3) engine.js reachability from purpose-manager import list
const enginePath = join(repo, "src/purpose/engine.js");
const lines = texts.get(enginePath).split("\n");
const declPat = /^(?:export\s+)?(?:async\s+)?(?:function|const|let|var)\s+([A-Za-z0-9_$]+)/;
const starts = [];
lines.forEach((l, i) => { const m = declPat.exec(l); if (m) starts.push([i + 1, m[1]]); });
const spans = new Map();
starts.forEach(([line, name], i) => spans.set(name, [line, i + 1 < starts.length ? starts[i + 1][0] - 1 : lines.length]));
const pm = texts.get(join(repo, "src/core/purpose-manager.ts"));
const imp = /import\s*\{([\s\S]*?)\}\s*from\s*"\.\.\/purpose\/engine\.js"/.exec(pm)?.[1] ?? "";
const roots = [...imp.replace(/\/\/[^\n]*/g, "").matchAll(/([A-Za-z_$][\w$]*)\s*(?=,|$)/gm)].map((m) => m[1]).filter((n) => spans.has(n));
const body = (n) => { const [a, b] = spans.get(n); return lines.slice(a - 1, b).join("\n"); };
const reachable = new Set(roots);
const q = [...roots];
while (q.length) {
  const n = q.pop();
  for (const id of body(n).match(/[A-Za-z_$][\w$]*/g) ?? []) if (spans.has(id) && !reachable.has(id)) { reachable.add(id); q.push(id); }
}
const unreachable = [...spans.keys()].filter((n) => !reachable.has(n)).map((n) => ({ name: n, line: spans.get(n)[0], lines: spans.get(n)[1] - spans.get(n)[0] + 1 }));

console.log(JSON.stringify({ repo, srcFiles: srcFiles.length, rootsInPurposeManager: roots, noInEdge, exportZeroOutside: exportZero, engine: { total: spans.size, reachable: reachable.size, unreachable: unreachable.length, unreachableLines: unreachable.reduce((s, x) => s + x.lines, 0), reachableList: [...reachable], unreachableList: unreachable } }, null, 1));
