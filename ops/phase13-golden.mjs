#!/usr/bin/env node
/**
 * 存量简洁回归基线（Phase 13 沉淀工具，可供后续存量改造复跑）：
 *  1) 公开导出面：package.json#exports 每个子路径 import 后导出名排序集合
 *  2) src/purpose/engine.js 行为金样：固定输入 analyzePersona / textSimilarity 输出
 *
 * 用法：node ops/phase13-golden.mjs [repoDir=.] [outJson]
 *   需先 npm run build（读 dist/）。只读，不改仓库。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repo = resolve(process.argv[2] ?? ".");
const out = process.argv[3];
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
const surfaces = {};
for (const [sub, spec] of Object.entries(pkg.exports ?? {})) {
  const d = typeof spec === "string" ? spec : spec?.default;
  if (!d) continue;
  try {
    const m = await import(pathToFileURL(join(repo, d)).href);
    surfaces[sub] = Object.keys(m).sort();
  } catch (e) {
    surfaces[sub] = { error: String(e?.message ?? e).slice(0, 200) };
  }
}
const eng = await import(pathToFileURL(join(repo, "dist/purpose/engine.js")).href);
const samples = ["认真核对证据链，喜欢研究原理，爱玩，有时候撒娇", "每天修复门禁和验证验收", ""];
const persona = samples.map((s) => eng.analyzePersona(s));
const pairs = [
  ["修复门禁", "修复门禁校验"],
  ["今天修复了门禁脚本", "今天修复了门禁脚本"],
  ["完全无关的两句话", "今天天气不错"],
];
const sims = pairs.map(([a, b]) => eng.textSimilarity(a, b));
const decl = ["analyzePersona", "textSimilarity"].map((n) => [n, typeof eng[n]]);
const obj = { surfaces, engine: { persona, sims, decl } };
const text = JSON.stringify(obj, null, 1);
if (out) { writeFileSync(out, text); console.log(JSON.stringify({ out, subpaths: Object.keys(surfaces).length })); }
else console.log(text);
