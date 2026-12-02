import test from "node:test";
import assert from "node:assert/strict";
import { scopeOf, handlePurposeRoutes } from "../src/http/routes-purpose.js";
import { createLeafMem, InMemoryStore } from "../src/core/index.js";
import { LeafMemPlatformService } from "../src/platform/service.js";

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

test("scopeOf: 畸形 scope 被拒绝，不静默落默认人格", () => {
  for (const bad of ["", "workbuddy", "Agent:Workbuddy", "agent:../../etc", { type: "agent" }, { id: "workbuddy" }, 42, null]) {
    assert.equal(scopeOf({ scope: bad as unknown }), null);
  }
});

test("purpose routes: scope allowlist is also bound to authenticated project", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const platform = new LeafMemPlatformService({ memory });
  async function status(purposeScopeIds: string[] | undefined, scope = "agent:workbuddy") {
    let code = 0;
    const res = { writeHead(n: number) { code = n; return this; }, end() {} };
    await handlePurposeRoutes(
      { method: "GET", url: `/v1/purpose/persona?scope=${encodeURIComponent(scope)}` } as never,
      res as never,
      { platform, projects: {}, projectId: "project-test", purposeScopeIds } as never,
      "/v1/purpose/persona",
    );
    return code;
  }
  assert.equal(await status(undefined), 403, "generic API project must not read local persona");
  assert.equal(await status(["dsh"]), 403, "another host grant is insufficient");
  assert.equal(await status(["workbuddy"]), 200, "explicit local grant succeeds");
  assert.equal(await status(["workbuddy"], "../../etc"), 400, "malformed scope never falls back to default persona");
});
