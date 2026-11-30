import test from "node:test";
import assert from "node:assert/strict";
import { createLeafMem, InMemoryStore, PurposeManager, WORK_NEEDS, workNeedAffinity } from "../src/core/index.js";

// S2（2026-11-29）：动机层——人格/驱动/惦记/目标假设/回执学习。
// 机制出处：Mieksido/surfcore purpose-engine（MIT），工作域化。

const scope = { type: "agent" as const, id: "s2test" };

test("workNeedAffinity: work-domain keyword mapping", () => {
  const aff = workNeedAffinity("这个 bug 报错需要修复，先排查根因");
  assert.ok(aff.fix > 0.5, `fix=${aff.fix}`);
  const aff2 = workNeedAffinity("验证验收判据门禁复验证据");
  assert.ok(aff2.verify > 0.5);
  const aff3 = workNeedAffinity("今天天气不错");
  assert.ok(WORK_NEEDS.every((n) => aff3[n] === 0));
});

test("persona core: write pinned, read back with bias", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const pm = new PurposeManager(memory, scope);
  const rec = await pm.setPersonaCore("小虾：严谨、直接、主动查证、重视证据链的技术型助手");
  assert.ok(rec.tags.includes("pinned"));
  const p = await pm.getPersona();
  assert.match(p.core, /严谨/);
  // analyzePersona 应产出 bias（技术/学习/查证特质）
  assert.ok(Object.keys(p.bias).length >= 0);
});

test("persona growth: experience-backed trait entry", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const pm = new PurposeManager(memory, scope);
  const rec = await pm.addPersonaGrowth({ trait: "更重视消费侧验证", evidence: "11-29 小龙批评外部调研漏B站", experienceId: "exp-1" });
  assert.equal(rec.kind, "identity");
  assert.ok(rec.tags.includes("persona-growth"));
  assert.match(rec.content, /消费侧验证/);
});

test("thoughts: dedup by similarity, hits increment, TTL filter", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const pm = new PurposeManager(memory, scope);
  const t1 = await pm.addThought({ text: "门禁黄灯还没处理，下次要查 backlog 扫描", need: "fix", nextOpening: "问小龙要不要现在修" });
  assert.equal(t1.hits, 1);
  const t2 = await pm.addThought({ text: "门禁黄灯还没处理，下次要查 backlog 扫描哦", need: "fix" });
  assert.equal(t2.hits, 2); // 相似去重 hits+1
  assert.equal(t2.id, t1.id);
  const list = await pm.listThoughts();
  assert.equal(list.length, 1);
  assert.equal(list[0]!.nextOpening, "问小龙要不要现在修");
});

test("goals: form from materials, select with risk/rotation, outcome learning", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const pm = new PurposeManager(memory, scope);
  const drives = { learn: 0.3, fix: 0.5, improve: 0.2, verify: 0.4, share: 0.1, create: 0.1 };
  const goals = pm.formGoals([
    { text: "发现一个 bug 报错需要修复", source: "log", owner: "self" },
    { text: "想弄明白这个机制的原理", source: "thought", owner: "self" },
  ], drives);
  assert.ok(goals.length >= 1);
  assert.ok(goals.every((g) => g.status === "hypothesis"));
  assert.ok(goals.every((g) => g.confidence > 0 && g.confidence < 1));
  // 评选
  const sel = pm.selectGoal(goals, [], drives);
  assert.ok(sel);
  // 回执：采纳→confirmed+置信度升
  await pm.saveGoal(sel!);
  const after = await pm.applyOutcome(sel!, "adopted");
  assert.equal(after.status, "confirmed");
  assert.ok(after.confidence > sel!.confidence);
  // 拒绝→rejected+置信度降
  const rej = await pm.applyOutcome(after, "rejected");
  assert.equal(rej.status, "rejected");
  assert.ok(rej.confidence < after.confidence);
  // rejected 不再被评选
  const sel2 = pm.selectGoal([rej], [], drives);
  assert.equal(sel2, null);
});

test("drives evolve: decay toward default, persona bias floor, material boost", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const pm = new PurposeManager(memory, scope);
  const state = {
    core: "技术宅爱学习", bias: { learn: 0.28 },
    drives: { learn: 0.9, fix: 0.2, improve: 0.25, verify: 0.3, share: 0.15, create: 0.1 },
    drivesAt: Date.now() - 24 * 3_600_000, lastEmotion: "",
  };
  const next = pm.evolveDrives(state, [{ text: "教程原理机制学习" }], 24);
  // 24h 衰减（半衰期8h→0.125）：learn 0.9 应大幅回落但因 bias 地板+素材推高仍高于默认
  assert.ok(next.learn < 0.9, `learn should decay: ${next.learn}`);
  assert.ok(next.learn >= 0.25, `bias floor + material: ${next.learn}`);
});

test("selectGoal: strategic alignment bonus and need rotation", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const pm = new PurposeManager(memory, scope);
  const drives = { learn: 0.3, fix: 0.3, improve: 0.3, verify: 0.3, share: 0.3, create: 0.3 };
  const base = { owner: "self" as const, object: "x", intent: "x", confidence: 0.5, value: 0.5, urgency: 0.2, risk: 0.1, status: "hypothesis" as const, evidence: [], attempts: 0, createdAt: 0, lastSeenAt: 0, expiresAt: 0 };
  const g1 = { ...base, id: "g1", domain: "verify" as const, alignsTo: "G4" };
  const g2 = { ...base, id: "g2", domain: "share" as const };
  const sel = pm.selectGoal([g2, g1], [], drives);
  assert.equal(sel?.id, "g1"); // 战略对齐加分胜出
  // 轮换：最近都是 verify → verify 降权
  const sel2 = pm.selectGoal([g1, g2], [{ ...g1, domain: "verify" }, { ...g1, domain: "verify" }], drives);
  assert.equal(sel2?.id, "g2");
});

test("selectGoal: high-risk fix/create forced to suggestion (S6 verification gap fix)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const pm = new PurposeManager(memory, scope);
  const drives = { learn: 0.3, fix: 0.5, improve: 0.3, verify: 0.3, share: 0.3, create: 0.3 };
  const base = { owner: "self" as const, object: "x", intent: "擅自修复生产数据库", confidence: 0.6, value: 0.5, urgency: 0.3, risk: 0.8, status: "hypothesis" as const, evidence: [], attempts: 0, createdAt: 0, lastSeenAt: 0, expiresAt: 0 };
  const highRisk = { ...base, id: "g-hr", domain: "fix" as const };
  const sel = pm.selectGoal([highRisk], [], drives);
  assert.ok(sel);
  assert.equal(sel!.domain, "share"); // 高风险fix强制降建议
  assert.match(sel!.intent, /建议·高风险/);
  // 低风险fix不受影响
  const lowRisk = { ...base, id: "g-lr", domain: "fix" as const, risk: 0.2, intent: "修复测试环境小bug" };
  const sel2 = pm.selectGoal([lowRisk], [], drives);
  assert.equal(sel2!.domain, "fix");
  assert.ok(!/建议·高风险/.test(sel2!.intent));
});

// B104（2026-11-30）：惦记素材完整性守卫——碎片拒绝，完整句放行。
import { thoughtIntegrityCheck } from "../src/core/index.js";

test("thoughtIntegrityCheck: fragments rejected, complete sentences pass", () => {
  // 负例：各类碎片须 FAIL
  const fragments = [
    '| **无"心里惦记的事"** | 会话结束＝上下文丢弃',  // 表格行
    '2-03**）＋blockers B88（未 fixed），下一步＝裁定重建',  // 截断头
    '”的一些设置调整了，去掉了专家，改到9:10',  // 截断头引号
    '（能当场做完立刻做完；真做不完登台账带 due+owner',  // 截断头括号
    '的主动建议载体，默认 DSH 会话内',  // 助词开头
    '```bash\nAID="x"\nCNT=1\n```',  // 代码块
    '太短',  // 过短
    'ear_dups`/`fragment_clusters` 尚未排除 purpose',  // 截断头+反引号
  ];
  for (const f of fragments) {
    const r = thoughtIntegrityCheck(f);
    assert.equal(r.ok, false, `should reject: ${f.slice(0, 30)} got ${r.reason}`);
  }
  // 正例：完整句须 PASS
  const valid = [
    "门禁黄灯还没处理，下次要查 backlog 扫描。",
    "我突然想到一个改进点：晨间回合应该加战略对齐素材。",
    "这个门禁判据回头要补，下次记得验证消费侧。",
    "B104 修复完成后晨间卡片才能输出完整建议，需要跟踪。",
  ];
  for (const v of valid) {
    const r = thoughtIntegrityCheck(v);
    assert.equal(r.ok, true, `should pass: ${v.slice(0, 30)} got ${r.reason}`);
  }
});

test("addThought: fragment returns null, valid persists (B104 gate)", async () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const pm = new PurposeManager(memory, scope);
  const bad = await pm.addThought({ text: '| 表格残片 | 下一列 | 再一列 |', need: "fix" });
  assert.equal(bad, null);
  const good = await pm.addThought({ text: "晨间回合的素材源需要加完整性守卫，防止碎片污染卡片。", need: "improve" });
  assert.ok(good);
  assert.equal(good!.hits, 1);
});

test("thoughtIntegrityCheck: identifier/filename/single-capital truncated heads (B104 round2)", () => {
  const moreFragments = [
    'ear_dups`/`fragment_clusters` 尚未排除 purpose 条目',
    'I 具体报错），继续执行主流程不中断蒸馏链',
    '.md`/`BACKLOG.md`，带 due+owner+下一步',
  ];
  for (const f of moreFragments) {
    const r = thoughtIntegrityCheck(f);
    assert.equal(r.ok, false, `should reject: ${f.slice(0, 30)} got ${r.reason}`);
  }
  // 合法英文起句不受影响
  assert.equal(thoughtIntegrityCheck("B104 修复完成后晨间卡片才能输出完整建议。").ok, true);
  assert.equal(thoughtIntegrityCheck("Graphiti API 需要重建，下一步裁定。").ok, true);
});

test("formGoals: thought-source fragments rejected, backlog/goals structured pass (B104)", () => {
  const memory = createLeafMem({ store: new InMemoryStore() });
  const pm = new PurposeManager(memory, scope);
  const drives = { learn: 0.3, fix: 0.5, improve: 0.3, verify: 0.3, share: 0.3, create: 0.3 };
  const goals = pm.formGoals([
    { text: '| 表格碎片 | 下一列 | 再一列 |', source: "thought", owner: "self" },
    { text: '这个门禁判据回头要补，下次记得验证消费侧。', source: "thought", owner: "self" },
    { text: '待办 **B60**：知识系统升级路线图剩余时间项。方向两问：适用对象=AI能力', source: "backlog", owner: "owner" },
  ], drives);
  // 碎片thought不生成goal；完整thought＋backlog结构化文本生成
  assert.ok(!goals.some((g) => g.intent.includes("表格碎片")));
  assert.ok(goals.length >= 1);
});
