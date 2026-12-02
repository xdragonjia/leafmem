import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// 2026-12-02：人格判断链必须真正进入 DSH pre-step 注入，不能只在 console 展示。
// 参考 dsh-feiyu-mood：状态要连处境与理由带给模型，而非固定台词；撤回不注入。

test("dsh-soul wiring: effective beliefs enter pre-step with context and retraction boundary", async () => {
  const src = await readFile(new URL("../src/dsh-soul/index.mjs", import.meta.url), "utf8");
  assert.ok(src.includes("function activeBeliefLines(persona)"));
  assert.ok(src.includes("b.status !== 'retracted'"));
  assert.ok(src.includes("renderSoulBlock(persona, thoughts, soulBudget)"));
  assert.ok(src.includes("const beliefLines = activeBeliefLines(persona)"));
  assert.ok(src.includes("处境："), "判断须带适用处境");
  assert.ok(src.includes("反例/边界："), "判断须带反例边界");
  assert.ok(!src.includes("status === 'verified'"), "后端状态是 consolidated，不是 verified");
});
