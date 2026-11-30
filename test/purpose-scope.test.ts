import test from "node:test";
import assert from "node:assert/strict";
import { scopeOf } from "../src/http/routes-purpose.js";

// 2026-12-01 scope 漂移回归：动机层缺省落点必须是 agent scope，禁落 project scope。
// 事故：2026-12-01T20:48:39Z 两条 thought 落进 project:proj_local_mql2p6a1，
// purpose 层按 agent scope 过滤 ⇒ 记录"存在但消失"（同 2026-08-11 writeScope 事故形态）。

test("scopeOf: 显式字符串 agent:workbuddy 原样采用", () => {
  assert.deepEqual(scopeOf({ scope: "agent:workbuddy" }), { type: "agent", id: "workbuddy" });
});

test("scopeOf: 对象形态 {type,id} 不再被静默忽略（旧实现只认字符串）", () => {
  assert.deepEqual(scopeOf({ scope: { type: "agent", id: "workbuddy" } }), { type: "agent", id: "workbuddy" });
});

test("scopeOf: 缺省 scope 落 agent:workbuddy，不落任何 project scope", () => {
  const s = scopeOf({});
  assert.equal(s.type, "agent");
  assert.equal(s.id, "workbuddy");
});

test("scopeOf: 畸形 scope（空串/非法形态）回落 agent:workbuddy，非 project", () => {
  for (const bad of ["", "workbuddy", "Agent:Workbuddy", { type: "agent" }, { id: "workbuddy" }, 42, null]) {
    const s = scopeOf({ scope: bad as unknown });
    assert.equal(s.type, "agent", `bad=${JSON.stringify(bad)}`);
    assert.equal(s.id, "workbuddy", `bad=${JSON.stringify(bad)}`);
  }
});
