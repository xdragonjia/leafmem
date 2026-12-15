/**
 * S2 HTTP 路由：/v1/purpose/* —— 动机层 API（人格/驱动/惦记/目标/回执）。
 * 全部经 PurposeManager → LeafMem 既有记录，不建第二存储。
 * 消费方：WorkBuddy 晨间主动回合 / DSH dsh-soul 插件 / 复盘人格反哺。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RequestContext } from "./server.js";
import { json, readBody } from "./server.js";
import { PurposeManager, WORK_NEEDS, type WorkNeed, type GoalOwner } from "../core/purpose-manager.js";
import type { MemoryScope } from "../core/types.js";

/**
 * 动机层（persona/drives/thoughts/goals）默认落点是 **agent scope**，不是 project scope。
 * 2026-12-01 修（scope 漂移事故）：原实现在调用方缺省/传错形态时回落
 * `{type:"project", id: ctx.projectId}`，2026-12-01T20:48:39Z 两条 thought 就这样落进
 * `project:proj_local_mql2p6a1`，而 purpose 层所有读写都按 agent scope 过滤 ⇒ 记录"存在但消失"
 * （同 src/platform/context.ts 2026-08-11 事故形态：writeScope 落错层＝静默不可见）。
 * 动机层是跨项目个人层，任何情况下都不该以项目为家：缺省一律 agent:workbuddy，
 * 与 `src/core/memory.ts` 的 `options.scope ?? { type: "agent", id: "workbuddy" }` 同口径。
 * 同时补收对象形态 `{type,id}`（旧实现只认字符串，对象被静默忽略）。
 */
const DEFAULT_SCOPE: MemoryScope = { type: "agent", id: "workbuddy" };
const PURPOSE_SCOPE_IDS = new Set(["workbuddy", "kunlunxiaozhi", "dsh"]);

export function scopeOf(body: Record<string, unknown>): MemoryScope | null {
  const s = body.scope;
  if (s === undefined) return DEFAULT_SCOPE;
  if (typeof s === "string") {
    const m = /^([a-z]+):([a-z0-9][a-z0-9_-]{0,63})$/.exec(s);
    if (m) return { type: m[1] as MemoryScope["type"], id: m[2]! };
  } else if (s && typeof s === "object") {
    const t = (s as { type?: unknown }).type;
    const i = (s as { id?: unknown }).id;
    if (typeof t === "string" && typeof i === "string" && /^[a-z]+$/.test(t) && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(i)) {
      return { type: t as MemoryScope["type"], id: i };
    }
  }
  return null;
}

export async function handlePurposeRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: RequestContext,
  path: string,
): Promise<void> {
  // 🔴 2026-11-30 Q1：读路由（persona/goals/thoughts）支持 GET——原只接 POST 违反 HTTP 语义，
  //    console/外部消费者按 GET 调必 405（实证：purpose 上线后 console 无法展示动机层）。
  //    POST 读保留兼容既有 3 消费方（morning_purpose/render_soul_daily/settle_goal_outcome）。
  const READ_PATHS = ["/v1/purpose/persona", "/v1/purpose/goals", "/v1/purpose/thoughts"];
  const isRead = READ_PATHS.includes(path);
  if (req.method !== "POST" && !(isRead && req.method === "GET")) {
    json(res, 405, { error: "Method not allowed" }); return;
  }
  const body: Record<string, unknown> = req.method === "GET"
    ? (() => {
        const u = new URL(req.url ?? "", "http://localhost");
        const s = u.searchParams.get("scope");
        const out: Record<string, unknown> = {};
        if (s) out.scope = s;
        return out;
      })()
    : (await readBody(req)) as Record<string, unknown>;
  // 本地 purpose API 是 loopback 单机边界：宿主凭据必须获得该身份的明确授权。
  // malformed scope 不静默落默认人格（防跨宿主写错后仍显示正常）。
  const scope = scopeOf(body);
  if (!scope) { json(res, 400, { error: "valid purpose scope required" }); return; }
  // 本地 console 走主 scope；宿主按自身拓扑 scope 访问。白名单只约束身份名称，
  // 真正的授权来自认证 project 的 purposeScopeIds，不能由请求体自报。
  if (scope.type !== "agent" || !PURPOSE_SCOPE_IDS.has(scope.id)
      || !(ctx.purposeScopeIds ?? []).includes(scope.id)) {
    json(res, 403, { error: "purpose scope is not granted to the authenticated project" }); return;
  }
  // platform 暴露 memory 实例（purpose 复用既有存储，S2 purposeMemory 访问器）
  const memory = ctx.platform.purposeMemory();
  if (!memory) { json(res, 500, { error: "purpose: memory instance unavailable" }); return; }
  const pm = new PurposeManager(memory, scope);

  // GET 态（POST 读）
  if (path === "/v1/purpose/persona") {
    json(res, 200, await pm.getPersona()); return;
  }
  if (path === "/v1/purpose/thoughts") {
    json(res, 200, { thoughts: await pm.listThoughts() }); return;
  }
  if (path === "/v1/purpose/goals") {
    json(res, 200, { goals: await pm.listGoals() }); return;
  }

  // 写人格核心
  if (path === "/v1/purpose/persona/core") {
    const text = String(body.text ?? "").trim();
    if (!text) { json(res, 400, { error: "text required" }); return; }
    const rec = await pm.setPersonaCore(text);
    json(res, 200, { id: rec.id, importance: rec.importance }); return;
  }
  // 人格生长（复盘反哺）
  if (path === "/v1/purpose/persona/growth") {
    const trait = String(body.trait ?? "").trim();
    const evidence = String(body.evidence ?? "").trim();
    if (!trait || !evidence) { json(res, 400, { error: "trait and evidence required" }); return; }
    // 🔴 M2 值域闸（评审 dlg_dcaf8d22）：非字符串 sourceCore→400（禁 String 强转
    // 垃圾值落库）；白名单/归一在 manager 层，此处 typeof 守卫＋错误转 400。
    if (body.sourceCore !== undefined && body.sourceCore !== null && typeof body.sourceCore !== "string") {
      json(res, 400, { error: "sourceCore must be a string (workbuddy|dsh|unknown)" }); return;
    }
    try {
      const rec = await pm.addPersonaGrowth({ trait, evidence, experienceId: body.experienceId as string | undefined,
                                              sourceCore: body.sourceCore as string | undefined });
      json(res, 200, { id: rec.id }); return;
    } catch (e) {
      json(res, 400, { error: String((e as Error).message ?? e) }); return;
    }
  }
  // 人格信念：证据反思→立场链→真实任务验证；外部材料不能直接改人格。
  if (path === "/v1/purpose/persona/belief") {
    try {
      const b = await pm.addPersonaBelief({
        key: String(body.key ?? ""), statement: String(body.statement ?? ""),
        reflection: String(body.reflection ?? ""), appliesWhen: String(body.appliesWhen ?? ""),
        counterexample: String(body.counterexample ?? ""), uncertainty: String(body.uncertainty ?? ""),
        sourceId: String(body.sourceId ?? ""), evidence: body.evidence as never,
        expectedPreviousHash: body.expectedPreviousHash as string | undefined,
        verify: body.verify === true, verificationKey: body.verificationKey as string | undefined,
      });
      json(res, 200, b);
    } catch (e) { json(res, 422, { error: e instanceof Error ? e.message : "invalid belief" }); }
    return;
  }
  if (path === "/v1/purpose/persona/retract") {
    try {
      const b = await pm.retractPersonaBelief({ key: String(body.key ?? ""),
        expectedPreviousHash: String(body.expectedPreviousHash ?? ""), reason: String(body.reason ?? ""),
        evidence: body.evidence as never });
      json(res, 200, b);
    } catch (e) { json(res, 422, { error: e instanceof Error ? e.message : "invalid retraction" }); }
    return;
  }
  if (path === "/v1/purpose/persona/verify") {
    json(res, 200, await pm.verifyPersona()); return;
  }
  // 记惦记
  if (path === "/v1/purpose/thought") {
    const text = String(body.text ?? "").trim();
    if (!text) { json(res, 400, { error: "text required" }); return; }
    const need = WORK_NEEDS.includes(body.need as WorkNeed) ? (body.need as WorkNeed) : undefined;
    const t = await pm.addThought({ text, need, motivation: body.motivation as string | undefined, nextOpening: body.nextOpening as string | undefined, ttlDays: body.ttlDays as number | undefined });
    if (!t) { json(res, 422, { error: "thought rejected: incomplete fragment (B104 integrity gate)" }); return; }
    json(res, 200, t); return;
  }
  // 生成+评选目标（主动回合核心）
  if (path === "/v1/purpose/select") {
    const persona = await pm.getPersona();
    const materials = (Array.isArray(body.materials) ? body.materials : []) as { text: string; source: string; owner?: GoalOwner; at?: number; id?: string }[];
    const drives = pm.evolveDrives(persona, materials, Number(body.hoursSinceOwner) || 24);
    const dryRun = body.dryRun === true;
    // dry-run 只读：不得演化 drives、建/刷 goal 或延长 TTL（晨间预演不是生产写入）。
    if (!dryRun) {
      await pm.saveDrives(drives);
      const fresh = pm.formGoals(materials, drives);
      // 卡片只能消费保存并回读后的权威对象，不能用 fresh 的临时 ID。
      for (const g of fresh) await pm.saveGoal(g);
    }
    const candidates = await pm.listGoals();
    // listGoals 是最近更新降序；最近曝光窗口必须取列表头而非旧尾部。
    const selected = pm.selectGoal(candidates, candidates.slice(0, 5), drives);
    // 🔴 B130（评审 H3/H1）：响应 goals 按评分降序——morning_purpose 回退取次优
    // 而非池序（原池序＝更新降序，回退可能跳过次优）。recent 曝光窗口仍用池序头部，
    // rankGoals 只排序不改形（高风险变形仅在 selectGoal 最终选中时做）。
    // 🔴 批2 F1（选取算法 v2.1）：响应扩 goalScores [{id,w}]——tick selectionScore
    // 静态分消费既有 w（评分本体零改动）；新增字段向后兼容（旧消费侧忽略即可）。
    const scored = pm.rankGoalsScored(candidates, candidates.slice(0, 5), drives);
    const ranked = scored.map((s) => s.g);
    const goalScores = scored.map((s) => ({ id: s.g.id, w: Number(s.w.toFixed(6)) }));
    json(res, 200, { drives, goals: ranked, goalScores, selected, dryRun }); return;
  }
  // 回执学习
  if (path === "/v1/purpose/outcome") {
    const goalId = String(body.goalId ?? "");
    const receiptKey = String(body.receiptKey ?? "");
    const outcome = String(body.outcome ?? "") as "adopted" | "ignored" | "rejected" | "done" | "reopen";
    if (!goalId || !["adopted", "ignored", "rejected", "done", "reopen"].includes(outcome)) {
      json(res, 400, { error: "goalId and valid outcome required" }); return;
    }
    const goals = await pm.listGoals();
    const goal = goals.find((g) => g.id === goalId || (g.legacyIds ?? []).includes(goalId));
    if (!goal) { json(res, 404, { error: "goal not found" }); return; }
    // 即使调用方拿旧别名，也按当前权威记录查幂等键，避免回读失败后重试重复计数。
    // 🔴 2026-12-14 同族截断根治（评审📦-1）：幂等读回须全量，limit 5000 会使跌出窗口的 goal 回执误判
    const allRecords = await memory.list({ scopes: [scope] });
    const record = allRecords.find((r) => r.kind === "goal" && r.metadata?.goalId === goal.id);
    const previous = ((record?.metadata?.outcomeReceipts ?? []) as { key: string; outcome: string }[])
      .find((r) => r.key === receiptKey);
    if (previous) {
      if (previous.outcome !== outcome) { json(res, 409, { error: "receipt key already used with a different outcome" }); return; }
      json(res, 200, { ...goal, requestedGoalId: goalId, idempotent: true }); return;
    }
    try {
      const { goal: next, idempotent } = await pm.applyOutcome(goal, outcome, receiptKey);
      // 对 HTTP 调用方保持原 WorkGoal 字段兼容，并显式返回权威 ID/幂等结果。
      json(res, 200, { ...next, requestedGoalId: goalId, idempotent }); return;
    } catch (e) {
      json(res, 409, { error: e instanceof Error ? e.message : "outcome conflict" }); return;
    }
  }

  json(res, 404, { error: "Unknown purpose route" });
}
