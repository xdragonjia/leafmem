// 2026-11-20 metadata 合并默认语义回归。
// 事故背景：宿主两次 `update --metadata` 裸写整包替换，冲掉 supports /
// eventTime / recallCount（35 条 principle 证据链清零，靠备份恢复）。
// 修法：安全默认下沉到 memory.update() 汇聚点——默认浅合并；键值 null=删除；
// 显式 metadataMode:"replace" 才整包替换。本文件是该判据的负例/正例锚。
import test from "node:test";
import assert from "node:assert/strict";
import { createLeafMem, InMemoryStore } from "../src/core/index.js";
import { createMemoryMcpHandler } from "../src/mcp/index.js";

function makeMemory() {
  return createLeafMem({ store: new InMemoryStore(), inferencer: async () => ({ ok: false, text: "" }) });
}

const scope = { type: "agent" as const, id: "workbuddy" };

async function seed(memory: ReturnType<typeof makeMemory>) {
  return memory.remember({
    scope,
    kind: "principle",
    content: "判据形态族：判据假定的数据形态必须与真实形态一致，否则假阳性。",
    source: "manual",
    tags: ["principle"],
    metadata: {
      supports: ["ev-1", "ev-2"],
      eventTime: "2026-11-19",
      recallCount: 7,
    },
  });
}

test("update() merges metadata by default — bare patch no longer wipes supports/eventTime", async () => {
  const memory = makeMemory();
  const record = await seed(memory);
  const after = await memory.update(record.id, {
    metadata: { pattern: "判据形态", trigger_context: "写门禁判据时" },
  });
  const meta = after?.metadata as Record<string, unknown>;
  assert.deepEqual(meta.supports, ["ev-1", "ev-2"]); // 既有键保留
  assert.equal(meta.eventTime, "2026-11-19");
  assert.equal(meta.recallCount, 7);
  assert.equal(meta.pattern, "判据形态"); // 新键写入
  assert.equal(meta.trigger_context, "写门禁判据时");
});

test("update() merge overwrites same key but keeps siblings", async () => {
  const memory = makeMemory();
  const record = await seed(memory);
  const after = await memory.update(record.id, { metadata: { eventTime: "2026-11-20" } });
  const meta = after?.metadata as Record<string, unknown>;
  assert.equal(meta.eventTime, "2026-11-20");
  assert.deepEqual(meta.supports, ["ev-1", "ev-2"]);
  assert.equal(meta.recallCount, 7);
});

test("null value deletes exactly that key, siblings survive", async () => {
  const memory = makeMemory();
  const record = await seed(memory);
  const after = await memory.update(record.id, { metadata: { recallCount: null } });
  const meta = after?.metadata as Record<string, unknown>;
  assert.equal(meta.recallCount, undefined);
  assert.deepEqual(meta.supports, ["ev-1", "ev-2"]);
  assert.equal(meta.eventTime, "2026-11-19");
});

test("explicit metadataMode:replace performs full replacement (opt-in escape hatch)", async () => {
  // B300-L2 语义更新：replace 仍清非保护键，但保护键（supports）自动前滚——
  // 全清语义须显式 forceProtected（见下方 B300-L2 用例）。
  const memory = makeMemory();
  const record = await seed(memory);
  const after = await memory.update(record.id, {
    metadata: { fresh: true },
    metadataMode: "replace",
  });
  assert.deepEqual(after?.metadata, { fresh: true, supports: ["ev-1", "ev-2"] });
});

test("replace with empty object clears non-protected keys (B300-L2: protected forward-roll)", async () => {
  const memory = makeMemory();
  const record = await seed(memory);
  const after = await memory.update(record.id, { metadata: {}, metadataMode: "replace" });
  // B300-L2：eventTime/recallCount 非保护键全清；supports 保护键前滚
  assert.deepEqual(after?.metadata, { supports: ["ev-1", "ev-2"] });
  // 显式 forceProtected 才恢复 legacy 全清语义
  const record2 = await seed(memory);
  const forced = await memory.update(record2.id, { metadata: {}, metadataMode: "replace", forceProtected: true });
  assert.equal(forced?.metadata, undefined);
});

test("merge with empty object is a no-op on existing keys", async () => {
  const memory = makeMemory();
  const record = await seed(memory);
  const after = await memory.update(record.id, { metadata: {} });
  const meta = after?.metadata as Record<string, unknown>;
  assert.deepEqual(meta.supports, ["ev-1", "ev-2"]);
  assert.equal(meta.eventTime, "2026-11-19");
});

test("record without metadata gains keys via merge update", async () => {
  const memory = makeMemory();
  const record = await memory.remember({ scope, kind: "lesson", content: "无元数据条目", source: "manual" });
  const after = await memory.update(record.id, { metadata: { pattern: "测试模式" } });
  assert.deepEqual(after?.metadata, { pattern: "测试模式" });
});

test("MCP memory_govern update: bare metadata patch preserves existing keys end-to-end", async () => {
  const memory = makeMemory();
  const handler = createMemoryMcpHandler({ memory });
  const record = await seed(memory);
  const res = (await handler.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "memory_govern",
      arguments: {
        action: "update",
        id: record.id,
        scopeType: "agent",
        scopeId: "workbuddy",
        metadata: { pattern: "判据形态" },
      },
    },
  })) as { result?: { content?: Array<{ text: string }> } };
  const payload = JSON.parse(res.result?.content?.[0]?.text ?? "{}") as {
    record?: { metadata?: Record<string, unknown> };
  };
  const meta = payload.record?.metadata ?? {};
  assert.deepEqual(meta.supports, ["ev-1", "ev-2"]);
  assert.equal(meta.eventTime, "2026-11-19");
  assert.equal(meta.pattern, "判据形态");
});

test("MCP memory_govern update: metadataMode:replace still reaches full replacement", async () => {
  const memory = makeMemory();
  const handler = createMemoryMcpHandler({ memory });
  const record = await seed(memory);
  const res = (await handler.handleRequest({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "memory_govern",
      arguments: {
        action: "update",
        id: record.id,
        scopeType: "agent",
        scopeId: "workbuddy",
        metadata: { only: 1 },
        metadataMode: "replace",
      },
    },
  })) as { result?: { content?: Array<{ text: string }> } };
  const payload = JSON.parse(res.result?.content?.[0]?.text ?? "{}") as {
    record?: { metadata?: Record<string, unknown> };
  };
  // B300-L2：supports 保护键前滚，非保护键全清
  assert.deepEqual(payload.record?.metadata, { only: 1, supports: ["ev-1", "ev-2"] });
});

test("MCP memory_govern update: null key value deletes key through the tool surface", async () => {
  const memory = makeMemory();
  const handler = createMemoryMcpHandler({ memory });
  const record = await seed(memory);
  const res = (await handler.handleRequest({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "memory_govern",
      arguments: {
        action: "update",
        id: record.id,
        scopeType: "agent",
        scopeId: "workbuddy",
        metadata: { eventTime: null },
      },
    },
  })) as { result?: { content?: Array<{ text: string }> } };
  const payload = JSON.parse(res.result?.content?.[0]?.text ?? "{}") as {
    record?: { metadata?: Record<string, unknown> };
  };
  const meta = payload.record?.metadata ?? {};
  assert.equal(meta.eventTime, undefined);
  assert.deepEqual(meta.supports, ["ev-1", "ev-2"]);
});

// 🔴 B300-L2（2026-12-20，全系统审计 D 片 Layer2）：受保护台账键守卫。
// 事故＝E-10：模式三件套回填批整包 replace 抹掉 6/9 promoted_to 回标（11-20 默认
// 浅合并修复后显式 replace/null 路径仍活）。保护键删除/丢弃须显式 forceProtected。
async function seedLedger(memory: ReturnType<typeof makeMemory>) {
  return memory.remember({
    scope,
    kind: "principle",
    content: "台账保护测试原则：审计键不可再生，治理批不得静默抹掉。",
    source: "manual",
    tags: ["principle"],
    metadata: {
      promoted_to: "memory_promotion:test-id",
      supports: ["ev-1"],
      pattern: "旧模式",
      eventTime: "2026-11-19",
    },
  });
}

test("B300-L2: replace without protected keys auto-preserves them (forward-roll)", async () => {
  const memory = makeMemory();
  const record = await seedLedger(memory);
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
  let after;
  try {
    after = await memory.update(record.id, { metadata: { pattern: "新模式" }, metadataMode: "replace" });
  } finally { console.warn = origWarn; }
  const meta = after?.metadata as Record<string, unknown>;
  assert.equal(meta.promoted_to, "memory_promotion:test-id", "replace 不得丢弃 promoted_to");
  assert.deepEqual(meta.supports, ["ev-1"], "replace 不得丢弃 supports");
  assert.equal(meta.pattern, "新模式", "patch 显式新值照常写入");
  assert.equal(meta.eventTime, undefined, "非保护键 replace 语义保持（旧键清除）");
  assert.ok(warnings.some((w) => /LEDGER GUARD/.test(w)), "前滚须有 stderr 告警");
});

test("B300-L2: replace with explicit new protected value overwrites (intentional update allowed)", async () => {
  const memory = makeMemory();
  const record = await seedLedger(memory);
  const after = await memory.update(record.id, {
    metadata: { promoted_to: "memory_promotion:new-id" },
    metadataMode: "replace",
  });
  assert.equal((after?.metadata as Record<string, unknown>).promoted_to, "memory_promotion:new-id");
});

test("B300-L2: null-delete of protected key refused by default; forceProtected allows", async () => {
  const memory = makeMemory();
  const record = await seedLedger(memory);
  const refused = await memory.update(record.id, { metadata: { promoted_to: null } });
  assert.equal((refused?.metadata as Record<string, unknown>).promoted_to, "memory_promotion:test-id", "保护键 null 删除默认拒绝");
  const forced = await memory.update(record.id, { metadata: { promoted_to: null }, forceProtected: true });
  assert.equal((forced?.metadata as Record<string, unknown>).promoted_to, undefined, "forceProtected 显式放行");
});

test("B300-L2: forceProtected replace drops protected keys (audit escape hatch)", async () => {
  const memory = makeMemory();
  const record = await seedLedger(memory);
  const after = await memory.update(record.id, { metadata: { fresh: true }, metadataMode: "replace", forceProtected: true });
  assert.deepEqual(after?.metadata, { fresh: true });
});

test("B300-L2: non-protected keys keep legacy replace/null semantics verbatim (no over-reach)", async () => {
  const memory = makeMemory();
  const record = await seed(memory); // supports 是保护键；eventTime/recallCount 不是
  const replaced = await memory.update(record.id, { metadata: {}, metadataMode: "replace" });
  const meta = replaced?.metadata as Record<string, unknown>;
  assert.equal(meta.eventTime, undefined, "非保护键 replace 全清语义不变");
  assert.equal(meta.recallCount, undefined);
  assert.deepEqual(meta.supports, ["ev-1", "ev-2"], "保护键前滚");
  const record2 = await seed(memory);
  const nullDeleted = await memory.update(record2.id, { metadata: { recallCount: null } });
  assert.equal((nullDeleted?.metadata as Record<string, unknown>).recallCount, undefined, "非保护键 null 删除照常");
});

test("B300-L2: MCP govern surface — replace preserves promoted_to end-to-end", async () => {
  const memory = makeMemory();
  const handler = createMemoryMcpHandler({ memory });
  const record = await seedLedger(memory);
  const res = (await handler.handleRequest({
    jsonrpc: "2.0", id: 10, method: "tools/call",
    params: { name: "memory_govern", arguments: {
      action: "update", id: record.id, scopeType: "agent", scopeId: "workbuddy",
      metadata: { pattern: "新模式" }, metadataMode: "replace",
    } },
  })) as { result?: { content?: Array<{ text: string }> } };
  const payload = JSON.parse(res.result?.content?.[0]?.text ?? "{}") as { record?: { metadata?: Record<string, unknown> } };
  assert.equal(payload.record?.metadata?.promoted_to, "memory_promotion:test-id", "MCP 通道保护键前滚");
  // forceProtected 透传
  const res2 = (await handler.handleRequest({
    jsonrpc: "2.0", id: 11, method: "tools/call",
    params: { name: "memory_govern", arguments: {
      action: "update", id: record.id, scopeType: "agent", scopeId: "workbuddy",
      metadata: { promoted_to: null }, forceProtected: true,
    } },
  })) as { result?: { content?: Array<{ text: string }> } };
  const payload2 = JSON.parse(res2.result?.content?.[0]?.text ?? "{}") as { record?: { metadata?: Record<string, unknown> } };
  assert.equal(payload2.record?.metadata?.promoted_to, undefined, "MCP forceProtected 透传放行");
});
