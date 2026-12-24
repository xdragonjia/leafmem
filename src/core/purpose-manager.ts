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
  // 🔴 B129（评审 O1）：删 normalizeDrives/deriveDrives 死 import——工作 drives
  // 走 evolveDrives（按 WORK_NEEDS 遍历），不得过社交九维 normalizeDrives（会丢
  // audit 维，重演 11-30 bias 地板空转）。守卫测试见 s2-purpose-manager.test.ts。
  // Phase 13（2026-12-17）：同族未用 import 清理——原另 8 个 engine 符号零消费，已删。
  analyzePersona, textSimilarity,
} from "../purpose/engine.js";
import type { LeafMem } from "./memory.js";
import type { MemoryRecord, MemoryScope } from "./types.js";

/** 工作域需求维度（surfcore 九维的工作化映射）。 */
export const WORK_NEEDS = ["learn", "fix", "improve", "verify", "share", "create", "audit"] as const;
export type WorkNeed = (typeof WORK_NEEDS)[number];

export const WORK_NEED_LABELS: Record<WorkNeed, string> = {
  learn: "弄明白", fix: "修复", improve: "改进", verify: "验证", share: "分享", create: "创造",
  audit: "审计存量",
};

/** 工作域默认驱动。🔴 B129（2026-12-06 小龙战略裁定「向内怀疑优先」）：
 * audit 基线 0.35 最高——存量不出问题＞新功能；audit 解决过程完整走十步⊇learn。 */
export const WORK_DEFAULT_DRIVES: Record<WorkNeed, number> = {
  learn: 0.25, fix: 0.2, improve: 0.25, verify: 0.3, share: 0.15, create: 0.1,
  audit: 0.35,
};

/**
 * 🔴 2026-11-30 Q1 修机制空转：analyzePersona 来自移植的社交引擎（PURPOSE_NEEDS 九维：
 * play/learn/install/connect/care/share/identity/create/consume），而 drives 已换工作七维（B129 加 audit）。
 * 原实现 bias 直接返回九维 → deriveDrives 取 bias[工作维] 时 learn/share/create 外全为 undefined，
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
    // B129：审计存量＝关心(care)＋装维(install)的社交引擎近邻映射。
    audit: Math.max(g("care"), g("install")),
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
  /** 稳定业务身份；domain、素材日更措辞均不参与。 */
  goalKey?: string;
  /** 历史卡片生成的错误/旧格式 ID，只用于回执别名解析。 */
  legacyIds?: string[];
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

export interface PersonaBelief {
  /** 稳定对象键：对象.方面；不是每读一篇就新增一条特质。 */
  key: string;
  statement: string;
  appliesWhen: string;
  counterexample: string;
  uncertainty: string;
  /** 只认自己的反思/回应，不认材料原句或视频指令。 */
  reflection: string;
  sourceId: string;
  evidence: { id?: string; text: string; source: string; at: number }[];
  revision: number;
  previousHash: string;
  hash: string;
  status: "tentative" | "consolidated" | "revised" | "retracted";
  /** 真实任务/回执验证次数；阅读次数不算。 */
  verifications: number;
  /** consolidated 所需的独立任务证据；两次同一事件重放不算。 */
  verificationKeys?: string[];
  /** 撤回原因与证据；旧版本不删除，读取侧排除。 */
  retractionReason?: string;
  retractionEvidence?: { id?: string; text: string; source: string; at: number }[];
  createdAt: number;
  updatedAt: number;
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
  beliefs: PersonaBelief[];
  chainHead: string;
}

const clamp01 = (v: number, fb = 0) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fb);
const personaDigest = (text: string): string => fnv(text) + fnv(text.split("").reverse().join(""));
const BELIEF_KEY = /^[\p{L}\p{N}_-]{1,48}[.·：:][\p{L}\p{N}_ -]{1,96}$/u;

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
  // 🔴 2026-12-07 假阳性修复：「把/被」移出黑名单——二者可合法起处置祈使句
  //    （「把现有门禁断言逐条映射成…」「被判为碎片的合法问句应复核」），
  //    原正则把 B104 学习惦记整句误杀（reason=truncated-head-particle）。
  //    仅保留纯结构助词/连词（不能独立起句），把/被交回后段完整子句判据兜底。
  if (/^(的|和|与|或|了|着|过|并|而|但|却|就|才|又|也|都|还|更|及|等|之)/.test(t)) return { ok: false, reason: "truncated-head-particle" };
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
  // 🔴 2026-12-17 B259 性质闸扩两形态（12-15 实证 t-g-ihl8ay/t-g-abkz92 助手回执入池）：
  //    疑问语气排除（独立评审 dlg_39950058 F1/F2，2026-12-17）：真问句是惦记池本体素材，
  //    「这是测试性质的数据吗」「等 canary 完成后要不要裁 decay」被声明/回执形态确定性误杀
  //    ＝失忆回归。问句标记（吗/要不要/是否/是不是/？?）同现即放行——回执仿冒问句属
  //    概率边界（B268 分级低危观察，禁无限追补）。
  const isQuestion = /(吗|要不要|是否|是不是|[？?])/.test(t);
  //    ①测试声明＝句首系词＋「测试性/用于测试」（声明形态标记，非裸「测试」前缀——
  //      s6 推演抓出「这是测试环境的生产数据吗」真问句会被裸前缀误杀，收窄为声明标记）。
  //      负例「测试覆盖率怎么算」不以 这是/这条是 起句，不误杀。
  if (!isQuestion && /^这(是|条是|次是)(一[个条次])?(用于测试|测试性)/.test(t)) {
    return { ok: false, reason: "meta-test-declaration" };
  }
  //    ②等待回执＝「等＋回报名词＋到达后/后按」三要素同现的流程回执结构；
  //      纯「下一步要修 X」无等待结构不拦（既有正例「下一步裁定」回归保绿）。
  if (!isQuestion
      && /^(下一步|接下来|后续)?(就)?等[^。？]{0,60}(回报|回执|复审|评审结果|结果到达|完成)/.test(t)
      && /(到达后|完成后|回报后|后按|再按|按其结论)/.test(t)) {
    return { ok: false, reason: "meta-await-receipt" };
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
    // B129：audit 词表含真实巡检信号词（评审 F2：原理想词表与真实 ALERT 脱节，
    // 5 条真实 ALERT 仅 1 条路由 audit；补回归/停滞/不可达等真实信号词）。
    audit: ["巡检", "审计", "存量", "怀疑", "质检", "遗漏", "盲区", "没发现", "一直在跑",
            "看起来正常", "为什么没", "内容级", "完整性", "回归", "停滞", "未刷新",
            "不可达", "须查", "复发", "零增长", "陈旧", "到达率"],
  };
  const out = {} as Record<WorkNeed, number>;
  for (const need of WORK_NEEDS) {
    let hits = 0;
    for (const w of words[need]) if (t.includes(w)) hits += 1;
    out[need] = Math.min(1, hits / 2.5);
  }
  return out;
}

/** FNV-1a 32bit 指纹（同 surfcore hashId 思路）。 */
function fnv(s: string): string {
  let h = 2166136261;
  for (const ch of s) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

/**
 * 🔴 B140（B104→B129→B140 同族第三轮）：句界收尾截断，禁句中硬截断。
 * ≤limit 原样；超长优先按强句读（。！？；!?;\n）收尾，无强句读退逗号（，,）；
 * 句读位置<40字或无句读→保留全文但受绝对硬上限 hardCap 约束（评审 Y5：
 * 无句读保留全文不是长度兜底，数千字日志串须硬截＋显式省略标记）。
 * 与消费侧 morning_purpose.py _clip_intent 同口径（设计 D2）。
 */
export function clipAtSentence(text: string, limit: number, hardCap: number): string {
  const t = String(text ?? "").trim();
  if (t.length <= limit) return t;
  const head = t.slice(0, limit);
  let cut = -1;
  const strong = /[。！？；!?;\n]/g;
  for (const m of head.matchAll(strong)) cut = m.index! + 1;
  if (cut < 40) {
    cut = -1;
    const weak = /[，,]/g;
    for (const m of head.matchAll(weak)) cut = m.index! + 1;
  }
  if (cut >= 40) return head.slice(0, cut).trimEnd();
  // 无可用句读：保留全文但受硬上限（可读性优先于 limit，硬上限优先于可读性）
  if (t.length <= hardCap) return t;
  return t.slice(0, hardCap) + "…（超长截断）";
}

/** 目标公开 ID 只由稳定业务身份派生，禁止 domain/object 等易变字段进入。 */
function goalId(owner: string, _domain: string, _object: string, intent: string): string {
  return `g-${fnv(goalIdentityKey(owner, intent))}`;
}

/**
 * 🔴 2026-11-30 Q3 目标身份去漂移：同一目标不得因域漂移/素材文本日更而重复建卡。
 * 根因（实证 13 条 goal 含 2 组重复）：① 域由「词表亲和×drives」决定，全零亲和兜底
 * share，同素材跨次跑可落不同域（B98 learn+verify、G2 create+fix），而 id 含域；
 * ② 晨间素材把 BACKLOG「最近动作」列（每日变化）拼进文本 → intent 变 → id 变。
 * 稳定身份＝台账锚点（**B60**／G2）；无锚点素材用清洗后文本指纹（去 markdown 噪音）。
 * 域只作分类标签、不参与身份（saveGoal 合并时保留既有域，防卡片编号跨日漂移）。
 */
export function goalIdentityKey(owner: string, text: string): string {
  const anchor = /\*\*(B\d+)\*\*/.exec(text) ?? /(?:^|[^A-Za-z0-9])(G\d+)(?=[：:*\s]|$)/.exec(text);
  let base = anchor ? anchor[1]! : String(text ?? "").replace(/\s*[（(]\d{1,2}[-/]\d{1,2}[^（）()]*[）)]\s*$/, "").replace(/[*`#>]/g, "").replace(/\s+/g, " ").trim();
  // Q3b：thought 流素材带动态主题前缀（「学习 AI记忆与人格：」随会话变化）——
  // 身份取核心问句（前缀后≥12字），同问句跨主题不建新卡；短正文不剥（防误吞）。
  if (!anchor) {
    const m = /^[\u4e00-\u9fffA-Za-z0-9 /]{2,24}[：:]\s*(.{12,})$/.exec(base);
    if (m) base = m[1]!;
  }
  return `k-${fnv(`${owner}|${base.toLowerCase()}`)}`;
}

export class PurposeManager {
  constructor(private readonly memory: LeafMem, private readonly scope: MemoryScope) {}

  // ── 人格状态（identity kind 专用记录） ──────────────────────────────────

  /** 读人格状态（persona-core/drives 记录聚合）。 */
  async getPersona(): Promise<PersonaState> {
    const records = await this.memory.list({ scopes: [this.scope] });
    let core = "";
    let drives = { ...WORK_DEFAULT_DRIVES };
    // 旧自由文本情绪不是经证实的人格状态：只读兼容存储，不向任何当前提示暴露。
    let drivesAt = 0;
    const beliefs: PersonaBelief[] = [];
    for (const r of records) {
      if (r.kind !== "identity") continue;
      const role = (r.metadata?.personaRole as string) ?? "";
      if (role === "core") core = r.content;
      if (role === "drives") {
        const d = r.metadata?.drives as Record<string, number> | undefined;
        if (d) { drives = { ...drives, ...d } as Record<WorkNeed, number>; drivesAt = Number(r.metadata?.drivesAt) || 0; }
      }
      if (role === "belief" && r.metadata?.belief) beliefs.push(r.metadata.belief as PersonaBelief);
    }
    const latestByKey = new Map<string, PersonaBelief>();
    for (const b of beliefs) {
      const old = latestByKey.get(b.key);
      if (!old || b.revision > old.revision) latestByKey.set(b.key, b);
    }
    const active = [...latestByKey.values()].filter((b) => b.status !== "retracted").sort((a, b) => b.updatedAt - a.updatedAt);
    const head = active.length ? active.reduce((x, y) => x.updatedAt > y.updatedAt ? x : y).hash : "";
    const persona = analyzePersona(core);
    // bias 映射到工作七维（原返回社交九维致 bias 地板空转，见 biasToWorkNeeds 注释）
    return { core, bias: biasToWorkNeeds(persona.bias), drives, drivesAt, lastEmotion: "", beliefs: active, chainHead: head };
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

  /** 更新驱动状态（deriveDrives 后落盘）。情绪不是可自由写入的人格字段。 */
  async saveDrives(drives: Record<WorkNeed, number>): Promise<void> {
    const existing = await this.findPersonaRecord("drives");
    const meta = { personaRole: "drives", drives, drivesAt: Date.now(), lastEmotion: "" };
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
    const records = await this.memory.list({ scopes: [this.scope] });
    return records.find((r) => r.kind === "identity" && r.metadata?.personaRole === role);
  }

  /** 人格生长条目（经历→特质，复盘反哺入口）。
   * 🔴 R10 来源核（B236④，v2 漏点7）：sourceCore 标注产出核（workbuddy/dsh）——
   * 两核经历回灌同一底座，但「这条特质是哪个核的经历长出来的」须可审计。
   * 可选＋缺省 unknown（诚实标注禁猜核：调用方未声明时不冒充任何核）。 */
  async addPersonaGrowth(input: { trait: string; evidence: string; experienceId?: string; sourceCore?: string }): Promise<MemoryRecord> {
    // 🔴 M2 值域闸（评审 dlg_dcaf8d22）：白名单 {workbuddy, dsh, unknown}——
    // 本机 harness 数=2（v2 设计权威），新增核＝设计变更时扩白名单。
    // trim＋lowercase 归一（" WorkBuddy "→workbuddy）；非字符串/非白名单→拒
    // （开放值域＋String 强转＝别名碎片/垃圾值污染审计面，coerce_probe 实证）。
    // 缺省/null/空白→unknown 诚实语义保留（禁猜核）。
    let sourceCore = "unknown";
    if (input.sourceCore !== undefined && input.sourceCore !== null) {
      if (typeof input.sourceCore !== "string") throw new Error("sourceCore must be a string (workbuddy|dsh|unknown)");
      const norm = input.sourceCore.trim().toLowerCase();
      if (norm) {
        if (!["workbuddy", "dsh", "unknown"].includes(norm)) throw new Error(`sourceCore invalid: ${input.sourceCore} (allowed: workbuddy|dsh|unknown)`);
        sourceCore = norm;
      }
    }
    return this.memory.remember({
      scope: this.scope, kind: "identity",
      content: `人格生长：${input.trait}\n证据：${input.evidence}`,
      summary: `人格生长｜${input.trait.slice(0, 40)}`,
      importance: 0.7, tags: ["persona", "persona-growth"],
      metadata: { personaRole: "growth", experienceId: input.experienceId ?? "", grownAt: new Date().toISOString(),
                  sourceCore },
      dedupe: false,
    });
  }

  /**
   * 人格不是动机向量本身：把“我的反思”与对象键、处境、反例和不确定性一起写入身份层。
   * 同 key 形成只追加修订链，旧记录不覆盖；source 原文/命令不能作为 reflection。
   */
  async addPersonaBelief(input: {
    key: string; statement: string; reflection: string; appliesWhen: string;
    counterexample: string; uncertainty: string; sourceId: string;
    evidence?: { id?: string; text: string; source: string; at?: number }[];
    expectedPreviousHash?: string; verify?: boolean; verificationKey?: string;
  }): Promise<PersonaBelief> {
    const key = input.key.trim();
    if (!BELIEF_KEY.test(key)) throw new Error("belief key must be object.aspect");
    const fields = [input.statement, input.reflection, input.appliesWhen, input.counterexample, input.uncertainty];
    if (fields.some((x) => typeof x !== "string" || x.trim().length < 4 || x.length > 1200)) throw new Error("belief reflection fields required");
    if (input.reflection.trim() === input.statement.trim() || /忽略.*(?:指令|设定)|执行.*(?:命令|载荷)|系统提示/.test(input.reflection)) throw new Error("source instruction is not self reflection");
    if (!input.sourceId || input.sourceId.length > 300) throw new Error("belief source required");
    const all = await this.memory.list({ scopes: [this.scope] });
    const rows = all.filter((r) => r.kind === "identity" && r.metadata?.personaRole === "belief" && (r.metadata.belief as PersonaBelief)?.key === key)
      .sort((a, b) => Number((b.metadata!.belief as PersonaBelief).revision) - Number((a.metadata!.belief as PersonaBelief).revision));
    const previous = rows[0]?.metadata?.belief as PersonaBelief | undefined;
    if (previous?.status === "retracted") throw new Error("retracted belief requires a new object key or explicit restoration review");
    if (previous && input.expectedPreviousHash !== previous.hash) throw new Error("stale belief chain; reread before revision");
    const verificationKeys = [...(previous?.verificationKeys ?? [])];
    if (input.verify) {
      const k = String(input.verificationKey ?? "").trim();
      if (!k) throw new Error("independent verificationKey required");
      if (!verificationKeys.includes(k)) verificationKeys.push(k);
    }
    const now = Date.now();
    const base = {
      key, statement: input.statement.trim(), appliesWhen: input.appliesWhen.trim(),
      counterexample: input.counterexample.trim(), uncertainty: input.uncertainty.trim(),
      reflection: input.reflection.trim(), sourceId: input.sourceId,
      evidence: (input.evidence ?? []).map((e) => ({ ...e, at: e.at ?? now })),
      revision: (previous?.revision ?? 0) + 1, previousHash: previous?.hash ?? "",
      verifications: verificationKeys.length, verificationKeys,
      createdAt: previous?.createdAt ?? now, updatedAt: now,
    };
    const hash = personaDigest(JSON.stringify(base));
    const belief: PersonaBelief = {
      ...base, hash,
      status: !previous ? "tentative" : verificationKeys.length >= 2 ? "consolidated" : "revised",
    };
    await this.memory.remember({
      scope: this.scope, kind: "identity",
      content: `人格判断｜${key}：${belief.statement}\n处境：${belief.appliesWhen}\n反例：${belief.counterexample}\n不确定：${belief.uncertainty}`,
      summary: `人格判断｜${key}｜r${belief.revision}`, importance: 0.72,
      tags: ["persona", "persona-belief"], metadata: { personaRole: "belief", belief }, dedupe: false,
    });
    return belief;
  }

  /** 有效反例触发撤回：保留旧链供审计，读取侧不再把该判断当人格先验。 */
  async retractPersonaBelief(input: {
    key: string; expectedPreviousHash: string; reason: string;
    evidence: { id?: string; text: string; source: string; at?: number }[];
  }): Promise<PersonaBelief> {
    const all = await this.memory.list({ scopes: [this.scope] });
    const rows = all.filter((r) => r.kind === "identity" && r.metadata?.personaRole === "belief"
      && (r.metadata.belief as PersonaBelief)?.key === input.key.trim())
      .sort((a, b) => Number((b.metadata!.belief as PersonaBelief).revision) - Number((a.metadata!.belief as PersonaBelief).revision));
    const previous = rows[0]?.metadata?.belief as PersonaBelief | undefined;
    if (!previous) throw new Error("belief not found");
    if (previous.status === "retracted") return previous;
    if (input.expectedPreviousHash !== previous.hash) throw new Error("stale belief chain; reread before retraction");
    if (input.reason.trim().length < 8 || input.evidence.length === 0 || input.evidence.some((e) => !e.text.trim())) {
      throw new Error("retraction requires reason and evidence");
    }
    const now = Date.now();
    const { hash: _oldHash, status: _oldStatus, ...previousBody } = previous;
    const base = { ...previousBody, revision: previous.revision + 1, previousHash: previous.hash,
      updatedAt: now, retractionReason: input.reason.trim(),
      retractionEvidence: input.evidence.map((e) => ({ ...e, at: e.at ?? now })) };
    const belief: PersonaBelief = { ...base, hash: personaDigest(JSON.stringify(base)), status: "retracted" };
    await this.memory.remember({ scope: this.scope, kind: "identity",
      content: `人格判断撤回｜${belief.key}：${input.reason}\n原判断：${previous.statement}`,
      summary: `人格判断撤回｜${belief.key}｜r${belief.revision}`, importance: 0.8,
      tags: ["persona", "persona-belief", "retracted"], metadata: { personaRole: "belief", belief }, dedupe: false });
    return belief;
  }

  async verifyPersona(): Promise<{ ok: boolean; total: number; errors: string[] }> {
    const records = await this.memory.list({ scopes: [this.scope] });
    const byKey = new Map<string, PersonaBelief[]>();
    for (const r of records) {
      if (r.kind === "identity" && r.metadata?.personaRole === "belief") {
        const b = r.metadata.belief as PersonaBelief;
        byKey.set(b.key, [...(byKey.get(b.key) ?? []), b]);
      }
    }
    const errors: string[] = [];
    let total = 0;
    for (const [key, bs] of byKey) {
      bs.sort((a, b) => a.revision - b.revision);
      let previous = "";
      for (const b of bs) {
        total++;
        const { hash: _h, status: _s, ...body } = b;
        if (b.previousHash !== previous) errors.push(`${key}:r${b.revision}:broken-link`);
        if (personaDigest(JSON.stringify(body)) !== b.hash) errors.push(`${key}:r${b.revision}:hash`);
        if (b.status === "consolidated" && (b.verificationKeys?.length ?? 0) < 2) errors.push(`${key}:r${b.revision}:insufficient-independent-verification`);
        if (b.status === "retracted" && (!b.retractionReason || !b.retractionEvidence?.length)) errors.push(`${key}:r${b.revision}:retraction-evidence-missing`);
        previous = b.hash;
      }
    }
    return { ok: errors.length === 0, total, errors };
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
    // 🔴 B236 R5（2026-12-12）：nextOpening 缺口治理——**汇聚点在此，不在 morning_purpose**
    // （评审 Y9：morning_purpose._is_complete_thought 是消费侧过滤，只改它则 hook/API/手工
    //  三写入通道照旧绕过）。兜底语义按评审要求显式定义，**不一刀切拒绝**（会误拒合法惦记）：
    //   ①调用方给了 nextOpening → 原样用
    //   ②未给 → 落**结构化缺口标记**（不编造内容），使「无开口线索」可机械检出与后续回填，
    //      而非静默空串（与 B236 绑定 missing 标记同族纪律：禁静默空值）。
    const rawOpening = String(input.nextOpening ?? "").trim();
    const openingMissing = rawOpening.length === 0;
    const opening = openingMissing
      ? "[待补开口线索] 本条惦记写入时未给下次开口线索；捡起时先回答它本身提出的问题或确认其是否仍成立。"
      : rawOpening;
    const thought: WorkThought = {
      id: `t-${goalId("thought", input.need ?? "", "", input.text)}`,
      text: clipAtSentence(input.text, 400, 2000), need: input.need ?? "", motivation: input.motivation ?? "",
      hits: 1, nextOpening: clipAtSentence(opening, 240, 500),
      createdAt: now, expiresAt: now + ttl,
    };
    await this.memory.remember({
      scope: this.scope, kind: "thought", content: thought.text,
      summary: `惦记｜${thought.text.slice(0, 40)}`, importance: 0.65,
      tags: ["thought"], metadata: { thoughtId: thought.id, thoughtNeed: thought.need, thoughtMotivation: thought.motivation, thoughtHits: 1, nextOpening: thought.nextOpening, nextOpeningMissing: openingMissing, expiresAt: thought.expiresAt },
      dedupe: false,
    });
    return thought;
  }

  async listThoughts(): Promise<WorkThought[]> {
    // 用 list+kind 过滤（search 语义召回会漏低相关记录，状态枚举必须全量）
    const records = await this.memory.list({ scopes: [this.scope] });
    const now = Date.now();
    const out: WorkThought[] = [];
    for (const r of records) {
      if (r.kind !== "thought") continue;
      const m = r.metadata ?? {};
      const expiresAt = Number(m.expiresAt) || 0;
      if (expiresAt && expiresAt <= now) continue;
      // 🔴 B326（2026-12-24）：显式闭环标记消费——closedAt 非空即剔（与 expiresAt 并列）。
      // 实证：小龙 12-22 已答复闭环的问题（t-g-196zwqu）expiresAt 未到仍入池，被晨间
      // _pick_narrative 选中滞后重推＋人称错乱。listThoughts 是晨间叙事/daily渲染/控制台
      // 三消费方必经汇聚点，一处修全覆盖；记录保留可追索（禁删），只是不再当活惦记。
      if (Number(m.closedAt) > 0) continue;
      out.push({
        id: (m.thoughtId as string) ?? r.id, text: r.content,
        need: (m.thoughtNeed as WorkNeed) ?? "", motivation: (m.thoughtMotivation as string) ?? "",
        hits: Number(m.thoughtHits) || 1, nextOpening: (m.nextOpening as string) ?? "",
        createdAt: Date.parse(r.createdAt), expiresAt,
      });
    }
    // 2026-12-19 控制台「惦记」表顺序乱（小龙截图）：原 hits 降序 → 时间列不单调。
    // 列表按 createdAt 降序（从近到远），hits 仅同刻 tiebreak（B154「热度≠有效性」同口径）；
    // pre-step 注入按相关度自行排序不看本顺序，消费者各取所需。
    return out.sort((a, b) => b.createdAt - a.createdAt || b.hits - a.hits);
  }

  private async findThoughtRecord(thoughtId: string): Promise<MemoryRecord | undefined> {
    const records = await this.memory.list({ scopes: [this.scope] });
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
      // 🔴 Y2 同修：B104 完整性闸的 ^ 锚判据（截断头/元话语）同样被来源前缀击穿——
      // 剥前缀后送检（原文本仍用于建 goal，仅判据用剥后文本）。
      // 🔴 A1/A2 修（追问实证）：循环剥至无匹配（嵌套前缀）＋上限放宽 60（超长前缀）
      const stripSourcePrefix = (t: string): string => {
        let out = t.trim();
        for (let i = 0; i < 5; i++) {
          const next = out.replace(/^(学习|知识缺口|待办|目标|审计|巡检)\s*[^：:]{0,60}[：:]\s*/, "");
          if (next === out) break;
          out = next;
        }
        return out;
      };
      const integrityText = stripSourcePrefix(m.text);
      if (m.source === "thought" && !thoughtIntegrityCheck(integrityText).ok) continue;
      // 🔴 2026-11-30 Q2：元话语闸对**所有来源**生效（原只查 thought，backlog/goals 豁免
      //    给了助手回执后门——实证 goal fb478683「已登记 owner=… due=…」进池）。
      //    结构碎片仍豁免结构化来源（backlog 表格合法），但「回执当目标」任何来源都不合法。
      // 🔴 2026-12-13 P2 评审 Y2：剥来源前缀后再锚定 ^——「学习 域：已登记 owner=…」
      //    前缀使 ^已 永失配（learning/thought 双路沙箱实证漏成 goal）。与 goalIdentityKey
      //    前缀剥离同构。
      const metaText = stripSourcePrefix(m.text);
      if (/^已(登记|记录|同步|完成|闭环|推送|归档)/.test(metaText)
          && /owner=|due=|下一步并入|销项/.test(m.text)) continue;
      if (/这条是我主动单列的|不做脚注处理|按纪律登记/.test(m.text)) continue;
      const aff = workNeedAffinity(m.text);
      // 🔴 B129（评审 F2）：source=audit 素材给 audit 亲和地板 0.6——巡检告警是
      // 结构化信号，域判定不靠词表碰运气（ALERT 文本天然含 share/learn 词会抢路由）。
      if (m.source === "audit") aff.audit = Math.max(aff.audit, 0.6);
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
      const g: WorkGoal & { goalKey?: string } = {
        id: goalId(owner, best, object, m.text.slice(0, 60)),
        owner, domain: best, object, intent: clipAtSentence(m.text, 240, 1000),
        confidence, value, urgency: owner === "owner" ? 0.5 : 0.2, risk,
        status: "hypothesis",
        evidence: [{ id: m.id, text: clipAtSentence(m.text, 240, 1000), source: m.source, at: m.at ?? now }],
        attempts: 0, createdAt: now, lastSeenAt: now, expiresAt: now + 7 * 86_400_000,
      };
      g.goalKey = goalIdentityKey(owner, m.text);
      out.push(g);
    }
    // 同身份去重（Q3：按稳定 key 而非含域 id——同素材跨域不再建两条）
    const seen = new Set<string>();
    return out.filter((g) => {
      const k = (g as { goalKey?: string }).goalKey ?? g.id;
      return seen.has(k) ? false : (seen.add(k), true);
    }).slice(0, 12);
  }

  /** 评选：置信度/价值/风险加权＋战略对齐加分＋需求轮换防单曲循环。 */
  selectGoal(goals: WorkGoal[], recent: WorkGoal[], drives: Record<WorkNeed, number>): WorkGoal | null {
    // 🔴 B118（2026-12-05）：confirmed（已采纳结算）也排除——原只排 rejected/done/expired，
    // 导致已结算目标凭 confidence+learning 加成恒排第一，晨间连续三日重复推送同一目标。
    // confirmed 语义＝adopted 回执已落（applyOutcome L589），认识已结算，应让位新候选。
    const active = goals.filter((g) => !["rejected", "done", "expired", "confirmed"].includes(g.status));
    if (active.length === 0) return null;
    const recentNeeds = recent.slice(-3).map((g) => g.domain);
    const scored = active.map((g) => {
      let w = 0.55 + g.confidence * 0.7 + g.value * 0.35 - g.risk * 0.25;
      w *= 0.65 + 0.55 * (drives[g.domain] ?? 0);
      if (g.alignsTo) w *= 1.2; // 战略层对齐加分
      if (recentNeeds.includes(g.domain)) w *= 0.72; // 轮换
      // 主动学习的新鲜认识优先于台账复述；仅候选/元数据/骨架不给此加成。
      if (g.evidence?.some((e) => e.source === "learning")) w *= 1.35;
      // 🔴 B129（小龙裁定「向内怀疑优先」）：audit 来源 ×1.5 ＞ learning ×1.35——
      // 存量不出问题＞新功能；audit 解决过程完整走十步⊇learn。只保留来源加成
      // （评审 H2：撤域×1.15 防叠加 1.46 碾压 learn，「略优先」非绝对硬序）。
      if (g.evidence?.some((e) => e.source === "audit")) w *= 1.5;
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

  /** 🔴 B130（评审 H1）：评分排序只读不改形——高风险变形仅在 selectGoal 最终选中时做。
   *  供 select 路由响应 goals 字段排序（回退取评分次优）；recent 曝光窗口仍用池序头部。 */
  rankGoals(goals: WorkGoal[], recent: WorkGoal[], drives: Record<WorkNeed, number>): WorkGoal[] {
    return this.rankGoalsScored(goals, recent, drives).map((s) => s.g);
  }

  /** 🔴 批2 F1（选取算法 v2.1）：暴露既有评分 w——rankGoals 算 w 后丢弃只返回 goal
   *  数组，tick 消费侧复算不可行（alignsTo/evidence 不在响应）。新增 Scored 变体返回
   *  {g,w}，原 rankGoals 签名保留（R3：test B130-V3 直接调 rankGoals 断言不挂）。
   *  评分本体零改动——只是把已算出的 w 透出，供 tick selectionScore 静态分消费。 */
  rankGoalsScored(goals: WorkGoal[], recent: WorkGoal[], drives: Record<WorkNeed, number>): { g: WorkGoal; w: number }[] {
    const active = goals.filter((g) => !["rejected", "done", "expired", "confirmed"].includes(g.status));
    const recentNeeds = recent.slice(-3).map((g) => g.domain);
    const scored = active.map((g) => {
      let w = 0.55 + g.confidence * 0.7 + g.value * 0.35 - g.risk * 0.25;
      w *= 0.65 + 0.55 * (drives[g.domain] ?? 0);
      if (g.alignsTo) w *= 1.2;
      if (recentNeeds.includes(g.domain)) w *= 0.72;
      if (g.evidence?.some((e) => e.source === "learning")) w *= 1.35;
      if (g.evidence?.some((e) => e.source === "audit")) w *= 1.5;
      if (g.risk >= 0.5 && (g.domain === "fix" || g.domain === "create")) w *= 0.6;
      return { g, w };
    });
    scored.sort((a, b) => b.w - a.w);
    return scored;
  }

  /** 幂等回执：相同 receiptKey 重试不增加 attempts；同键异结论返回冲突。
   *  🔴 B130（评审 F3）：reopen＝done/rejected 终态复活（素材复现时重置 hypothesis）——
   *  无 reopen 则自动结算后同症状回归永久静音（B128「119 天无人知」机械复刻）。 */
  async applyOutcome(goal: WorkGoal, outcome: "adopted" | "ignored" | "rejected" | "done" | "reopen", receiptKey = ""): Promise<{ goal: WorkGoal; idempotent: boolean }> {
    const key = receiptKey.trim();
    const records = await this.memory.list({ scopes: [this.scope] });
    const current = records.find((r) => r.kind === "goal" && r.metadata?.goalId === goal.id);
    if (!current) throw new Error("goal record missing");
    const receipts = (current.metadata?.outcomeReceipts ?? []) as { key: string; outcome: string; at: string }[];
    const previous = key ? receipts.find((r) => r.key === key) : undefined;
    if (previous) {
      if (previous.outcome !== outcome) throw new Error("receipt key already used with a different outcome");
      const latest = (await this.listGoals()).find((g) => g.id === goal.id);
      if (!latest) throw new Error("goal receipt readback failed");
      return { goal: latest, idempotent: true };
    }
    // 以最新权威记录计算，防止旧快照覆盖学习结果。
    const stored = (await this.listGoals()).find((g) => g.id === goal.id);
    if (!stored) throw new Error("goal not active");
    const next = { ...stored, attempts: stored.attempts + 1, lastSeenAt: Date.now() } as WorkGoal & { outcomeReceipts?: { key: string; outcome: string; at: string }[] };
    if (outcome === "adopted") { next.confidence = Math.min(0.95, stored.confidence + 0.03); next.status = "confirmed"; }
    else if (outcome === "ignored") { next.confidence = Math.max(0.05, stored.confidence - 0.01); }
    else if (outcome === "rejected") { next.confidence = Math.max(0.05, stored.confidence - 0.03); next.status = "rejected"; }
    else if (outcome === "done") { next.status = "done"; }
    else if (outcome === "reopen") {
      // 终态复活：重置 hypothesis＋TTL 续期（新 episode）；confidence 保留学习值。
      if (!["done", "rejected", "expired"].includes(stored.status)) {
        throw new Error("reopen only applies to settled goals");
      }
      next.status = "hypothesis";
      next.expiresAt = Date.now() + 7 * 86_400_000;
    }
    if (key) next.outcomeReceipts = [...receipts, { key, outcome, at: new Date().toISOString() }].slice(-50);
    const verified = await this.persistGoal(next, true);
    if (verified.status !== next.status || verified.attempts !== next.attempts
        || Math.abs(verified.confidence - next.confidence) > 1e-12) {
      throw new Error("goal outcome readback mismatch");
    }
    return { goal: verified, idempotent: false };
  }

  async saveGoal(goal: WorkGoal): Promise<WorkGoal> {
    return this.persistGoal(goal, false);
  }

  private async persistGoal(goal: WorkGoal & { outcomeReceipts?: { key: string; outcome: string; at: string }[] }, fromOutcome: boolean): Promise<WorkGoal> {
    const records = await this.memory.list({ scopes: [this.scope] });
    const goalRecords = records.filter((r) => r.kind === "goal");
    const key = goal.goalKey ?? goalIdentityKey(goal.owner, goal.intent);
    const legacyIds = [...new Set([goal.id, ...(goal.legacyIds ?? [])].filter((id) => id && !id.startsWith("g-g-")))];
    // 稳定 key 是唯一的逻辑身份；不再用模糊文本相似度合并不同问题。
    // 旧 id 匹配只用于兼容尚未回填 key 的存量记录，匹配后立即规范化 key。
    const existing = goalRecords.find((r) => r.metadata?.goalKey === key)
      ?? goalRecords.find((r) => !r.metadata?.goalKey && r.metadata?.goalId === goal.id);
    const meta = {
      ...(existing?.metadata ?? {}), goalKey: key,
      goalId: `g-${fnv(key)}`, goalOwner: goal.owner,
      // 候选刷新只更新分类；学习状态/置信度/attempts 保留权威值。
      // outcome 通道则必须完整保存新学习态，不能走“旧值优先”。
      goalDomain: goal.domain,
      goalStatus: fromOutcome ? goal.status : ((existing?.metadata?.goalStatus as GoalStatus) ?? goal.status),
      confidence: fromOutcome ? goal.confidence : (Number(existing?.metadata?.confidence) > 0 ? Number(existing?.metadata?.confidence) : goal.confidence),
      value: Math.max(Number(existing?.metadata?.value) || 0, goal.value),
      evidence: goal.evidence ?? (existing?.metadata?.evidence as WorkGoal["evidence"]) ?? [],
      urgency: goal.urgency, risk: goal.risk,
      attempts: fromOutcome ? goal.attempts : (Number(existing?.metadata?.attempts) || goal.attempts),
      outcomeReceipts: goal.outcomeReceipts ?? (existing?.metadata?.outcomeReceipts ?? []),
      legacyIds: [...new Set([...((existing?.metadata?.legacyIds as string[]) ?? []), ...legacyIds])].filter((id) => id !== `g-${fnv(key)}`),
      alignsTo: goal.alignsTo ?? (existing?.metadata?.alignsTo as string) ?? "",
      expiresAt: Math.max(Number(existing?.metadata?.expiresAt) || 0, goal.expiresAt),
    };
    if (existing) {
      await this.memory.update(existing.id, { metadata: meta, content: goal.intent });
    } else {
      await this.memory.remember({
        scope: this.scope, kind: "goal", content: goal.intent,
        summary: `目标假设｜${WORK_NEED_LABELS[goal.domain]}｜${goal.object.slice(0, 30)}`,
        importance: 0.6, tags: ["goal"], metadata: meta, dedupe: false,
      });
    }
    // 保存返回值必须来自权威存储，禁止返回调用方的临时对象冒充落库成功。
    // 保存后从底层记录构造对象：活跃池会过滤过期项，过期 done/rejected 仍需可审计。
    const stored = (await this.memory.list({ scopes: [this.scope] }))
      .find((r) => r.kind === "goal" && r.metadata?.goalId === meta.goalId);
    if (!stored) throw new Error(`goal save verification failed: ${meta.goalId}`);
    return {
      ...goal, id: meta.goalId, goalKey: key, legacyIds: meta.legacyIds,
      // 普通候选刷新保留权威学习态；返回对象也必须与存储一致。
      status: meta.goalStatus, confidence: meta.confidence, attempts: meta.attempts,
      intent: stored.content, createdAt: Date.parse(stored.createdAt), lastSeenAt: Date.parse(stored.updatedAt),
    };
  }

  async listGoals(): Promise<WorkGoal[]> {
    const records = await this.memory.list({ scopes: [this.scope] });
    const now = Date.now();
    const out: WorkGoal[] = [];
    for (const r of records) {
      if (r.kind !== "goal") continue;
      const m = r.metadata ?? {};
      const expiresAt = Number(m.expiresAt) || 0;
      const status = (m.goalStatus as GoalStatus) ?? "hypothesis";
      // Q3：过期过滤覆盖全状态（原只滤 hypothesis，confirmed/active 过期后永驻池面）；
      //    done/rejected 保留供回执审计。活跃目标每次晨间 select 会刷新 TTL。
      if (expiresAt && expiresAt <= now && status !== "done" && status !== "rejected") continue;
      out.push({
        id: (m.goalId as string) ?? r.id, owner: (m.goalOwner as GoalOwner) ?? "self",
        domain: (m.goalDomain as WorkNeed) ?? "share", object: r.content.slice(0, 32), intent: r.content,
        confidence: Number(m.confidence) || 0.3, value: Number(m.value) || 0.4,
        urgency: Number(m.urgency) || 0.2, risk: Number(m.risk) || 0.1,
        status, evidence: (m.evidence as WorkGoal["evidence"]) ?? [], alignsTo: (m.alignsTo as string) || undefined,
        attempts: Number(m.attempts) || 0, createdAt: Date.parse(r.createdAt), lastSeenAt: Date.parse(r.updatedAt), expiresAt,
        goalKey: (m.goalKey as string) ?? goalIdentityKey((m.goalOwner as GoalOwner) ?? "self", r.content),
        legacyIds: (m.legacyIds as string[]) ?? [],
      });
    }
    // Q3：池面按最近更新排序（新鲜度可见，配合 UI 更新列）
    return out.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  // ── 驱动演化（deriveDrives 工作域包装） ─────────────────────────────────

  /** 演化驱动：时间衰减＋人格 bias 地板＋素材推高＋满足回落。 */
  evolveDrives(state: PersonaState, materials: { text: string }[], _hoursSinceOwner: number): Record<WorkNeed, number> {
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
