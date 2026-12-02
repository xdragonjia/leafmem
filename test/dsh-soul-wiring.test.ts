import test from "node:test";
import assert from "node:assert/strict";
import { selectRelevantBeliefs, textOf } from "../src/dsh-soul/index.mjs";

const beliefs = [
  { key: "验证.证据", statement: "人格判断须经两次独立真实任务验证", appliesWhen: "复盘或学习后写入人格", counterexample: "反例必须撤回", reflection: "需要真实产物与独立验证", evidence: [{text:"两次独立任务证据"}], status: "consolidated", revision: 2, updatedAt: 20 },
  { key: "学习.偶遇", statement: "主动学习保留受控探索", appliesWhen: "学习长期来源趋同时", counterexample: "风控时停止", reflection: "保留偶遇补盲", evidence: [{text:"受控偶遇探索"}], status: "tentative", revision: 1, updatedAt: 10 },
];

test("belief selection: current message selects different relevant judgment", () => {
  const a = selectRelevantBeliefs({beliefs}, "这次人格判断的证据验证是否已经独立真实任务完成");
  const b = selectRelevantBeliefs({beliefs}, "主动学习的偶遇探索是否保留受控探索");
  assert.equal(a[0].belief.key, "验证.证据");
  assert.equal(b[0].belief.key, "学习.偶遇");
  assert.deepEqual(selectRelevantBeliefs({beliefs}, "这次人格判断的证据验证是否已经独立真实任务完成").map(x=>x.belief.key), a.map(x=>x.belief.key));
});

test("belief selection: unrelated message, retracted, old revision never injected", () => {
  assert.deepEqual(selectRelevantBeliefs({beliefs}, "今晚吃什么"), []);
  assert.deepEqual(selectRelevantBeliefs({beliefs:[{...beliefs[0],status:"retracted"}]}, "人格判断证据验证独立任务"), []);
  assert.deepEqual(selectRelevantBeliefs({beliefs:[beliefs[0],{...beliefs[0],revision:1,statement:"旧版"}]}, "人格判断证据验证独立任务")[0].belief.revision, 2);
});

test("message content extraction is real text, not source instruction", () => {
  assert.equal(textOf([{type:"text",text:"消息"},{type:"image",text:"不应进入"}]), "消息");
});
