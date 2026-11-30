/**
 * S2（2026-11-29）：动机层管理器 —— SurfCore 吸收（MIT Mieksido/surfcore）。
 *
 * 职责：人格（persona）/驱动（drives）/惦记（thoughts）/目标假设（goals）的
 * 状态读写＋回执学习＋候选评选。纯逻辑层复用 src/purpose/engine.js（零依赖移植），
 * 持久化全部经 LeafMem 既有记录（kind=identity/thought/goal），不建第二存储。
 *
 * 三层目标分工（SURFCORE_ABSORPTION_V2 §7A-5）：
 *   战略层 GOALS.md（小龙定，周/月）→ 动机层 goal 假设（本模块，日/小时）→ 执行层 BACKLOG。
 *
 * 工作域需求（替代 surfcore 社交九维）：learn/fix/improve/verify/share/create。
 * owner 区分：self（小虾）/owner（小龙）/automation（自动化任务）。
 */
import {
  normalizeDrives, deriveDrives, analyzePersona, needAffinity,
  textSimilarity, createPurposeState, normalizePurposeState,
  applyPurposeOutcome, planNextFire, evaluatePurposeTick,
  ensurePurposeSchedule, prunePurposeState, DEFAULT_PURPOSE_CONFIG,
} from "../purpose/engine.js";
import type { LeafMem } from "./memory.js";
import type { MemoryRecord, MemoryScope } from "./types.js";

/** 工作域需求维度（surfcore 九维的工作化映射）。 */
export const WORK_NEEDS = ["learn", "fix", "improve", "verify", "share", "create"] as const;
export type WorkNeed = (typeof WORK_NEEDS)[number];

export const WORK_NEED_LABELS: Record<WorkNeed, string> = {
  learn: "弄明白", fix: "修复", improve: "改进", verify: "验证", share: "分享", create: "创造",
};

/** 工作域默认驱动（基线倾向：验证/改进偏高，符合小虾严谨取证人格）。 */
export const WORK_DEFAULT_DRIVES: Record<WorkNeed, number> = {
  learn: 0.25, fix: 0.2, improve: 0.25, verify: 0.3, share: 0.15, create: 0.1,
};

/**
 * 🔴 2026-11-30 Q1 修机制空转：analyzePersona 来自移植的社交引擎（PURPOSE_NEEDS 九维：
 * play/learn/install/connect/care/share/identity/create/consume），而 drives 已换工作六维。
 * 原实现 bias 直接返回九维 → deriveDrives 取 bias[工作六维] 时 learn/share/create 外全为 undefined，
 * **人格特质对动机几乎无影响**（bias 地板空转）。此处做语义映射，让特质真正参与动机。
 * 映射依据：install(搭建/安装)→fix+improve；connect(连接/协作)→share；care(照护/守护)→verify；
 * identity(身份/自我)→learn；play(玩/探索)→create；consume(消费/吸收)→learn。
 */
export function biasToWorkNeeds(socialBias: Record<string, number>): Record<WorkNeed, number> {
  const g = (k: string): number => Number(socialBias?.[k]) || 0;
  return {
    learn: Math.max(g("learn"), g("identity"), g("consume")),
    fix: g("install"),
    improve: g("install"),
    verify: g("care"),
    share: Math.max(g("share"), g("connect")),
    create: Math.max(g("create"), g("play")),
  };
}

export type GoalOwner = "self" | "owner" | "automation";
export type GoalStatus = "hypothesis" | "active" | "confirmed" | "rejected" | "done" | "expired";

export interface WorkGoal {
  id: string;
  owner: GoalOwner;
  domain: WorkNeed;
  object: string;
  intent: string;
  confidence: number;
  value: number;
  urgency: number;
  risk: number;
  status: GoalStatus;
  evidence: { id?: string; text: string; source: string; at: number }[];
  /** 战略层对齐（GOALS.md G1-G5），value 加分依据。 */
  alignsTo?: string;
  attempts: number;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface WorkThought {
  id: string;
  text: string;
  need: WorkNeed | "";
  motivation: string;
  hits: number;
  /** 下次怎么接（conversation-closure nextOpening 借鉴）。 */
  nextOpening: string;
  createdAt: number;
  expiresAt: number;
}

export interface PersonaState {
  /** 稳定特质（persona-core，pinned）。 */
  core: string;
  /** 人格先验 bias（analyzePersona 产出，deriveDrives 地板）。 */
  bias: Record<string, number>;
  /** 当前驱动向量。 */
  drives: Record<WorkNeed, number>;
  drivesAt: number;
  lastEmotion: string;
}

const clamp01 = (v: number, fb = 0) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fb);

/** 工作域需求亲和（词表映射，surfcore NEED_WORDS 的工作化）。 */
/**
 * B104（2026-11-30）：惦记素材完整性守卫 —— 碎片不得入 thought。
 * 根因：thought_extract_hook 固定 ±30/60 字符窗口从 markdown 表格/代码块/日志里
 * 截出残片（以 | # ` 开头、含换行表格行、截断头尾），写入方与消费方皆无闸 →
 * 晨间卡片 intent 选中乱码片段打扰小龙。
 * 判据（结构规则，非词表）：
 *   - 最小长度 ≥16（去掉首尾空白后）
 *   - 禁 markdown 结构残片：表格行 |、代码围栏 ```、标题 #、列表符 - 开头
 *   - 禁截断头尾：以半截标点/连接词开头（」）】、…，的/和/与/或）或以未闭合引号结尾
 *   - 禁多行表格/代码（含 \n| 或 \n``` 或 ≥2 个换行）
 *   - 须含至少一个完整子句（有句末标点 ，。！？；或长度≥24 的连续中文）
 * 返回 {ok, reason}；调用方据此拒绝写入并留痕。
 */
export function thoughtIntegrityCheck(text: string): { ok: boolean; reason: string } {
  const t = String(text ?? "").trim();
  if (t.length < 16) return { ok: false, reason: "too-short(<16)" };
  // markdown 结构残片开头
  if (/^[|`#>\-•·]/.test(t)) return { ok: false, reason: "markdown-fragment-head" };
  // 截断头：小写字母/文件名尾开头（ear_dups/I 具体报错/.md`）＝从更长串中间截出
  if (/^[a-z_]{2,}[`/]/.test(t)) return { ok: false, reason: "truncated-head-identifier" };
  if (/^\.[a-z]{1,4}[`/]/.test(t)) return { ok: false, reason: "truncated-head-filename" };
  if (/^[A-Z]\s+[\u4e00-\u9fff]/.test(t) && /^[A-Z]\s/.test(t) && !/^[A-Z][a-z]/.test(t)) return { ok: false, reason: "truncated-head-single-capital" };
  if (/^[\]）】」』”’…，、]/.test(t)) return { ok: false, reason: "truncated-head" };
  // 截断头：以数字/日期残片开头（2-03**）＝从更长串中间截出）或未闭合 markdown 强调
  if (/^\d{1,4}[-/月日)）]/.test(t)) return { ok: false, reason: "truncated-head-number" };
  const asterisks = (t.match(/\*\*/g) ?? []).length;
  if (asterisks % 2 === 1) return { ok: false, reason: "unclosed-markdown-bold" };
  // 截断头助词：仅匹配真正不能起句的助词/连词（这/那/此/该/本 是合法指示代词起句，排除）
  if (/^(的|和|与|或|了|着|过|把|被|并|而|但|却|就|才|又|也|都|还|更|及|等|之)/.test(t)) return { ok: false, reason: "truncated-head-particle" };
  // 多行表格/代码块
  const newlines = (t.match(/\n/g) ?? []).length;
  if (newlines >= 2) return { ok: false, reason: "multiline-block" };
  if (/\n\s*\|/.test(t) || t.includes("```")) return { ok: false, reason: "table-or-code" };
  // 表格行特征（≥2 个 | 分隔）
  if ((t.match(/\|/g) ?? []).length >= 2) return { ok: false, reason: "table-row" };
  // 截断尾：未闭合引号/括号
  const openQuotes = (t.match(/[「『（(【\[]/g) ?? []).length;
  const closeQuotes = (t.match(/[」』）)】\]]/g) ?? []).length;
  if (openQuotes > closeQuotes) return { ok: false, reason: "unclosed-quote-tail" };
  // 完整子句：有句末/句中停顿标点（，。！？；、!?;,）或足够长的连续中文。
  // 中文短句常无句末标点（"门禁黄灯还没处理，下次要查backlog扫描"），逗号即子句边界。
  const hasClauseEnd = /[。！？；，、!?;,]/.test(t);
  const cjkRun = (t.match(/[\u4e00-\u9fff]{24,}/) ?? []).length > 0;
  if (!hasClauseEnd && !cjkRun) return { ok: false, reason: "no-complete-clause" };
  // 🔴 2026-11-30 Q2 补性质闸（B104 只修结构碎片，漏「完整但不是惦记」）：
  //    元话语＝助手自己的流程回执/登记话术（"已登记 owner=… due=…"、"这条是我主动单列的"），
  //    结构完整却不含用户意图或待办实质，进惦记池会让晨间卡片拿助手回执当建议素材。
  if (/^已(登记|记录|同步|完成|闭环|推送|归档)/.test(t) && /owner=|due=|下一步并入|销项/.test(t)) {
    return { ok: false, reason: "meta-receipt-not-thought" };
  }
  if (/这条是我主动单列的|不做脚注处理|按纪律登记/.test(t)) {
    return { ok: false, reason: "meta-discourse" };
  }
  return { ok: true, reason: "" };
}

export function workNeedAffinity(text: string): Record<WorkNeed, number> {
  const t = String(text ?? "").toLowerCase();
  const words: Record<WorkNeed, string[]> = {
    learn: ["为什么", "原理", "怎么", "调研", "学习", "弄明白", "教程", "文档", "机制", "根因"],
    fix: ["修复", "bug", "错误", "故障", "失败", "报错", "缺陷", "修", "排查", "异常"],
    improve: ["改进", "优化", "提升", "增强", "完善", "重构", "升级", "更好", "效率"],
    verify: ["验证", "验收", "测试", "核对", "确认", "判据", "门禁", "复验", "证据", "抽查"],
    share: ["分享", "汇报", "总结", "告诉", "推送", "报告", "发现", "值得"],
    create: ["创建", "新建", "设计", "写", "构建", "生成", "方案", "插件", "技能"],
  };
  const out = {} as Record<WorkNeed, number>;
  for (const need of WORK_NEEDS) {
    let hits = 0;
    for (const w of words[need]) if (t.includes(w)) hits += 1;
    out[need] = Math.min(1, hits / 2.5);
  }
  return out;
}

/** 目标假设 id（内容指纹，同 surfcore hashId 思路）。 */
function goalId(owner: string, domain: string, object: string, intent: string): string {
  const s = `${owner}|${domain}|${object}|${intent}`;
  let h = 2166136261;
  for (const ch of s) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 16777619); }
  return `g-${(h >>> 0).toString(36)}`;
}

export class PurposeManager {
  constructor(private readonly memory: LeafMem, private readonly scope: MemoryScope) {}

  // ── 人格状态（identity kind 专用记录） ──────────────────────────────────

  /** 读人格状态（persona-core/drives 记录聚合）。 */
  async getPersona(): Promise<PersonaState> {
    const records = await this.memory.list({ scopes: [this.scope], limit: 5000 });
    let core = "";
    let drives = { ...WORK_DEFAULT_DRIVES };
    let drivesAt = 0;
    let lastEmotion = "";
    for (const r of records) {
      if (r.kind !== "identity") continue;
      const role = (r.metadata?.personaRole as string) ?? "";
      if (role === "core") core = r.content;
      if (role === "drives") {
        const d = r.metadata?.drives as Record<string, number> | undefined;
        if (d) { drives = { ...drives, ...d } as Record<WorkNeed, number>; drivesAt = Number(r.metadata?.drivesAt) || 0; lastEmotion = (r.metadata?.lastEmotion as string) ?? ""; }
      }
    }
    const persona = analyzePersona(core);
    // bias 映射到工作六维（原返回社交九维致 bias 地板空转，见 biasToWorkNeeds 注释）
    return { core, bias: biasToWorkNeeds(persona.bias), drives, drivesAt, lastEmotion };
  }

  /** 写人格核心（pinned，变更前 changelog 快照——借 character-persona epoch 思想）。 */
  async setPersonaCore(text: string): Promise<MemoryRecord> {
    const existing = await this.findPersonaRecord("core");
    if (existing) {
      const updated = await this.memory.update(existing.id, {
        content: text,
        metadata: { ...(existing.metadata ?? {}), personaRole: "core", personaSnapshotAt: new Date().toISOString() },
      });
      if (updated) return updated;
    }
    return this.memory.remember({
      scope: this.scope, kind: "identity", content: text,
      summary: "人格核心（persona-core）", importance: 0.9,
      tags: ["pinned", "persona"], metadata: { personaRole: "core" }, dedupe: false,
    });
  }

  /** 更新驱动状态（deriveDrives 后落盘）。 */
  async saveDrives(drives: Record<WorkNeed, number>, lastEmotion = ""): Promise<void> {
    const existing = await this.findPersonaRecord("drives");
    const meta = { personaRole: "drives", drives, drivesAt: Date.now(), lastEmotion };
    if (existing) {
      await this.memory.update(existing.id, { metadata: { ...(existing.metadata ?? {}), ...meta }, content: `驱动状态：${WORK_NEEDS.map((n) => `${WORK_NEED_LABELS[n]}${Math.round((drives[n] ?? 0) * 100)}%`).join(" ")}` });
    } else {
      await this.memory.remember({
        scope: this.scope, kind: "identity", content: `驱动状态：${WORK_NEEDS.map((n) => `${WORK_NEED_LABELS[n]}${Math.round((drives[n] ?? 0) * 100)}%`).join(" ")}`,
        summary: "人格驱动状态（persona-drives）", importance: 0.6,
        tags: ["persona"], metadata: meta, dedupe: false,
      });
    }
  }

  private async findPersonaRecord(role: string): Promise<MemoryRecord | undefined> {
    const records = await this.memory.list({ scopes: [this.scope], limit: 5000 });
    return records.find((r) => r.kind === "identity" && r.metadata?.personaRole === role);
  }

  /** 人格生长条目（经历→特质，复盘反哺入口）。 */
  async addPersonaGrowth(input: { trait: string; evidence: string; experienceId?: string }): Promise<MemoryRecord> {
    return this.memory.remember({
      scope: this.scope, kind: "identity",
      content: `人格生长：${input.trait}\n证据：${input.evidence}`,
      summary: `人格生长｜${input.trait.slice(0, 40)}`,
      importance: 0.7, tags: ["persona", "persona-growth"],
      metadata: { personaRole: "growth", experienceId: input.experienceId ?? "", grownAt: new Date().toISOString() },
      dedupe: false,
    });
  }

  // ── 惦记（thought kind） ────────────────────────────────────────────────

  /** 记惦记（重复提及 hits+1 而非新建，textSimilarity≥0.7 去重）。 */
  async addThought(input: { text: string; need?: WorkNeed; motivation?: string; nextOpening?: string; ttlDays?: number }): Promise<WorkThought | null> {
    // B104 入口完整性守卫：碎片拒绝写入（返回 null，调用方留痕）。
    const integrity = thoughtIntegrityCheck(input.text);
    if (!integrity.ok) {
      process.stderr.write(`[purpose] addThought rejected (${integrity.reason}): ${String(input.text).slice(0, 40)}\n`);
      return null;
    }
    const now = Date.now();
    const existing = await this.listThoughts();
    const dup = existing.find((t) => textSimilarity(t.text, input.text) >= 0.7);
    if (dup) {
      const rec = await this.findThoughtRecord(dup.id);
      if (rec) {
        const hits = Math.min(99, (dup.hits ?? 1) + 1);
        await this.memory.update(rec.id, { metadata: { ...(rec.metadata ?? {}), thoughtHits: hits, lastSeenAt: now } });
        return { ...dup, hits };
      }
    }
    const ttl = Math.max(1, input.ttlDays ?? 14) * 86_400_000;
    const thought: WorkThought = {
      id: `t-${goalId("thought", input.need ?? "", "", input.text)}`,
      text: input.text.slice(0, 200), need: input.need ?? "", motivation: input.motivation ?? "",
      hits: 1, nextOpening: (input.nextOpening ?? "").slice(0, 120),
      createdAt: now, expiresAt: now + ttl,
    };
    await this.memory.remember({
      scope: this.scope, kind: "thought", content: thought.text,
      summary: `惦记｜${thought.text.slice(0, 40)}`, importance: 0.65,
      tags: ["thought"], metadata: { thoughtId: thought.id, thoughtNeed: thought.need, thoughtMotivation: thought.motivation, thoughtHits: 1, nextOpening: thought.nextOpening, expiresAt: thought.expiresAt },
      dedupe: false,
    });
    return thought;
  }

  async listThoughts(): Promise<WorkThought[]> {
    // 用 list+kind 过滤（search 语义召回会漏低相关记录，状态枚举必须全量）
    const records = await this.memory.list({ scopes: [this.scope], limit: 5000 });
    const now = Date.now();
    const out: WorkThought[] = [];
    for (const r of records) {
      if (r.kind !== "thought") continue;
      const m = r.metadata ?? {};
      const expiresAt = Number(m.expiresAt) || 0;
      if (expiresAt && expiresAt <= now) continue;
      out.push({
        id: (m.thoughtId as string) ?? r.id, text: r.content,
        need: (m.thoughtNeed as WorkNeed) ?? "", motivation: (m.thoughtMotivation as string) ?? "",
        hits: Number(m.thoughtHits) || 1, nextOpening: (m.nextOpening as string) ?? "",
        createdAt: Date.parse(r.createdAt), expiresAt,
      });
    }
    return out.sort((a, b) => b.hits - a.hits || b.createdAt - a.createdAt);
  }

  private async findThoughtRecord(thoughtId: string): Promise<MemoryRecord | undefined> {
    const records = await this.memory.list({ scopes: [this.scope], limit: 5000 });
    return records.find((r) => r.kind === "thought" && r.metadata?.thoughtId === thoughtId);
  }

  // ── 目标假设（goal kind） ───────────────────────────────────────────────

  /** 生成目标假设（素材→工作域需求→归属/置信度/风险）。 */
  formGoals(materials: { text: string; source: string; owner?: GoalOwner; at?: number; id?: string }[], drives: Record<WorkNeed, number>): WorkGoal[] {
    const now = Date.now();
    const out: WorkGoal[] = [];
    for (const m of materials.slice(0, 24)) {
      // B104：thought 来源素材须过完整性守卫（碎片不得生成 goal）；
      // BACKLOG/GOALS 来源是结构化台账文本，不受自然语言完整性判据约束。
      if (m.source === "thought" && !thoughtIntegrityCheck(m.text).ok) continue;
      // 🔴 2026-11-30 Q2：元话语闸对**所有来源**生效（原只查 thought，backlog/goals 豁免
      //    给了助手回执后门——实证 goal fb478683「已登记 owner=… due=…」进池）。
      //    结构碎片仍豁免结构化来源（backlog 表格合法），但「回执当目标」任何来源都不合法。
      if (/^已(登记|记录|同步|完成|闭环|推送|归档)/.test(m.text.trim())
          && /owner=|due=|下一步并入|销项/.test(m.text)) continue;
      if (/这条是我主动单列的|不做脚注处理|按纪律登记/.test(m.text)) continue;
      const aff = workNeedAffinity(m.text);
      let best: WorkNeed = "share"; let bestScore = -1;
      for (const n of WORK_NEEDS) { const s = aff[n] * (0.35 + (drives[n] ?? 0)); if (s > bestScore) { bestScore = s; best = n; } }
      if (bestScore <= 0) continue;
      const owner: GoalOwner = m.owner ?? "self";
      const selfRelevance = owner === "self" ? 1 : owner === "owner" ? 0.5 : 0.3;
      const credibility = owner === "owner" ? 0.9 : owner === "self" ? 0.8 : 0.5;
      const confidence = clamp01(0.15 + 0.22 * selfRelevance + 0.1 * credibility + 0.08 * (drives[best] ?? 0), 0.3);
      const value = clamp01(0.3 + 0.35 * (drives[best] ?? 0) + 0.2 * selfRelevance, 0.4);
      const risk = best === "fix" || best === "create" ? 0.3 : 0.1;
      const object = m.text.slice(0, 32);
      out.push({
        id: goalId(owner, best, object, m.text.slice(0, 60)),
        owner, domain: best, object, intent: m.text.slice(0, 120),
        confidence, value, urgency: owner === "owner" ? 0.5 : 0.2, risk,
        status: "hypothesis",
        evidence: [{ id: m.id, text: m.text.slice(0, 120), source: m.source, at: m.at ?? now }],
        attempts: 0, createdAt: now, lastSeenAt: now, expiresAt: now + 7 * 86_400_000,
      });
    }
    // 同 id 去重（同素材同域）
    const seen = new Set<string>();
    return out.filter((g) => (seen.has(g.id) ? false : (seen.add(g.id), true))).slice(0, 12);
  }

  /** 评选：置信度/价值/风险加权＋战略对齐加分＋需求轮换防单曲循环。 */
  selectGoal(goals: WorkGoal[], recent: WorkGoal[], drives: Record<WorkNeed, number>): WorkGoal | null {
    const active = goals.filter((g) => !["rejected", "done", "expired"].includes(g.status));
    if (active.length === 0) return null;
    const recentNeeds = recent.slice(-3).map((g) => g.domain);
    const scored = active.map((g) => {
      let w = 0.55 + g.confidence * 0.7 + g.value * 0.35 - g.risk * 0.25;
      w *= 0.65 + 0.55 * (drives[g.domain] ?? 0);
      if (g.alignsTo) w *= 1.2; // 战略层对齐加分
      if (recentNeeds.includes(g.domain)) w *= 0.72; // 轮换
      // 🔴 高风险硬闸（S6 验收补，2026-11-29）：risk≥0.5 的 fix/create  goal 强制降为
      // 建议态（domain 改 share/verify），不能擅自执行——surfcore「高风险只能问」同构。
      // 原注释承诺但无代码＝缺口；morning_purpose 建议态是下游兜底，此处是源头硬闸。
      if (g.risk >= 0.5 && (g.domain === "fix" || g.domain === "create")) {
        g = { ...g, domain: "share", intent: `【建议·高风险】${g.intent}` };
        w *= 0.6; // 高风险建议降权，不优先推送
      }
      return { g, w };
    });
    scored.sort((a, b) => b.w - a.w);
    return scored[0]?.g ?? null;
  }

  /** 回执学习（小龙采纳/忽略/纠正→置信度±、状态迁移）。 */
  async applyOutcome(goal: WorkGoal, outcome: "adopted" | "ignored" | "rejected" | "done"): Promise<WorkGoal> {
    const next = { ...goal, attempts: goal.attempts + 1, lastSeenAt: Date.now() };
    if (outcome === "adopted") { next.confidence = Math.min(0.95, goal.confidence + 0.03); next.status = "confirmed"; }
    else if (outcome === "ignored") { next.confidence = Math.max(0.05, goal.confidence - 0.01); }
    else if (outcome === "rejected") { next.confidence = Math.max(0.05, goal.confidence - 0.03); next.status = "rejected"; }
    else if (outcome === "done") { next.status = "done"; }
    await this.saveGoal(next);
    return next;
  }

  async saveGoal(goal: WorkGoal): Promise<void> {
    const records = await this.memory.list({ scopes: [this.scope], limit: 5000 });
    const existing = records.find((r) => r.kind === "goal" && r.metadata?.goalId === goal.id);
    const meta = { goalId: goal.id, goalOwner: goal.owner, goalDomain: goal.domain, goalStatus: goal.status, confidence: goal.confidence, value: goal.value, urgency: goal.urgency, risk: goal.risk, attempts: goal.attempts, alignsTo: goal.alignsTo ?? "", expiresAt: goal.expiresAt };
    if (existing) {
      await this.memory.update(existing.id, { metadata: { ...(existing.metadata ?? {}), ...meta }, content: goal.intent });
    } else {
      await this.memory.remember({
        scope: this.scope, kind: "goal", content: goal.intent,
        summary: `目标假设｜${WORK_NEED_LABELS[goal.domain]}｜${goal.object.slice(0, 30)}`,
        importance: 0.6, tags: ["goal"], metadata: meta, dedupe: false,
      });
    }
  }

  async listGoals(): Promise<WorkGoal[]> {
    const records = await this.memory.list({ scopes: [this.scope], limit: 5000 });
    const now = Date.now();
    const out: WorkGoal[] = [];
    for (const r of records) {
      if (r.kind !== "goal") continue;
      const m = r.metadata ?? {};
      const expiresAt = Number(m.expiresAt) || 0;
      const status = (m.goalStatus as GoalStatus) ?? "hypothesis";
      if (expiresAt && expiresAt <= now && status === "hypothesis") continue;
      out.push({
        id: (m.goalId as string) ?? r.id, owner: (m.goalOwner as GoalOwner) ?? "self",
        domain: (m.goalDomain as WorkNeed) ?? "share", object: r.content.slice(0, 32), intent: r.content,
        confidence: Number(m.confidence) || 0.3, value: Number(m.value) || 0.4,
        urgency: Number(m.urgency) || 0.2, risk: Number(m.risk) || 0.1,
        status, evidence: [], alignsTo: (m.alignsTo as string) || undefined,
        attempts: Number(m.attempts) || 0, createdAt: Date.parse(r.createdAt), lastSeenAt: Date.parse(r.updatedAt), expiresAt,
      });
    }
    return out;
  }

  // ── 驱动演化（deriveDrives 工作域包装） ─────────────────────────────────

  /** 演化驱动：时间衰减＋人格 bias 地板＋素材推高＋满足回落。 */
  evolveDrives(state: PersonaState, materials: { text: string }[], hoursSinceOwner: number): Record<WorkNeed, number> {
    const now = Date.now();
    const hours = state.drivesAt > 0 ? Math.min(72, (now - state.drivesAt) / 3_600_000) : 0;
    const decay = Math.pow(0.5, hours / 8);
    const next = { ...WORK_DEFAULT_DRIVES };
    for (const n of WORK_NEEDS) {
      next[n] = WORK_DEFAULT_DRIVES[n] + ((state.drives[n] ?? WORK_DEFAULT_DRIVES[n]) - WORK_DEFAULT_DRIVES[n]) * decay;
      // 人格 bias 地板（min(0.3,bias) 防累加爆炸，原样移植）
      const bias = Number(state.bias?.[n]) || 0;
      if (bias > 0) next[n] = Math.min(1, Math.max(next[n], WORK_DEFAULT_DRIVES[n] + Math.min(0.3, bias)));
      // 素材推高
      for (const m of materials.slice(0, 24)) {
        const aff = workNeedAffinity(m.text);
        next[n] = Math.min(1, next[n] + aff[n] * 0.045);
      }
    }
    return next;
  }
}
