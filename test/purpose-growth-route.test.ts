import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { handlePurposeRoutes } from "../src/http/routes-purpose.js";
import { createLeafMem, InMemoryStore } from "../src/core/index.js";
import { LeafMemPlatformService } from "../src/platform/service.js";

// 🔴 M4（评审 dlg_dcaf8d22）：路由层 sourceCore 透传回归守卫——
// 变异 B 实证：删 routes-purpose.ts 透传后 s2＋purpose-scope 39/39 全绿（manager 层
// 断言守不住路由断链）。本套件直打 handlePurposeRoutes HTTP 面，重放变异 B 必红。

function mockReq(body: unknown): never {
  const req = new EventEmitter() as EventEmitter & { method: string; url: string };
  req.method = "POST";
  req.url = "/v1/purpose/persona/growth";
  process.nextTick(() => {
    req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  });
  return req as never;
}

async function callGrowth(body: Record<string, unknown>) {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const platform = new LeafMemPlatformService({ memory });
  let code = 0;
  let payload: Record<string, unknown> = {};
  const res = {
    writeHead(n: number) { code = n; return this; },
    end(s?: string) { if (s) payload = JSON.parse(s); },
  };
  await handlePurposeRoutes(
    mockReq(body), res as never,
    { platform, projects: {}, projectId: "project-test", purposeScopeIds: ["workbuddy"] } as never,
    "/v1/purpose/persona/growth",
  );
  return { code, payload, memory };
}

test("growth route: sourceCore 透传落 metadata（变异 B 守卫）", async () => {
  const { code, payload, memory } = await callGrowth({
    scope: "agent:workbuddy", trait: "重证据链", evidence: "12-15 r2 复审字节级 sha 对账", sourceCore: "dsh",
  });
  assert.equal(code, 200);
  const rec = await memory.get(payload.id as string);
  assert.equal(rec?.metadata?.sourceCore, "dsh"); // 路由断链→undefined→红
});

test("growth route: 缺省 sourceCore→unknown（诚实禁猜核）", async () => {
  const { code, payload, memory } = await callGrowth({
    scope: "agent:workbuddy", trait: "消费侧验证", evidence: "12-15 resolve 真跑抓 Y4 残留",
  });
  assert.equal(code, 200);
  const rec = await memory.get(payload.id as string);
  assert.equal(rec?.metadata?.sourceCore, "unknown");
});

test("growth route: 归一正例（ WorkBuddy →workbuddy）", async () => {
  const { code, payload, memory } = await callGrowth({
    scope: "agent:workbuddy", trait: "归一测试", evidence: "12-15 大小写空白归一", sourceCore: " WorkBuddy ",
  });
  assert.equal(code, 200);
  const rec = await memory.get(payload.id as string);
  assert.equal(rec?.metadata?.sourceCore, "workbuddy");
});

test("growth route: M2 值域闸——非白名单/非字符串 400 拒", async () => {
  for (const bad of ["claude", "WB", "<产出核:workbuddy|dsh>", 123, { a: 1 }, ["x"]]) {
    const { code } = await callGrowth({
      scope: "agent:workbuddy", trait: "值域负例", evidence: "12-15 垃圾值须拒", sourceCore: bad,
    });
    assert.equal(code, 400, `sourceCore=${JSON.stringify(bad)} 应 400`);
  }
});

test("growth route: 空白串→unknown（缺省诚实语义保持）", async () => {
  const { code, payload, memory } = await callGrowth({
    scope: "agent:workbuddy", trait: "空白测试", evidence: "12-15 空白归 unknown", sourceCore: "   ",
  });
  assert.equal(code, 200);
  const rec = await memory.get(payload.id as string);
  assert.equal(rec?.metadata?.sourceCore, "unknown");
});