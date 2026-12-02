#!/usr/bin/env node
/** 真实浏览器文字重叠探针：仅查动机层惦记表，按文本 Range 而非元素框判定。
 * 2026-12-02 根因：长 UUID 的文字溢出固定列，td 矩形却保持原宽；
 * 用 td.getBoundingClientRect() 判断会得到假阴性。
 * 用法：LEAFMEM_URL=http://127.0.0.1:3377 node ops/check-purpose-text-overlap.mjs
 * 退出：0=无重叠；2=有重叠/探测面为空/页面不可达。
 */
import { spawn } from "node:child_process";

const base = process.env.LEAFMEM_URL ?? "http://127.0.0.1:3377";
const script = String.raw`
const task = await taskSpace("leafmem text overlap gate " + Date.now());
const page = task.page("p1");
await page.goto(${JSON.stringify(base + "/console?page=purpose")});
await page.waitForSelector(".p-card", { timeout: 15000 });
await page.waitForTimeout(300);
const result = await page.evaluate(() => {
  const card = [...document.querySelectorAll('.p-card')].find(c => c.querySelector('h3')?.textContent.includes('惦记'));
  const failures = [];
  for (const row of card?.querySelectorAll('tbody tr') ?? []) {
    const cells = [...row.querySelectorAll('td')];
    const all = [];
    for (let ci = 0; ci < cells.length; ci++) {
      const walker = document.createTreeWalker(cells[ci], NodeFilter.SHOW_TEXT);
      let node;
      while (node = walker.nextNode()) {
        const range = document.createRange(); range.selectNodeContents(node);
        for (const r of range.getClientRects()) all.push({ ci, text: node.textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      }
    }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      if (a.ci !== b.ci && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) failures.push({ a, b });
    }
  }
  return { rows: card?.querySelectorAll('tbody tr').length ?? 0, failures,
    longIds: [...(card?.querySelectorAll('.p-id') ?? [])].filter(el => (el.dataset.fullId ?? '').length > 18).length };
});
await task.finish({ keep: [] });
console.log(JSON.stringify(result));
`;
const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
let out = "", err = "";
child.stdout.on("data", (b) => { out += b; });
child.stderr.on("data", (b) => { err += b; });
child.on("error", (e) => { console.error(String(e)); process.exit(2); });
child.on("close", (code) => {
  if (code !== 0) { console.error(err || `ego-browser exit ${code}`); process.exit(2); }
  const line = err.trim().split("\n").filter(x => x.trim().startsWith("{")).at(-1);
  try {
    const d = JSON.parse(line);
    if (d.rows < 1) throw new Error("empty scan: thought rows must be > 0");
    console.log(JSON.stringify(d, null, 1));
    if (d.failures.length) { console.error(`FAIL: ${d.failures.length} cross-column text overlaps`); process.exit(2); }
    console.log(`PASS: ${d.rows} rows, 0 text overlaps; long IDs retained=${d.longIds}`);
  } catch (e) { console.error(`probe parse/guard failure: ${e}; raw=${out}${err}`); process.exit(2); }
});
child.stdin.end(script);
