import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { ActiveMemoryManager, formatProfileForInjection, PROFILE_INJECTION_MAX_CHARS } from "../active/manager.js";
import { InMemoryActiveMemoryStore, SqliteActiveMemoryStore } from "../active/store.js";
import type { EntityExtractor, EntityStore } from "../entity/types.js";
import { BOOST_RELATIONS, SEMANTIC_RELATIONS, WEAK_RELATIONS, isSemanticRelation } from "../entity/types.js";
import { MaintenanceManager } from "../maintenance/manager.js";
import { RetrievalManager } from "../retrieval/manager.js";
import type { VectorStore } from "../retrieval/vector-store.js";
import type { MemoryEmbeddingProvider } from "../retrieval/types.js";
import { openSqliteDatabase } from "../system/sqlite.js";
import { EventStoreAccessor } from "../event/store.js";
import { TaskContextManager } from "../task/manager.js";
import { InMemoryTaskContextStore, SqliteTaskContextStore } from "../task/store.js";
import type { MemoryInferencer, MemoryStorageBackend } from "../system/types.js";
import { cosineSimilarity, embedTextHash } from "./hash-embedding.js";
import { buildEnrichment, extractEventTime } from "./enrich.js";
import { tokenOverlapScoreNormalized, trigramCoverage, trigrams } from "./tokenize.js";
import { leafmemEnv } from "../system/env-compat.js";
import { isSearchable, temporalSortKey } from "./temporal.js";
import type { MemoryEvaluator } from "./evaluator.js";
import { InMemoryStore, SqliteMemoryStore } from "./storage.js";
import {
  normalizeScope,
  scopeKey,
  type MemoryInput,
  type MemoryEvidenceRef,
  type MemoryListOptions,
  type MemoryRecallOptions,
  type MemoryRecallResult,
  type MemoryRecord,
  type MemorySearchHit,
  type MemorySearchOptions,
  type MemoryScope,
  type MemoryStore,
} from "./types.js";
import { normalizeText, tokenOverlapScore, uniqueTokens } from "./tokenize.js";

export type SearchWeights = {
  lexical: number;
  hash: number;
  recency: number;
  importance: number;
  scope: number;
};

const DEFAULT_SEARCH_WEIGHTS: SearchWeights = {
  lexical: 0.45,
  hash: 0.35,
  recency: 0.08,
  importance: 0.07,
  scope: 0.05,
};

const ENTITY_MATCH_BOOST = 0.18;
/** Custom (P0-3): FTS5 BM25 lexical-match boost, injected like entity boost. */
const FTS_MATCH_BOOST = 0.22;
/** Custom (P0-3): IDF denominator — entities with this many links get half
 * the full boost (e.g. K=40: 0 links≈1.0, 40 links→0.5, 181 links→0.18). */
const ENTITY_IDF_K = 40;
/** Custom (P1-importance): distilled kind=principle memories are surfaced
 * higher in recall so curated top-level guidance beats raw fragments. */
/**
 * principle 固定加成。设计意图（原注释）是「打平时让 curated 指南上位」，
 * 但实现是**无条件**加给所有 kind=principle —— 于是与本查询毫无关系的长原则记录
 * 也白得 0.1，实测在 process 型查询上 10 题里 6 题 top1 是 principle 且无关。
 * E4.1 改为**相关性门控**（乘 lexical）：打平时仍能上位，无关时自动失效。
 * env `LEAFMEM_PRINCIPLE_BOOST_MODE` = flat（旧行为）/ gated（默认）/ off
 */
/**
 * E4.2（2026-10-22）：section 短语匹配加成。
 *
 * 依据：process 型查询的正确答案块与查询有 5~8 字连续短语命中（8/10 题），
 * 而散字覆盖率反而是无关长文档更高 ⇒ 需要**短语级**信号把"同主题"与"碰巧同字"分开。
 * 取值弱于 fts 0.22 / entity 0.18：section 只是标题，不是内容本身，
 * 命中标题只能说明"该看一眼"，不能压过内容级证据。
 */
const SECTION_BOOST = Number(leafmemEnv("SECTION_BOOST") ?? "0.2");
/** ratio 达到该值即拿满 boost（查询含"什么时候/有没有"等无关部分，ratio 会被天然稀释） */
const SECTION_RATIO_FULL = 0.4;

const PRINCIPLE_BOOST = 0.1;
/** 把 metadata.aliases 规整为字符串数组（容忍单串/数组/脏值） */
function aliasList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
  }
  return typeof value === "string" && value.trim() ? [value] : [];
}

/** principle tie-break 的"打平"阈值：分差 ≤ 此值视为打平（0.1 权重的 10%） */
const PRINCIPLE_TIE_EPSILON = 0.01;

export type LeafMemOptions = {
  storage?: {
    backend?: MemoryStorageBackend;
    path?: string;
  };
  storagePath?: string;
  store?: MemoryStore;
  idFactory?: () => string;
  now?: () => Date;
  inferencer?: MemoryInferencer;
  retrieval?: {
    backend?: "builtin" | "qmd";
    vectorStore?: VectorStore;
    /** Optional provider used by the builtin remote-embedding retrieval path. */
    embeddingProvider?: MemoryEmbeddingProvider;
    /** B0.6（2026-10-22）：文档向量持久缓存（跨进程）；缺失则纯内存缓存。 */
    vectorCache?: {
      getMany(ids: string[], modelId: string): Map<string, { updatedAt: string; modelId: string; vector: number[] }>;
      putMany(entries: Array<{ id: string; updatedAt: string; modelId: string; vector: number[] }>): void;
    };
    embeddings?: {
      provider: "openai" | "gemini" | "voyage" | "script" | "auto";
      model?: string;
      dimensions?: number;
      fallback?: "openai" | "gemini" | "voyage" | "script" | "none";
      remote?: {
        apiKey?: string;
        baseUrl?: string;
        headers?: Record<string, string>;
      };
    };
    qmd?: {
      enabled?: boolean;
      command?: string;
      collections?: Array<{
        name: string;
        path: string;
        pattern?: string;
        kind?: "memory" | "sessions";
      }>;
      includeDefaultMemory?: boolean;
      maxResults?: number;
      maxSnippetChars?: number;
      maxInjectedChars?: number;
      timeoutMs?: number;
    };
  };
  active?: {
    contextMaxChars?: number;
    experienceMaxChars?: number;
  };
  task?: {
    recentEntriesLimit?: number;
    windowMaxChars?: number;
    summaryMaxChars?: number;
  };
  embeddingDimensions?: number;
  /** Similarity threshold (0-1) above which a new remember() merges into an existing record instead of creating a new one. Set to 1 to disable. Default 0.85. */
  dedupeThreshold?: number;
  /** Pluggable memory evaluator for conflict resolution. When set, used instead of dedupeThreshold. */
  evaluator?: MemoryEvaluator;
  /** Optional entity store for lightweight entity linking. */
  entityStore?: EntityStore;
  /** Optional entity extractor. Requires entityStore to persist links. */
  entityExtractor?: EntityExtractor;
  /** Override the default search scoring weights. */
  searchWeights?: Partial<SearchWeights>;
};

// 2026-09-11: single source of truth for the content length ceiling, shared by
// remember() and update() (update previously bypassed the gate). Chosen below
// the observed bge-m3 per-item embedding failure point (5318 chars OK, 7951
// chars -> recall 400) and above the longest legitimate record (5318).
/** T2 新鲜度通道：时间上取最新多少条候选（B0.7 里的时间通道同为 top-20 量级） */
const FRESHNESS_POOL = 20;
/** T2 加成：弱于 fts 0.22 / entity 0.18 / principle 0.10——时间只表示"值得看一眼" */
const TIME_PRIOR_BOOST = 0.06;

export const MAX_MEMORY_CONTENT_CHARS = 6000;

/** 🔴 B273（2026-12-19）缩水守卫：incoming 长度 < existing×此比例时，模糊合并分支
 *  拒绝整段替换（改新建＋告警）。根因＝ef1b582d 事故：822 字评审稿经 threshold-dedupe
 *  覆盖 5,788 字原文（14.2%），previousContent 不落盘＝静默丢知识。
 *  适用面＝threshold-dedupe＋evaluator-update 两个「整段替换 content」分支；
 *  evaluator-contradict 已有 previousContent 保全（不在此守卫面）；
 *  evaluator-ignore 不改 content（不在此守卫面）。
 *  负例边界：合法更新（incoming≥50%）照常合并；缩水合并改新建后原文完整保留。 */
export const MERGE_SHRINK_GUARD_RATIO = 0.5;

/** 🔴 B300-L2（2026-12-20，全系统审计 D 片裁定，E-10 根治）：不可再生审计/谱系台账键。
 *  update() 的 replace 整包替换与 null-删除双路径默认保护这些键：
 *  - replace：旧记录保护键自动前滚保留，除非 patch 显式携带该键新值；
 *  - null-删除：保护键拒删（skip＋stderr 告警），显式 forceProtected:true 才放行。
 *  事故背景：11-19 模式三件套回填批整包写入抹掉 6/9 promoted_to 回标（11-20 默认
 *  浅合并修复后，显式 replace/null 路径仍活，eb28e52f 11-30 再丢）。
 *  recallCount/eventTime 等可再生统计不入保护。名单与 D 片报告 §6.4 Layer2 一致。 */
export const PROTECTED_LEDGER_KEYS = [
  "promoted_to", "mergedOver", "shrinkGuard", "crossDayGuard", "supports", "changelog",
  "previousContent", "contradicted", "previousHash", "hash", "revision",
  "verificationKeys", "verifications", "personaRole",
] as const;

/** 🔴 2026-12-13 空内容守卫·真汇聚点判据（追问 A1/A3 补丁，B75 黑名单二次失败换维度）。
 *  历史：routes 层黑名单剥离表（200B-200F/2060/FEFF/00AD）两次被绕过（零宽→扩表→bidi），
 *  且只覆盖 HTTP——MCP/SDK 直连 core 不经过。本 helper 下沉 core 供 remember/update/routes
 *  共用（单一真相源）。判据＝组合维度：
 *  ①剥 \p{Cf}（格式字符全族：零宽/bidi/BOM/软 hyphen/tags 等）＋\p{Cc}（控制字符全族）；
 *  ②特判视觉空白但属字母/符号类的码位：Hangul filler U+115F/1160/3164/FFA0（Lo）＋
 *    U+2800 盲文无点空格（So，P2 评审沙箱确证唯一漏网，2026-12-13）；
 *  ③白名单：剩余文本须含至少一个可见字符 [\p{L}\p{N}\p{S}\p{P}]（Mn 组合符单独成串不算可见）。
 *  \t\n\r 被 \p{Cc} 剥除后交 trim，正常多行内容不受影响（含可见字符即放行）。 */
const INVISIBLE_CHARS = /[\p{Cf}\p{Cc}\u115f\u1160\u3164\uffa0\u2800]/gu;

export function stripInvisibleChars(value: unknown): string {
  return String(value ?? "").replace(INVISIBLE_CHARS, "").trim();
}

/** content 与 summary 双空（剥不可见符后均无可见字符）才判空——单空保留合法
 *  （「清 content 保 summary」是合法用法；summary-only 记录合法）。 */
export function isEmptyMemoryText(content: unknown, summary: unknown): boolean {
  const hasVisible = (v: unknown) => /[\p{L}\p{N}\p{S}\p{P}]/u.test(stripInvisibleChars(v));
  return !hasVisible(content) && !hasVisible(summary);
}

export class LeafMem {
  private readonly store: MemoryStore;
  private readonly idFactory: () => string;
  private readonly now: () => Date;
  private readonly embeddingDimensions: number;
  private readonly dedupeThreshold: number;
  private readonly evaluator: MemoryEvaluator | null;
  private readonly weights: SearchWeights;
  /** Custom (P1-1): inferencer kept for principle reflection (reflect()). */
  private readonly inferencer: MemoryInferencer | null;
  /** Custom (P0-3): sqlite path for FTS5 boost queries; null for memory backend. */
  private readonly sqlitePath: string | null;
  /**
   * B0（2026-10-22）：searchText 派生量缓存。
   *
   * 为什么需要：search() 原本对**每条记录**实时算 uniqueTokens + 128 维哈希向量，
   * 实测 5,018 条单次 610ms 中有 531ms 花在这里（load 仅 45ms）。缓存后 8 查询 192ms（≈20×）。
   *
   * 键只用 id + updatedAt 为何足够（已读码核实）：
   *   - update() 末尾无条件改 updatedAt ⇒ 任何内容/metadata 变更都自动失效；
   *   - recordRecallCounts 直接改 metadata 不走 update() ⇒ 召回计数不会打掉缓存；
   *   - buildSearchText 只取 kind/summary/content/tags/scope，**不含 metadata** ⇒
   *     status/lastRecalledAt 等变化不影响缓存正确性（status 过滤另行实时读 record.metadata）。
   * 唯一陈旧来源是"绕过 API 直写 sqlite 改 content"，本项目纪律禁止；进程重启即清空。
   */
  /**
   * E4.1（2026-10-22）：lexical 长度归一并开关。
   * `off`（默认，兼容旧行为）| `sqrt`（归一）。
   * 用 env 而非硬编码：改打分核心必须能 A/B —— 41 题 golden set 上量出净收益再定默认，
   * 不能凭"BM25 有长度归一所以我们也该有"上生产。
   */
  private readonly lexicalLenNorm: "off" | "sqrt";
  /** principle 加成的门控方式，见 PRINCIPLE_BOOST 注释 */
  private readonly principleBoostMode: "flat" | "gated" | "off" | "tiebreak";

  private readonly searchTextCache = new Map<
    string,
    { updatedAt: string; tokens: string[]; vector: number[]; sectionGrams: Set<string>; textVersion?: string }
  >();

  // 🔴 2026-11-19：derived 缓存追加**文本构造函数版本戳**。
  //   背景：buildSearchText 并入「模式三件套」后，searchTextCache 只按
  //   updatedAt 失效——未 update 的 ~7,344 条的 derived.tokens/vector 永远停在
  //   旧版（不含 pattern），lexical/hash 两路都吃不到 pattern 词，版本戳 etv2
  //   只解决了 memory_vectors，没解决这一层。加 textVersion 失配即重算，
  //   与 memory_vectors 的 etv2 同版本号，保证两层缓存同步升级。
  private static readonly SEARCH_TEXT_VERSION = "etv2-pattern";

  /**
   * 🔴 2026-11-19：**同义词典查询扩展**（成熟方案，非自造 trigger_context 扩展）。
   *   调研依据：SinoVec（LLM 查询扩展生成同义词）、nautilus-compass
   *   （query_synonyms.json 命中同义词追加 ≤8 token）、claude-memory-lancedb-pro
   *   （DEFAULT_EXPANSION_MAP 口语触发词→技术同义词拼进查询）。
   *   中文按单字切分，同义不同词（「后台进程」vs「长任务」）零共享单字 ⇒
   *   词面重叠≈0 ⇒ 防错记忆在 baseHits 阶段漏掉。同义词典把查询扩展为
   *   「原词＋同义词」，建立词面重叠，让防错记忆被命中。
   *   同义词典来源：src/core/synonyms.json（可维护，新增场景词只改它不改码）。
   */
  private static readonly SYNONYMS: Record<string, string[]> = (() => {
    try {
      return JSON.parse(readFileSync(new URL("./synonyms.json", import.meta.url), "utf-8"));
    } catch (error) {
      // 不阻断基础检索，但资源缺失/损坏必须可见；构建阶段另有硬校验。
      console.error("[leafmem] synonyms unavailable; synonym expansion disabled", error);
      return {};
    }
  })();

  private expandQueryWithSynonyms(query: string): string {
    const extras = new Set<string>();
    for (const [key, values] of Object.entries(LeafMem.SYNONYMS)) {
      if (query.includes(key)) {
        for (const v of values) extras.add(v);
      }
    }
    if (extras.size === 0) return query;
    return `${query} ${[...extras].join(" ")}`.trim();
  }
  private static readonly SEARCH_TEXT_CACHE_MAX = 50_000;
  readonly active: ActiveMemoryManager;
  readonly task: TaskContextManager;
  readonly retrieval: RetrievalManager;
  readonly maintenance: MaintenanceManager;
  readonly entityStore: EntityStore | null;
  /** 事件层存储（B117）；内存后端为 null。 */
  readonly eventStore: EventStoreAccessor | null;
  readonly entityExtractor: EntityExtractor | null;

  /** Serialize mutating operations to prevent read-modify-write races. */
  private mutationQueue: Promise<unknown> = Promise.resolve();

  /** Dedup window for recall counting (custom P0-2, 2026-08-07). */
  private readonly recentRecallCounts = new Map<string, number>();

  constructor(options: LeafMemOptions = {}) {
    const storageBackend = resolveStorageBackend(options);
    const storagePath = options.storage?.path ?? options.storagePath ?? ".leafmem/memory.sqlite";
    const sqlitePath = deriveSqlitePath(storagePath);
    this.store = options.store ?? createDefaultStore(storageBackend, storagePath);
    // Custom (P0-3): remember the sqlite path for FTS5 boost queries.
    // Null when the backend is in-memory (no FTS table exists there).
    // The FTS query itself is fail-safe (returns empty on any error).
    this.sqlitePath = storageBackend === "sqlite" ? sqlitePath : null;
    this.idFactory = options.idFactory ?? (() => randomUUID());
    this.now = options.now ?? (() => new Date());
    this.embeddingDimensions = options.embeddingDimensions ?? 128;
    this.dedupeThreshold = clamp(options.dedupeThreshold ?? 0.85, 0, 1);
    this.evaluator = options.evaluator ?? null;
    this.weights = { ...DEFAULT_SEARCH_WEIGHTS, ...options.searchWeights };
    this.principleBoostMode =
      (leafmemEnv("PRINCIPLE_BOOST_MODE") ?? "tiebreak").toLowerCase() as
        | "flat" | "gated" | "off" | "tiebreak";
    this.lexicalLenNorm =
      (leafmemEnv("LEXICAL_LEN_NORM") ?? "sqrt").toLowerCase() === "sqrt" ? "sqrt" : "off";
    this.inferencer = options.inferencer ?? null;
    this.entityStore = options.entityStore ?? null;
    this.entityExtractor = options.entityExtractor ?? null;
    // 事件层（2026-12-04 B117）：把分片写入的同源经历缝回「同一事件」。
    // 零 LLM——锚来自正文 `[日期·标题]` 结构（实测覆盖 98.6%）。
    // 仅 sqlite 后端启用；内存后端无 schema，保持 null（fail-open）。
    // 🔴 只在「真实 sqlite 存储」下启用：传自定义 store（非 InMemoryStore）时
    // resolveStorageBackend 仍返回 sqlite，但真实数据不在该 sqlite 文件里——
    // 此时若开事件层会在默认相对路径 .leafmem/memory.sqlite 建空库（实测测试污染仓库）。
    const usesRealSqlite = storageBackend === "sqlite" && (!options.store || this.store instanceof SqliteMemoryStore);
    // 🔴 路径必须取自真实 store：调用方可能只传 store 不传 storagePath，
    // 此时用默认相对路径会在仓库里另建空库（实测测试污染 .leafmem/）。
    const eventPath = this.store instanceof SqliteMemoryStore ? this.store.path : sqlitePath;
    this.eventStore = usesRealSqlite ? new EventStoreAccessor(eventPath, openSqliteDatabase) : null;
    this.active = new ActiveMemoryManager({
      store:
        storageBackend === "memory" || options.store instanceof InMemoryStore
          ? new InMemoryActiveMemoryStore()
          : new SqliteActiveMemoryStore(sqlitePath),
      inferencer: options.inferencer,
      now: this.now,
      contextMaxChars: options.active?.contextMaxChars,
      experienceMaxChars: options.active?.experienceMaxChars,
    });
    this.task = new TaskContextManager({
      store:
        storageBackend === "memory" || options.store instanceof InMemoryStore
          ? new InMemoryTaskContextStore()
          : new SqliteTaskContextStore(sqlitePath),
      inferencer: options.inferencer,
      now: this.now,
      recentEntriesLimit: options.task?.recentEntriesLimit,
      windowMaxChars: options.task?.windowMaxChars,
      summaryMaxChars: options.task?.summaryMaxChars,
    });
    this.retrieval = new RetrievalManager({
      memory: this,
      backend: options.retrieval?.backend,
      vectorStore: options.retrieval?.vectorStore,
      embeddings: options.retrieval?.embeddings,
      embeddingProvider: options.retrieval?.embeddingProvider,
      qmd: options.retrieval?.qmd,
      // 🔴 2026-10-22：新增可选能力必须在此显式透传。漏了这一行的后果是
      // vectorCache 恒为 null，而 fail-open 让整条链路**静默降级**（既不报错也不建表），
      // 只能靠"验证产物存在"（查 memory_vectors 行数）才发现。
      vectorCache: options.retrieval?.vectorCache,
    });
    this.maintenance = new MaintenanceManager({
      active: this.active,
      inferencer: options.inferencer,
      now: this.now,
      memory: this,
    });
  }

  /**
   * 2026-11-14 overwrite visibility (real incident: automation tasks writing
   * same-template daily summaries via remember() silently merged over older
   * records for days — 11-06..11-09 entries lost, only found by manually
   * comparing createdAt). remember() is a write-that-may-overwrite operation;
   * callers cannot tell "created" from "merged" by looking at the record alone.
   *
   * This runs in core (the innermost layer) so ALL write channels are covered:
   * MCP memory_write, HTTP POST /v1/memories (CLI), batch ingest, and any
   * future channel — mirroring the B2 enrichment placement rule below.
   *
   * Effects: (1) metadata.mergedOver carries machine-readable provenance so
   * any consumer can detect a merge; (2) console.warn goes to stderr only —
   * stdout is JSON-RPC/HTTP payload territory and must never be polluted.
   * Best-effort: never throws, never blocks the write.
   */
  private markMergedOver(
    target: MemoryRecord,
    input: MemoryInput,
    mode: "evaluator-ignore" | "evaluator-update" | "evaluator-contradict" | "threshold-dedupe",
    nowIso: string,
  ): void {
    try {
      target.metadata = {
        ...(target.metadata ?? {}),
        mergedOver: {
          at: nowIso,
          mode,
          incomingKind: input.kind,
          incomingSource: input.source ?? "manual",
        },
      };
      // eslint-disable-next-line no-console
      console.warn(
        `[leafmem] OVERWRITE WARNING: remember() merged into existing record ` +
          `id=${target.id} (createdAt=${target.createdAt}, mode=${mode}). ` +
          `If this merge was not intended, restore the original content via update() ` +
          `and re-write the new content as a separate record.`,
      );
    } catch {
      // Visibility is best-effort; must never break the write path.
    }
  }

  async remember(input: MemoryInput): Promise<MemoryRecord> {
    // 2026-09-11 hard ceiling (all channels, real incidents 09-10 + 09-11:
    // 7951-char records passed every upstream gate and made recall embedding
    // fail with 400 for the whole store). 6000 chars sits safely below the
    // observed bge-m3 per-item failure point (5318 chars OK, 7951 chars 400)
    // while above the longest legitimate record in the store (5318).
    const MAX_CONTENT_CHARS = MAX_MEMORY_CONTENT_CHARS;
    if (typeof input.content === "string" && input.content.length > MAX_CONTENT_CHARS) {
      throw new Error(
        `memory content too long: ${input.content.length} chars (max ${MAX_CONTENT_CHARS}). ` +
          "Split the memory into smaller atomic records instead of storing an oversized blob.",
      );
    }
    // 🔴 2026-12-13 空内容守卫下沉 core（追问 A1/A3）：remember 入口同构归一，
    // HTTP/MCP/SDK 全通道封死（原 routes 层守卫不覆盖 MCP/SDK 直连）。
    // effective 态判据：summary 缺省时按 summarizeContent(content) 派生后判——
    // 纯不可见符 content 派生 summary 同样不可见→双空拒收。
    if (isEmptyMemoryText(input.content, input.summary ?? summarizeContent(input.content ?? ""))) {
      throw new Error(
        "empty_memory_rejected: content 与 summary 均为空（含不可见字符），拒收（空记录无记忆价值；须给内容或摘要）",
      );
    }
    const record = await this.enqueue(async () => {
      const nowIso = this.now().toISOString();
      const records = await this.store.load();

      // --- Evaluate: use evaluator or fallback to threshold-based dedup ---
      // input.dedupe === false：调用方已自己做精确幂等（如分块摄入按 chunk 指纹），
      // 跳过模糊合并——否则同节兄弟块会被 0.85 阈值覆盖成一条（2026-10-22）。
      // 2026-11-16：**结构性分块一律跳过模糊合并**，不再依赖调用方记得传 dedupe:false。
      // 实证（10-21 批量回填日一次产生 77 条）：带 source_file/section/schema 溯源的日志分块
      // 天然同模板（「📌 今日一览」「（文件头）」跨日相似度 >0.85），一旦漏传 dedupe:false，
      // 后一日的节会被并进前一日记录——旧记录 content 被替换、createdAt 保留、tags 被并集污染，
      // 呈现为「正文日期 ≠ metadata 日期」的静默数据损坏。此处按输入形态兜底，属汇聚点判定。
      const structuralChunk = looksStructuralChunk(input.metadata);
      if (input.dedupe !== false && !structuralChunk && (this.evaluator || this.dedupeThreshold < 1)) {
        const inputText = buildSearchText({
          kind: input.kind,
          content: input.content,
          summary: input.summary,
          tags: input.tags ?? [],
          scope: normalizeScope(input.scope),
        } as MemoryRecord);
        const inputVector = embedTextHash(inputText, this.embeddingDimensions);
        const inputTokens = uniqueTokens(inputText);
        const scopeK = scopeKey(normalizeScope(input.scope));

        // Collect candidates with similarity scores
        const candidates: Array<{ record: MemoryRecord; similarity: number }> = [];
        // 🔴 B300-L1：incoming 事件日期只算一次。跨日候选不直接丢弃，而是降权到队尾——
        // 有同日候选时永远轮不到跨日合并；无同日候选时跨日最佳候选仍进 legacy 分支，
        // 由 crossDayGuard 拒绝并留下可审计标记＋stderr 告警（静默排除＝守卫死代码，评审 F4 同族）。
        const incomingEventDate = mergeEventDate(input.content, input.metadata);
        const crossDayCandidates: Array<{ record: MemoryRecord; similarity: number }> = [];
        for (const existing of records) {
          if (scopeKey(existing.scope) !== scopeK) continue;
          if (existing.kind !== input.kind) continue;
          const existingText = buildSearchText(existing);
          const tokenScore = tokenOverlapScore(inputTokens, uniqueTokens(existingText));
          const hashScore = normalizeSimilarity(
            cosineSimilarity(inputVector, embedTextHash(existingText, this.embeddingDimensions)),
          );
          const similarity = tokenScore * 0.5 + hashScore * 0.5;
          const candidateThreshold = this.evaluator ? 0.7 : this.dedupeThreshold * 0.7;
          if (similarity >= candidateThreshold) {
            const existingEventDate = incomingEventDate
              ? mergeEventDate(existing.content, existing.metadata)
              : null;
            if (incomingEventDate && existingEventDate && existingEventDate !== incomingEventDate) {
              crossDayCandidates.push({ record: existing, similarity });
            } else {
              candidates.push({ record: existing, similarity });
            }
          }
        }
        // 跨日候选降权追加（保持原相似度供 legacy 分支判定与审计）
        if (candidates.length === 0 && crossDayCandidates.length > 0) {
          candidates.push(...crossDayCandidates);
        }

        if (candidates.length > 0) {
          // Sort by similarity descending
          candidates.sort((a, b) => b.similarity - a.similarity);

          if (this.evaluator) {
            // Use evaluator for intelligent conflict resolution
            const decision = await this.evaluator.evaluate({
              incoming: { content: input.content, kind: input.kind, tags: input.tags ?? [] },
              candidates: candidates.map((c) => ({
                id: c.record.id,
                content: c.record.content,
                kind: c.record.kind,
                similarity: c.similarity,
              })),
            });

            if (decision.action === "ignore") {
              const best = candidates[0]!.record;
              applyIncomingMarkers(best, input);
              best.updatedAt = nowIso;
              this.markMergedOver(best, input, "evaluator-ignore", nowIso);
              await this.persistRecord(records, best);
              await this.syncDerivedState(best);
              return { ...best, scope: { ...best.scope }, tags: [...best.tags] };
            }

            if (decision.action === "update") {
              const target = records.find((r) => r.id === decision.targetId);
              if (target) {
                // 🔴 B273 缩水守卫（evaluator-update 同构）：merged/incoming 不足
                // existing 一半时拒绝整段替换，改新建＋shrinkGuard 标记（原文保全）。
                const mergedContent = (decision.merged || input.content).trim();
                const existingLen = target.content.length;
                if (existingLen > 0 && mergedContent.length < existingLen * MERGE_SHRINK_GUARD_RATIO) {
                  // eslint-disable-next-line no-console
                  console.warn(
                    `[leafmem] SHRINK GUARD: remember() refused evaluator-update merge into id=${target.id} ` +
                      `(existing=${existingLen} chars, incoming=${mergedContent.length} chars < ${MERGE_SHRINK_GUARD_RATIO * 100}%). ` +
                      `Creating separate record instead; original content preserved.`,
                  );
                  input = {
                    ...input,
                    content: mergedContent,
                    metadata: {
                      ...(input.metadata ?? {}),
                      shrinkGuard: {
                        refusedMergeInto: target.id,
                        existingLen,
                        incomingLen: mergedContent.length,
                        ratio: MERGE_SHRINK_GUARD_RATIO,
                        mode: "evaluator-update",
                        at: nowIso,
                      },
                    },
                  };
                  // falls through to create-new below
                } else {
                target.content = mergedContent;
                target.summary = summarizeContent(target.content);
                target.confidence = clamp(Math.max(target.confidence, input.confidence ?? 0.7), 0.05, 1);
                target.importance = clamp(Math.max(target.importance, input.importance ?? 0.5), 0, 1);
                applyIncomingMarkers(target, input);
                target.updatedAt = nowIso;
                this.markMergedOver(target, input, "evaluator-update", nowIso);
                await this.persistRecord(records, target);
                await this.syncDerivedState(target);
                return { ...target, scope: { ...target.scope }, tags: [...target.tags] };
                }
              }
            }

            if (decision.action === "contradict") {
              const target = records.find((r) => r.id === decision.targetId);
              if (target) {
                const previousContent = target.content;
                target.content = (decision.resolution || input.content).trim();
                target.summary = summarizeContent(target.content);
                target.confidence = clamp(input.confidence ?? 0.7, 0.05, 1);
                target.importance = clamp(input.importance ?? 0.5, 0, 1);
                // Custom (P1-2): changelog entry makes the contradiction auditable.
                const changelog = Array.isArray(target.metadata?.changelog)
                  ? [...(target.metadata!.changelog as unknown[])]
                  : [];
                changelog.push({
                  date: nowIso,
                  action: "contradict",
                  reason: "evaluator contradiction; previousContent preserved in metadata",
                });
                target.metadata = {
                  ...target.metadata,
                  contradicted: true,
                  previousContent,
                  changelog,
                };
                applyIncomingMarkers(target, input);
                target.updatedAt = nowIso;
                this.markMergedOver(target, input, "evaluator-contradict", nowIso);
                await this.persistRecord(records, target);
                await this.syncDerivedState(target);
                return { ...target, scope: { ...target.scope }, tags: [...target.tags] };
              }
            }
            // action === "add" falls through to create new record below
          } else {
            // Legacy threshold-based dedup (no evaluator)
            const best = candidates[0]!;
            if (best.similarity >= this.dedupeThreshold) {
              const existing = best.record;
              // 🔴 B273 缩水守卫：incoming 不足 existing 一半时拒绝整段替换——
              // 模糊相似≠授权覆盖（ef1b582d 822字覆盖5788字事故）。改走下方新建分支，
              // 原文完整保留；新记录带 shrinkGuard 标记供审计。
              const incomingLen = input.content.trim().length;
              const existingLen = existing.content.length;
              if (existingLen > 0 && incomingLen < existingLen * MERGE_SHRINK_GUARD_RATIO) {
                // eslint-disable-next-line no-console
                console.warn(
                  `[leafmem] SHRINK GUARD: remember() refused threshold-dedupe merge into id=${existing.id} ` +
                    `(existing=${existingLen} chars, incoming=${incomingLen} chars < ${MERGE_SHRINK_GUARD_RATIO * 100}%). ` +
                    `Creating separate record instead; original content preserved.`,
                );
                input = {
                  ...input,
                  metadata: {
                    ...(input.metadata ?? {}),
                    shrinkGuard: {
                      refusedMergeInto: existing.id,
                      existingLen,
                      incomingLen,
                      ratio: MERGE_SHRINK_GUARD_RATIO,
                      at: nowIso,
                    },
                  },
                };
                // falls through to create-new below
              } else {
              // 🔴 B300-L1 跨日事件守卫（2026-12-20，事故谱系第 8+ 次后下沉汇聚点）：
              // 同任务跨日跑次记录相似度必然过阈，但事件日期不同＝不同事实，合并即静默损坏
              // （09-07/11-06/11-14/11-25/12-20 全是此形态；纪律层 --no-dedupe 8 次复发证明靠自觉必失守）。
              // 判据＝两侧事件日期（extractEventTime 既有基础设施＋metadata.day）规范化到 YYYY-MM-DD 后比较；
              // 任一缺失 fail-open 照常合并（不误伤无日期 preference/lesson 的合法更新与 bridge 幂等重导）。
              const incomingDate = mergeEventDate(input.content, input.metadata);
              const existingDate = mergeEventDate(existing.content, existing.metadata);
              if (incomingDate && existingDate && incomingDate !== existingDate) {
                // eslint-disable-next-line no-console
                console.warn(
                  `[leafmem] CROSS-DAY GUARD: remember() refused threshold-dedupe merge into id=${existing.id} ` +
                    `(existingDate=${existingDate}, incomingDate=${incomingDate}). ` +
                    `Different event dates = different facts; creating separate record, original preserved.`,
                );
                input = {
                  ...input,
                  metadata: {
                    ...(input.metadata ?? {}),
                    crossDayGuard: {
                      refusedMergeInto: existing.id,
                      existingDate,
                      incomingDate,
                      at: nowIso,
                    },
                  },
                };
                // falls through to create-new below
              } else {
              // F6（评审采纳）：非等价替换保全原文——同日覆盖盲区从"不可逆丢失"降级为"可恢复"
              // （与 evaluator-contradict 分支 previousContent 同构）。等价重写不存（幂等无损失）。
              const incomingTrimmed = input.content.trim();
              if (incomingTrimmed !== existing.content) {
                existing.metadata = { ...(existing.metadata ?? {}), previousContent: existing.content };
              }
              existing.content = incomingTrimmed;
              existing.summary = input.summary?.trim() || summarizeContent(input.content);
              existing.confidence = clamp(Math.max(existing.confidence, input.confidence ?? 0.7), 0.05, 1);
              existing.importance = clamp(Math.max(existing.importance, input.importance ?? 0.5), 0, 1);
              applyIncomingMarkers(existing, input);
              existing.updatedAt = nowIso;
              this.markMergedOver(existing, input, "threshold-dedupe", nowIso);
              await this.persistRecord(records, existing);
              await this.syncDerivedState(existing);
              return { ...existing, scope: { ...existing.scope }, tags: [...existing.tags] };
              }
              }
            }
          }
        }
      }

      // --- No duplicate found: create new record ---
      // B2（2026-10-22）：写入侧补齐 eventTime / status（只填空，不覆盖显式值）。
      // 放在最内层，MCP / CLI / HTTP / 摄入脚本四条写入通道自动覆盖。
      const enrichment = buildEnrichment({
        content: input.content,
        summary: input.summary,
        kind: input.kind,
        metadata: input.metadata,
      });
      const record: MemoryRecord = {
        id: this.idFactory(),
        scope: normalizeScope(input.scope),
        kind: input.kind,
        content: input.content.trim(),
        summary: input.summary?.trim() || summarizeContent(input.content),
        confidence: clamp(input.confidence ?? 0.7, 0.05, 1),
        // S1 自动重要度（2026-11-29）：未显式给 importance 时按内容信号评分（替代一律 0.5）。
        importance: clamp(input.importance ?? scoreImportance({ content: input.content, source: input.source, kind: input.kind }), 0, 1),
        source: input.source?.trim() || "manual",
        tags: [...new Set((input.tags ?? []).map((tag) => normalizeText(tag)).filter(Boolean))],
        metadata: input.metadata || Object.keys(enrichment).length > 0
          ? { ...(input.metadata ?? {}), ...enrichment }
          : undefined,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      records.push(record);
      await this.persistRecord(records, record);
      await this.syncDerivedState(record);
      return record;
    });
    await this.markReflectIfPrinciple(input);
    return record;
  }

  /**
   * 2026-08-16 lastReflectAt unification. Distillation has TWO channels: the
   * built-in reflect() (needs a paid inferencer) and host-driven maintenance
   * skills that write principles via memory_write (kind=principle +
   * metadata.reflectedAt). Only the built-in path refreshed the marker, so the
   * weekly observer saw a frozen timestamp although distillation kept working
   * (real incident: last_reflect_at stuck at 08-07 for 9 days). Any principle
   * carrying a reflectedAt mark now refreshes the active-context marker, so
   * the observed field matches the actual distillation channel. Idempotent —
   * reflect() also writes the marker itself after its loop.
   */
  private async markReflectIfPrinciple(input: MemoryInput): Promise<void> {
    if (input.kind !== "principle") return;
    const reflectedAt = (input.metadata ?? {}).reflectedAt;
    if (typeof reflectedAt !== "string" || !reflectedAt.trim()) return;
    const scope = normalizeScope(input.scope);
    try {
      const doc = await this.active.read("context", scope);
      const meta = (doc?.metadata ?? {}) as Record<string, unknown>;
      await this.active.write({
        kind: "context",
        scope,
        content: doc?.content ?? "",
        metadata: { ...meta, lastReflectAt: reflectedAt },
      });
    } catch {
      // Marker refresh is best-effort; a failure must not break the write.
    }
  }

  async update(id: string, patch: Partial<MemoryInput>): Promise<MemoryRecord | null> {
    // 2026-09-11: same ceiling as remember() — update() previously allowed
    // patching content past every length gate (G2 gap found in change review).
    if (
      typeof patch.content === "string" &&
      patch.content.length > MAX_MEMORY_CONTENT_CHARS
    ) {
      throw new Error(
        `memory content too long: ${patch.content.length} chars (max ${MAX_MEMORY_CONTENT_CHARS}). ` +
          "Split the memory into smaller atomic records instead of storing an oversized blob.",
      );
    }
    return this.enqueue(async () => {
      const records = await this.store.load();
      const record = records.find((r) => r.id === id);
      if (!record) return null;

      const nowIso = this.now().toISOString();
      const contentChanged = patch.content !== undefined;
      if (patch.content !== undefined) record.content = patch.content.trim();
      if (patch.summary !== undefined) record.summary = patch.summary?.trim() || summarizeContent(record.content);
      else if (contentChanged) record.summary = summarizeContent(record.content);
      if (patch.confidence !== undefined) record.confidence = clamp(patch.confidence, 0.05, 1);
      if (patch.importance !== undefined) record.importance = clamp(patch.importance, 0, 1);
      if (patch.source !== undefined) record.source = patch.source?.trim() || record.source;
      if (patch.tags !== undefined) {
        record.tags = [...new Set(patch.tags.map((t) => normalizeText(t)).filter(Boolean))];
      }
      if (patch.kind !== undefined) record.kind = patch.kind;
      if (patch.scope !== undefined) record.scope = normalizeScope(patch.scope);
      // 2026-11-20：metadata 默认合并而非整包替换。事故背景：宿主两次
      // `update --metadata` 裸写冲掉 supports/eventTime/recallCount（35 条
      // principle 证据链清零，靠备份恢复）。纪律「先 get 合并再写」防不住
      // 忘做——把安全语义下沉到本汇聚点：所有 update 通道（MCP govern /
      // platform / adapters）默认 merge；显式删除某个键传
      // null 值；确需整包替换传 metadataMode:"replace"。
      if (patch.metadata !== undefined) {
        // 🔴 B300-L2：保护键双路径守卫（replace 前滚＋null 拒删），forceProtected 显式出口。
        const prevMeta = (record.metadata ?? {}) as Record<string, unknown>;
        const force = patch.forceProtected === true;
        if (patch.metadata === null || patch.metadataMode === "replace") {
          const next = patch.metadata ? { ...patch.metadata } : {};
          if (!force) {
            for (const key of PROTECTED_LEDGER_KEYS) {
              if (key in prevMeta && !(key in next)) {
                next[key] = prevMeta[key]; // 自动前滚：replace 不得静默丢弃审计/谱系键
                // eslint-disable-next-line no-console
                console.warn(
                  `[leafmem] LEDGER GUARD: update(replace) preserved protected key '${key}' on id=${id} ` +
                    `(pass forceProtected:true to intentionally drop).`,
                );
              }
            }
          }
          record.metadata = Object.keys(next).length > 0 ? next : undefined;
        } else {
          const merged: Record<string, unknown> = { ...prevMeta };
          for (const [key, value] of Object.entries(patch.metadata)) {
            if (value === null) {
              if (!force && (PROTECTED_LEDGER_KEYS as readonly string[]).includes(key) && key in merged) {
                // eslint-disable-next-line no-console
                console.warn(
                  `[leafmem] LEDGER GUARD: update() refused null-delete of protected key '${key}' on id=${id} ` +
                    `(pass forceProtected:true to intentionally delete).`,
                );
                continue; // 拒删：保护键保留
              }
              delete merged[key];
            } else merged[key] = value;
          }
          record.metadata = Object.keys(merged).length > 0 ? merged : undefined;
        }
      }
      // B3：元数据维护不得冒充实内容更新（否则 recency 被整体抬高）
      if (patch.preserveUpdatedAt !== true) record.updatedAt = nowIso;

      // 🔴 2026-12-13 追问 A3 修（空判下沉真汇聚点）：判**更新后 effective 态**——
      // 原 routes 守卫判更新前合并态（旧 summary 非空放行），但 :651-653 contentChanged
      // 时 summary 按新 content 重派生→content-only 空串 PATCH 落成双空（副脑追问实证）。
      // 此处合并＋重派生之后、persistRecord 之前判空 throw：record 是 load() 隔离副本
      // （SQLite 每次新读／InMemory 双重克隆，P2 评审 store.load() 双实现取证），
      // throw 不持久化、不污染共享态、enqueue 队尾吞拒绝不毒化后续任务。
      // 门控内容触及（P2 🟢-2）：metadata-only update 不判（存量双空记录维护不 throw；
      // decay/recallCounts 走 persistRecord 直连不经此路）。HTTP/MCP/SDK 全通道一次封死。
      if ((contentChanged || patch.summary !== undefined) && isEmptyMemoryText(record.content, record.summary)) {
        throw new Error(
          "empty_memory_rejected: 更新后 content 与 summary 均为空（含不可见字符），拒收（禁把记录清成空）",
        );
      }

      await this.persistRecord(records, record);
      await this.syncDerivedState(record);
      return { ...record, scope: { ...record.scope }, tags: [...record.tags] };
    });
  }

  async forget(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const records = await this.store.load();
      const index = records.findIndex((r) => r.id === id);
      if (index === -1) return false;
      records.splice(index, 1);
      await this.deleteRecord(records, id);
      await this.retrieval.deleteVector(id);
      await this.clearEntityLinks(id);
      // 事件层：脱离簇＋空簇清理（FK 也会级联，但空 event 行需显式清）
      try {
        this.eventStore?.detach(id);
      } catch {
        // fail-open
      }
      // Custom (2026-08-10): prune dangling principle.supports references to
      // the deleted record. Every deletion path (MCP govern delete,
      // consolidation scripts, API) lands in forget(), so cleaning here
      // covers them all. In-place mutation: this.update() would deadlock —
      // it enqueues on the same mutationQueue we already hold.
      for (const record of records) {
        const supports = (record.metadata as Record<string, unknown> | undefined)?.supports;
        if (!Array.isArray(supports) || !supports.includes(id)) continue;
        const meta = { ...record.metadata } as Record<string, unknown>;
        meta.supports = (supports as unknown[]).filter((s) => s !== id);
        record.metadata = meta;
        await this.persistRecord(records, record);
      }
      return true;
    });
  }

  async get(id: string): Promise<MemoryRecord | null> {
    const records = await this.store.load();
    return records.find((record) => record.id === id) ?? null;
  }

  /** 🔴 2026-12-14 截断可观测性：全量计数走 SQL COUNT（不加载正文），
   *  scopes 语义与 list() 完全同源（空＝不限），供 export 判 truncated 用。 */
  async count(options: { scopes?: MemoryScope[] } = {}): Promise<number> {
    const store = this.store as SqliteMemoryStore;
    if (typeof store.countItems === "function") {
      return store.countItems(options.scopes);
    }
    // 非 SQLite 后端（测试内存库）退化为全量 list 计数，语义不变
    return (await this.list({ scopes: options.scopes })).length;
  }

  async list(options: MemoryListOptions = {}): Promise<MemoryRecord[]> {
    const records = await this.store.load();
    const sortBy = options.sortBy ?? "updatedAt";
    const sortField = sortBy === "createdAt" ? "createdAt" : "updatedAt";
    const filtered = records
      .filter((record) => matchesRequestedScopes(record.scope, options.scopes))
      .toSorted((left, right) => right[sortField].localeCompare(left[sortField]));
    const offset = options.offset && options.offset > 0 ? options.offset : 0;
    const sliced = offset > 0 ? filtered.slice(offset) : filtered;
    if (options.limit && options.limit > 0) {
      return sliced.slice(0, options.limit);
    }
    return sliced;
  }

  /**
   * Custom (P1-2, 2026-08-07): decay — lower importance for stale, unused
   * records. Deterministic, never deletes (red line R6: demote not drop).
   *
   * A record is decayed when ALL of the following hold:
   *   - it is NOT pinned (tags contain "pinned")          [guard 1]
   *   - it has NOT been recalled within recallFreshDays    [guard 2]
   *     (recallCount===0 or lastRecalledAt older than the window)
   *   - it has NOT been updated within ageDays (it is stale)
   *   - its importance is above targetImportance (nothing to demote)
   *
   * Decay sets importance to targetImportance (default 0.3) and appends a
   * changelog entry, so the operation is auditable and reversible.
   */
  async decay(options: {
    scopes?: MemoryScope[];
    ageDays?: number;
    recallFreshDays?: number;
    targetImportance?: number;
    dryRun?: boolean;
  } = {}): Promise<{
    scanned: number;
    decayed: { id: string; summary?: string; from: number; to: number }[];
    dryRun: boolean;
  }> {
    const ageDays = options.ageDays ?? 180;
    const recallFreshDays = options.recallFreshDays ?? 90;
    const targetImportance = clamp(options.targetImportance ?? 0.3, 0, 1);
    const dryRun = options.dryRun ?? false;
    const now = this.now();

    const records = await this.store.load();
    const scoped = records.filter((r) => matchesRequestedScopes(r.scope, options.scopes));
    const decayed: { id: string; summary?: string; from: number; to: number }[] = [];

    return this.enqueue(async () => {
      for (const record of scoped) {
        if (record.tags.includes("pinned")) continue; // guard 1: pinned exempt
        const recallCount =
          typeof record.metadata?.recallCount === "number" ? (record.metadata.recallCount as number) : 0;
        const lastRecalledAt = typeof record.metadata?.lastRecalledAt === "string" ? (record.metadata.lastRecalledAt as string) : undefined;
        const recalledRecently =
          lastRecalledAt !== undefined &&
          now.getTime() - Date.parse(lastRecalledAt) < recallFreshDays * 24 * 60 * 60 * 1000;
        if (recallCount > 0 && recalledRecently) continue; // guard 2: recently recalled exempt
        const ageMs = now.getTime() - Date.parse(record.updatedAt);
        if (ageMs < ageDays * 24 * 60 * 60 * 1000) continue; // not stale yet
        if (record.importance <= targetImportance) continue; // already low

        // S1 渐进档位（2026-11-29）：一次只降一档，但不低于 targetImportance 地板。
        // 旧行为＝直落 target；新行为＝stepDown 与 target 取较高者（渐进且兼容旧契约）。
        const stepped = stepDownImportance(record.importance);
        const to = Math.max(stepped, targetImportance);
        if (to >= record.importance) continue; // 降无可降
        decayed.push({ id: record.id, summary: record.summary, from: record.importance, to });
        if (dryRun) continue;

        record.importance = to;
        const changelog = Array.isArray(record.metadata?.changelog)
          ? [...(record.metadata!.changelog as unknown[])]
          : [];
        changelog.push({
          date: now.toISOString(),
          action: "decay",
          reason: `stale >${ageDays}d and not recalled within ${recallFreshDays}d (gradual band)`,
          from: decayed[decayed.length - 1]!.from,
          to,
        });
        record.metadata = { ...(record.metadata ?? {}), changelog };
        // Custom (P1-2 hardening, 2026-08-07): intentionally do NOT refresh
        // record.updatedAt. Decay demotes a stale record; touching updatedAt
        // would (a) make it look fresh and boost it via recency — defeating
        // the demotion — and (b) pull it into reflect's recent pool (which
        // filters on updatedAt), risking re-distillation of stale content.
        // The changelog entry's `date` already records when the decay ran.
        await this.persistRecord(records, record);
      }
      return { scanned: scoped.length, decayed, dryRun };
    });
  }

  /**
   * Custom (P1-1, 2026-08-07): principle reflection — periodic distillation.
   *
   * Groups recent lesson/decision memories by primary tag; any cluster with
   * >= clusterSize members is distilled by the inferencer into ONE
   * kind="principle" memory (importance 0.85) that cites the supporting
   * record ids in metadata.supports, so every principle is traceable back to
   * its evidence (stale re-check quality gate).
   *
   * The distillation prompt embeds a consolidation rule (NO COMPUTATION):
   * the LLM must transcribe faithfully and never invent numbers or infer
   * unstated facts.
   *
   * Frequency throttle: last reflect run is stored in active-document
   * metadata (lastReflectAt) with a 6-day default window, so weekly runs
   * proceed but repeated calls within the week are skipped.
   *
   * Returns the created principles (empty if nothing new / throttled /
   * no inferencer). Never throws — any failure is captured per cluster.
   */
  async reflect(options: {
    scopes?: MemoryScope[];
    sinceDays?: number;
    clusterSize?: number;
    maxClusters?: number;
    intervalMs?: number;
    dryRun?: boolean;
  } = {}): Promise<{
    ran: boolean;
    reason?: "no_inferencer" | "fresh" | "no_clusters";
    scanned: number;
    clusters: { tag: string; size: number }[];
    principles: { id: string; summary: string; supports: string[] }[];
  }> {
    const sinceDays = options.sinceDays ?? 14;
    const clusterSize = options.clusterSize ?? 3;
    const maxClusters = options.maxClusters ?? 6;
    const intervalMs = options.intervalMs ?? 6 * 24 * 60 * 60 * 1000;
    const dryRun = options.dryRun ?? false;
    const now = this.now();

    if (!this.inferencer) {
      return { ran: false, reason: "no_inferencer", scanned: 0, clusters: [], principles: [] };
    }

    // Frequency throttle via active-document metadata.
    const scopeForMarker = options.scopes?.[0] ?? { type: "agent", id: "workbuddy" };
    const markerDoc = await this.active.read("context", scopeForMarker);
    const markerMeta = (markerDoc?.metadata ?? {}) as Record<string, unknown>;
    const lastReflectAt = typeof markerMeta.lastReflectAt === "string" ? markerMeta.lastReflectAt : undefined;
    if (lastReflectAt && now.getTime() - Date.parse(lastReflectAt) < intervalMs) {
      return { ran: false, reason: "fresh", scanned: 0, clusters: [], principles: [] };
    }

    const cutoff = now.getTime() - sinceDays * 24 * 60 * 60 * 1000;
    const records = await this.store.load();
    const pool = records.filter(
      (r) =>
        matchesRequestedScopes(r.scope, options.scopes) &&
        (r.kind === "lesson" || r.kind === "decision" || r.kind === "note") &&
        Date.parse(r.updatedAt) >= cutoff &&
        !r.tags.includes("pinned"),
    );

    // Group by primary tag (first non-generic tag).
    const GENERIC_TAGS = new Set(["p0", "p1", "sop", "pinned", "workbuddy", "session"]);
    const byTag = new Map<string, MemoryRecord[]>();
    for (const r of pool) {
      const primary = r.tags.find((t) => !GENERIC_TAGS.has(t.toLowerCase()));
      if (!primary) continue;
      const key = primary.toLowerCase();
      if (!byTag.has(key)) byTag.set(key, []);
      byTag.get(key)!.push(r);
    }
    const clusters = [...byTag.entries()]
      .filter(([, items]) => items.length >= clusterSize)
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, maxClusters);

    const clusterInfo = clusters.map(([tag, items]) => ({ tag, size: items.length }));
    if (clusters.length === 0) {
      return { ran: false, reason: "no_clusters", scanned: pool.length, clusters: [], principles: [] };
    }
    if (dryRun) {
      return { ran: true, scanned: pool.length, clusters: clusterInfo, principles: [] };
    }

    const principles: { id: string; summary: string; supports: string[] }[] = [];
    for (const [tag, items] of clusters) {
      try {
        const evidence = items
          .map((r, i) => `[${i + 1}] id=${r.id} kind=${r.kind} (${r.summary ?? r.content.slice(0, 120).replace(/\s+/g, " ")})`)
          .join("\n");
        const system =
          "You are a memory curator. Distill a cluster of related memories into ONE high-level principle. " +
          "Rules: (1) PREFER UPDATE semantics — one well-supported principle beats several siblings; " +
          "(2) one principle tracks one facet only; (3) match by entity/facet not vague topic; " +
          "(4) resolve vague references to full entity names; (5) preserve history — never claim events that are absent from the evidence; " +
          "(6) NO COMPUTATION — transcribe faithfully, never do arithmetic or infer numbers/facts not stated in the evidence; " +
          "(7) keep unrelated topics separate.";
        const prompt =
          `Cluster tag: "${tag}" (${items.length} memories)\n\nEvidence:\n${evidence}\n\n` +
          "Write ONE principle as plain text with this exact shape:\n" +
          "# <one-sentence conclusion, full subject-verb-object, with entity names>\n" +
          "- 场景：<when this applies>\n" +
          "- 内容：<the distilled rule/insight>\n" +
          "- 动作：<what to do next time>\n" +
          "- 时效：长期有效\n" +
          "- 来源：reflect 蒸馏 " + now.toISOString().slice(0, 10) + "，支撑条目 " + items.map((r) => r.id.slice(0, 8)).join(",") + "\n" +
          "Output ONLY the principle text, nothing else.";

        const result = await this.inferencer({
          kind: "experience",
          system,
          prompt,
          maxChars: 1600,
        });
        if (!result.ok || !result.text.trim()) continue;

        const written = await this.remember({
          scope: scopeForMarker,
          kind: "principle",
          content: result.text.trim(),
          importance: 0.85,
          confidence: 0.75,
          source: "phase7-reflect",
          tags: [tag, "principle", "reflected"],
          metadata: {
            supports: items.map((r) => r.id),
            reflectTag: tag,
            reflectedAt: now.toISOString(),
            lastRefreshedAt: now.toISOString(),
          },
        });
        principles.push({ id: written.id, summary: written.summary ?? "", supports: items.map((r) => r.id) });
      } catch {
        // Per-cluster failure must not abort the whole reflection.
      }
    }

    // Mark last reflect time.
    await this.active.write({
      kind: "context",
      scope: scopeForMarker,
      content: markerDoc?.content ?? "",
      metadata: { ...markerMeta, lastReflectAt: now.toISOString() },
    });

    return { ran: true, scanned: pool.length, clusters: clusterInfo, principles };
  }

  /**
   * Custom (P1-3, 2026-08-07): delta-based user profile maintenance.
   *
   * Builds/refreshes a single section-based "profile" active document from
   * the user's high-confidence preference/identity memories. Instead of
   * letting the LLM rewrite the whole document (which drifts), it asks for
   * delta ops (set_section / append_to_section / remove_section) and applies
   * them mechanically — sections the LLM does not mention are copied
   * verbatim, so prose drift is structurally impossible. Parse failure or
   * zero ops => document unchanged ("can only get better or stay the same").
   *
   * Returns { ran, reason?, sectionsBefore, sectionsAfter, applied }.
   */
  /**
   * 2026-08-10: host-model-driven profile merge (replaces the inferencer-only
   * buildProfile path). The host model supplies updated profile content as
   * section-based markdown; this method merges it at the SECTION level:
   *   - incoming sections whose title matches an existing one → replace it
   *   - incoming sections with new titles → append
   *   - existing sections NOT mentioned in the incoming content → preserved verbatim
   * This guarantees a partial update never wipes unrelated sections.
   */
  async mergeProfile(options: {
    scope?: MemoryScope;
    content: string;
    dryRun?: boolean;
  }): Promise<{ ran: boolean; sectionsBefore: number; sectionsAfter: number; merged: number; content: string; warnings: ProfileWarning[] }> {
    const scope = options.scope ?? { type: "agent", id: "workbuddy" };
    const dryRun = options.dryRun ?? false;
    const existing = await this.active.read("profile", scope);
    const existingContent = existing?.content ?? "";
    const { preamble, sections } = parseProfileSections(existingContent);
    const incoming = parseProfileSections(options.content).sections;

    // Merge at section level: replace by title, append if new, preserve the rest.
    let merged = sections.map((sec) => ({ title: sec.title, body: sec.body }));
    let mergedCount = 0;
    for (const inc of incoming) {
      const idx = merged.findIndex((sec) => sec.title === inc.title);
      if (idx >= 0) {
        merged[idx] = { title: inc.title, body: inc.body };
      } else {
        merged.push({ title: inc.title, body: inc.body });
      }
      mergedCount += 1;
    }

    const nextContent = renderProfileSections(preamble, merged);
    // 🔴 B127-W2（2026-12-06）：写入侧治理告警（提醒非闸门，不阻断写入）。
    // 评审隐患4：日期只扫 §6 节 body 且按行首日期（条目标记），剪枝日志历史日期留档不算。
    const warnings = profileGovernanceWarnings(merged, nextContent, this.now());
    for (const w of warnings) {
      process.stderr.write(`[leafmem] profile 治理告警 ${w.code}（${w.section}）：${w.detail}\n`);
    }
    if (!dryRun && nextContent !== existingContent) {
      await this.active.write({
        kind: "profile",
        scope,
        content: nextContent,
        metadata: { refreshedBy: "host_model", refreshedAt: this.now().toISOString() },
      });
    }
    return {
      ran: true,
      sectionsBefore: sections.length,
      sectionsAfter: merged.length,
      merged: mergedCount,
      content: dryRun ? nextContent : (await this.active.read("profile", scope))?.content ?? nextContent,
      warnings,
    };
  }

  async buildProfile(options: {
    scope?: MemoryScope;
    limit?: number;
    dryRun?: boolean;
  } = {}): Promise<{
    ran: boolean;
    reason?: "no_inferencer" | "no_source_memories";
    sectionsBefore: number;
    sectionsAfter: number;
    applied: number;
    content?: string;
  }> {
    const scope = options.scope ?? { type: "agent", id: "workbuddy" };
    const limit = options.limit ?? 40;
    const dryRun = options.dryRun ?? false;

    if (!this.inferencer) {
      return { ran: false, reason: "no_inferencer", sectionsBefore: 0, sectionsAfter: 0, applied: 0 };
    }

    // Gather high-confidence preference/identity memories as the source of truth.
    const records = await this.store.load();
    const sources = records
      .filter(
        (r) =>
          matchesRequestedScopes(r.scope, [scope]) &&
          (r.kind === "preference" || r.kind === "identity") &&
          r.importance >= 0.6,
      )
      .toSorted((a, b) => b.importance - a.importance)
      .slice(0, limit);

    if (sources.length === 0) {
      return { ran: false, reason: "no_source_memories", sectionsBefore: 0, sectionsAfter: 0, applied: 0 };
    }

    const existing = await this.active.read("profile", scope);
    const existingContent = existing?.content ?? "";
    const { preamble, sections } = parseProfileSections(existingContent);

    const sourceDigest = sources
      .map((r, i) => `[${i + 1}] (${r.kind}, imp=${r.importance}) ${(r.summary ?? r.content).replace(/\s+/g, " ").slice(0, 300)}`)
      .join("\n");

    const existingSectionTitles = sections.map((s) => s.title);
    const system =
      "You maintain a user profile as section-based markdown. You may only modify sections by emitting delta operations; " +
      "any section you do not mention stays exactly as-is. Never invent facts not present in the source memories. " +
      "Output ONLY a JSON array of operations.";
    const prompt =
      `Current profile sections: ${existingSectionTitles.length ? existingSectionTitles.join(" | ") : "(none yet)"}\n\n` +
      `Source memories (preference/identity):\n${sourceDigest}\n\n` +
      'Emit a JSON array of operations. Allowed forms:\n' +
      '  {"op":"set_section","section":"<section title>","content":"<new full section body>"}\n' +
      '  {"op":"append_to_section","section":"<section title>","content":"<lines to append>"}\n' +
      '  {"op":"remove_section","section":"<section title>"}\n' +
      "Guidance: use short, stable section titles (e.g. 工作偏好, 文件路径约定, 沟通偏好, 技术环境). " +
      "Consolidate facts about the SAME topic into ONE section. " +
      (existingSectionTitles.length === 0
        ? "The profile is EMPTY: you MUST create sections covering the important facts from the source memories (one set_section op per topic)."
        : "Only output [] if the existing profile already covers everything in the source memories and nothing is outdated.");

    const result = await this.inferencer({
      kind: "experience",
      system,
      prompt,
      maxChars: 3500,
      currentContent: existingContent,
    });

    if (!result.ok) {
      // Inferencer failure => unchanged (fail-safe).
      return { ran: false, reason: "no_inferencer", sectionsBefore: sections.length, sectionsAfter: sections.length, applied: 0, content: existingContent };
    }

    const ops = parseProfileDeltaOps(result.text);
    const nextSections = applyProfileDeltaOps(sections, ops);
    const nextContent = renderProfileSections(preamble, nextSections);

    if (dryRun || ops.length === 0) {
      return {
        ran: true,
        sectionsBefore: sections.length,
        sectionsAfter: nextSections.length,
        applied: ops.length,
        content: nextContent,
      };
    }

    await this.active.write({
      kind: "profile",
      scope,
      content: nextContent,
      metadata: {
        ...(existing?.metadata ?? {}),
        lastProfileRefreshAt: this.now().toISOString(),
        profileSources: sources.map((s) => s.id),
        appliedOps: ops.length,
      },
    });

    return {
      ran: true,
      sectionsBefore: sections.length,
      sectionsAfter: nextSections.length,
      applied: ops.length,
      content: nextContent,
    };
  }

  async search(query: string, options: MemorySearchOptions = {}): Promise<MemorySearchHit[]> {
    options.signal?.throwIfAborted();
    const normalizedQuery = query.trim();
    if (!normalizedQuery) {
      return [];
    }

    const expandedQuery = this.expandQueryWithSynonyms(normalizedQuery);
    const queryTokens = uniqueTokens(expandedQuery);
    const queryVector = embedTextHash(expandedQuery, this.embeddingDimensions);
    const queryGrams = trigrams(expandedQuery);
    const records = await this.store.load();
    options.signal?.throwIfAborted();
    // E1（2026-10-22）：先剔除非当前事实（superseded/archived）与 as-of 之后才成立的事实，
    // 再进入打分循环。放在这里而不是打分后，是为了让 rerank / FTS / entity 的配额都
    // 不浪费在注定不该出现的记录上（B0.7 实测 rerank 有远程配额，429 后会静默降级）。
    const scopedRecords = records
      .filter((record) => matchesRequestedScopes(record.scope, options.scopes))
      .filter((record) => isSearchable(record, options));
    const entityBoosts = await this.resolveEntityBoosts(normalizedQuery);
    const ftsBoosts = this.ftsBoosts(normalizedQuery, options.scopes);
    const hits: MemorySearchHit[] = [];
    const w = this.weights;

    for (const record of scopedRecords) {
      // B0：命中缓存则跳过 buildSearchText + 分词 + 128 维哈希（原占单次检索 ~87% 耗时）
      let derived = this.searchTextCache.get(record.id);
      if (!derived || derived.updatedAt !== record.updatedAt
          || derived.textVersion !== LeafMem.SEARCH_TEXT_VERSION) {
        const candidateText = buildSearchText(record);
        derived = {
          updatedAt: record.updatedAt,
          textVersion: LeafMem.SEARCH_TEXT_VERSION,
          tokens: uniqueTokens(candidateText),
          vector: embedTextHash(candidateText, this.embeddingDimensions),
          // section 只有 v3 结构化块才有；没有就是空集（不产生 boost）
          // E4.3（2026-10-22）：**aliases 一并参与匹配**。状态页会为同一个主题写
          // 2~3 个同义问法（"备份有没有成功" / "备份正常吗" / "昨天备份成功了吗"），
          // 不同用户/不同时刻会换问法；只认单一 section 标题会漏。
          // 实测依据：陈述式标题对目标查询 0/3 命中，问题式 3/3；别名是对"未预见问法"的廉价兜底。
          sectionGrams: trigrams(
            [String(record.metadata?.section ?? ""), ...aliasList(record.metadata?.aliases)].join(" "),
          ),
        };
        this.searchTextCache.set(record.id, derived);
        if (this.searchTextCache.size > LeafMem.SEARCH_TEXT_CACHE_MAX) {
          // 超限丢最老的一批（Map 保插入序）；本项目 5k~10k 量级不会触发
          const drop = Math.floor(LeafMem.SEARCH_TEXT_CACHE_MAX / 5);
          let i = 0;
          for (const key of this.searchTextCache.keys()) {
            if (i++ >= drop) break;
            this.searchTextCache.delete(key);
          }
        }
      }
      const candidateTokens = derived.tokens;
      const lexical = this.lexicalLenNorm === "sqrt"
        ? tokenOverlapScoreNormalized(queryTokens, candidateTokens)
        : tokenOverlapScore(queryTokens, candidateTokens);
      const hash = clamp(cosineSimilarity(queryVector, derived.vector), 0, 1);
      const entity = entityBoosts.get(record.id) ?? 0;
      const fts = ftsBoosts.get(record.id) ?? 0;
      // Custom (P1-importance): distilled principles get a fixed boost so
      // curated top-level guidance outranks raw fragments on relevance ties.
      const isPrinciple = record.kind === "principle";
      // flat=旧行为（无条件 0.1）；gated=乘 lexical —— 🔴 实测无效：process 型查询的
      // lexical 普遍 ≈1.0，乘上去几乎等于没门控（41 题 process 类 1/2/3 四档全不变）。
      // tiebreak=真正按原注释的字面实现（打平时才让指南上位），由排序阶段处理，不加分。
      // E4.2：section 短语命中（只有 v3 块有 section，天然限定在结构化块上）
      const sectionRatio = trigramCoverage(queryGrams, derived.sectionGrams);
      const sectionBoost =
        sectionRatio > 0 ? SECTION_BOOST * Math.min(1, sectionRatio / SECTION_RATIO_FULL) : 0;
      const principleFactor =
        this.principleBoostMode === "flat" ? 1 : 0;
      const principle = isPrinciple ? principleFactor : 0;
      // 🔴 2026-10-21 借鉴 Retrieval-Driven Reconsolidation（arXiv 2609.16053）：
      // recency 取 updatedAt 与 lastRecalledAt 的较新者——被召回使用过的记忆
      // "保温"（warm），而非只按写入时间衰减；常用=相关的人类记忆特性。
      const lastRecalled = typeof record.metadata?.lastRecalledAt === "string"
        ? (record.metadata.lastRecalledAt as string)
        : record.updatedAt;
      const recencyBase = Date.parse(lastRecalled) > Date.parse(record.updatedAt)
        ? lastRecalled
        : record.updatedAt;
      const recency = computeRecencyBoost(recencyBase, this.now());
      const importance = record.importance;
      const scope = resolveScopeWeight(record.scope, options.scopes);
      // Custom (P1-2): records past their metadata.valid_until window and
      // not superseded-into a successor are demoted (they are known-stale).
      const validUntilPenalty = isPastValidUntil(record, this.now()) ? 0.5 : 1.0;
      const score =
        (lexical * w.lexical +
          hash * w.hash +
          recency * w.recency +
          importance * w.importance +
          scope * w.scope +
          entity * ENTITY_MATCH_BOOST +
          fts * FTS_MATCH_BOOST +
          sectionBoost +
          principle * PRINCIPLE_BOOST) *
        validUntilPenalty;
      const hit: MemorySearchHit = {
        record,
        score,
        reasons: { lexical, hash, recency, importance, scope, entity, fts, principle },
        snippet: buildSnippet(record.content, queryTokens),
        evidence: buildEvidenceRef(record),
      };
      if (score >= (options.minScore ?? 0.18)) {
        hits.push(hit);
      }
    }

    // T2 新鲜度通道（E4 实测修订版）：
    // 原设计是"让低于阈值的候选按时间入场"，但实测 minScore=0.18 **一条都切不掉**
    // （6,101 条记录里，即使毫无词法匹配，hash 相似度 + recency + importance 的基线
    //  就已超过 0.18，maxResults=200 时 200 条全满）⇒ 入场机制无事可做。
    // 改为：对"时间上最新的 N 条"在**排序内**给一个小加权，再统一排序。
    // 语义仍是"值得看一眼"，且不改变 minScore 语义。
    if (options.freshnessBias && hits.length > 0) {
      const topByTime = new Set(
        scopedRecords
          .map((r) => ({ id: r.id, key: temporalSortKey(r) }))
          .sort((a, b) => b.key - a.key)
          .slice(0, FRESHNESS_POOL)
          .map((x) => x.id),
      );
      for (const hit of hits) {
        if (topByTime.has(hit.record.id)) hit.score += TIME_PRIOR_BOOST;
      }
    }

    // principle tie-break（原注释的真实意图：curated 指南在**相关性打平时**上位）。
    // 分差 ≤ PRINCIPLE_TIE_EPSILON 视为打平，此时 principle 优先；否则严格按分数。
    // 这样与本查询无关的原则记录不再白得 0.1（实测该 0.1 足以让无关原则记录
    // 在 process 型查询上霸榜：10 题里 6 题 top1 是无关 principle）。
    const tieBreak = this.principleBoostMode === "tiebreak";
    return hits
      .toSorted((left, right) => {
        const gap = right.score - left.score;
        if (tieBreak && Math.abs(gap) <= PRINCIPLE_TIE_EPSILON) {
          const lp = left.record.kind === "principle" ? 1 : 0;
          const rp = right.record.kind === "principle" ? 1 : 0;
          if (lp !== rp) return rp - lp;
        }
        return gap;
      })
      .slice(0, options.maxResults ?? 8);
  }

  /**
   * 🔴 L3 双向激活（2026-12-03，小龙「能从实体层再召回之前的链接吗」）：
   * 第一轮召回的命中记忆**本身成为新种子**——取其链接实体，沿语义关系边
   * （derives_from/projects_to/references/supersedes/caused_by/prerequisite_of/same_topic）
   * 走到邻居实体，再取邻居实体的链接记忆与 memory_links 邻居，作为扩展候选并入结果。
   * 与 formatLinkedNeighbors 的区别：那个只做展示块不参与排序；本方法让关联记忆真正进入 hits。
   * 防噪声三闸：①只走语义边（co_occurs/mentions 不传播）②一跳＋衰减 ③上限 ≤maxResults/2＋来源标注。
   * fail-open：异常返回原 hits。
   */
  /** 公共入口：供 retrieval 管线调用（P0-1，生产主注入通道在 retrieval.recall）。 */
  async expandHitsViaGraph(hits: MemorySearchHit[], maxResults: number): Promise<MemorySearchHit[]> {
    return this.expandFromHits(hits, maxResults);
  }

  private async expandFromHits(
    hits: MemorySearchHit[],
    maxResults: number,
  ): Promise<MemorySearchHit[]> {
    if (hits.length === 0 || !this.entityStore) return hits;
    // 2026-12-04：枚举单一常量（评审 P2-1）。expand 走全部语义边＋弱信号
    // （受限通道：0.45 衰减＋cap≤maxResults/2＋来源标注），boost 只走 BOOST_RELATIONS。
    const SEMANTIC = new Set<string>([...SEMANTIC_RELATIONS, ...WEAK_RELATIONS]);
    try {
      const seedIds = hits.slice(0, 5).map((h) => h.record.id);
      const hitIds = new Set(hits.map((h) => h.record.id));
      const cap = Math.max(1, Math.floor(maxResults / 2));
      const candidateScore = new Map<string, { score: number; via: string }>();
      const topScore = hits[0]?.score ?? 1;
      for (const seed of hits.slice(0, 5)) {
        const links = await this.entityStore.getLinkedEntities(seed.record.id);
        for (const l of links.slice(0, 6)) {
          // 🔴 P1 修复：getRelationsForEntity 按 created_at DESC LIMIT，
          // 持续新增的 co_occurs 会把语义边挤出窗口 ⇒ 放大 limit 并语义优先排序。
          const relsAll = await this.entityStore.getRelationsForEntity(l.entityId, { limit: 400 });
          const rels = relsAll.filter((r) => SEMANTIC.has(r.relation))
            .concat(relsAll.filter((r) => !SEMANTIC.has(r.relation)).slice(0, 0));
          for (const rel of rels) {
            if (!SEMANTIC.has(rel.relation)) continue;
            const neighbor = rel.sourceEntityId === l.entityId ? rel.targetEntityId : rel.sourceEntityId;
            const nLinks = await this.entityStore.getLinkedMemories(neighbor);
            const idf = 1 / (1 + nLinks.length / ENTITY_IDF_K);
            for (const nl of nLinks.slice(0, 40)) {
              if (hitIds.has(nl.memoryId)) continue;
              const sc = seed.score * 0.45 * idf;
              const prev = candidateScore.get(nl.memoryId);
              if (!prev || prev.score < sc) {
                candidateScore.set(nl.memoryId, { score: sc, via: `实体图·${rel.relation}` });
              }
            }
          }
        }
      }
      if (this.store.linkedNeighborIds) {
        const neighborIds = await this.store.linkedNeighborIds(seedIds, cap * 2);
        for (const nid of neighborIds) {
          if (hitIds.has(nid)) continue;
          const prev = candidateScore.get(nid);
          const sc = topScore * 0.4;
          if (!prev || prev.score < sc) candidateScore.set(nid, { score: sc, via: "记忆链接" });
        }
      }
      if (candidateScore.size === 0) return hits;
      const records = await this.store.load();
      const byId = new Map(records.map((r) => [r.id, r]));
      const extras: MemorySearchHit[] = [];
      for (const [id, meta] of [...candidateScore.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, cap)) {
        const record = byId.get(id);
        if (!record) continue;
        extras.push({
          record,
          score: meta.score,
          evidence: [{ source: "graph-expansion", detail: meta.via, weight: meta.score }],
        } as unknown as MemorySearchHit);
      }
      if (extras.length === 0) return hits;
      return [...hits, ...extras].toSorted((a, b) => b.score - a.score);
    } catch {
      return hits;
    }
  }

  /** B236 R4：哪些id有链接（供 retrieval 覆盖率闸）。 */
  async idsWithLinks(ids: string[]): Promise<Set<string>> {
    return this.store.idsWithLinks ? this.store.idsWithLinks(ids) : new Set();
  }

  async recall(options: MemoryRecallOptions): Promise<MemoryRecallResult> {
    options.signal?.throwIfAborted();
    const query = buildRecallQuery(options.query, options.recentMessages);
    let hits = await this.search(query, options);
    options.signal?.throwIfAborted();
    if ((options as { expandGraph?: boolean }).expandGraph !== false) {
      hits = await this.expandFromHits(hits, options.maxResults ?? 8);
    }
    this.recordRecallCounts(hits);
    options.signal?.throwIfAborted();
    // 🔴 2026-10-21 A-MEM 借鉴：命中记忆的链接邻居作为**附加上下文块**注入
    // （不占 hits 配额——主命中 8 槽常满，填空位设计永不触发）。邻居是
    // 预组织的高相关子集（同主题/因果/取代前体），单独成块防淹没主结果。
    const linkedContext = await this.formatLinkedNeighbors(hits, 900);
    const eventContext = this.formatEventCards(hits, 400, query);
    const graphContext = await this.formatEntityGraphContext(query, hits);
    const navigationContext = formatMemoryNavigation(
      hits.map((hit) => hit.record),
      Math.min(1_200, Math.max(0, options.maxChars ?? 1_200)),
    );
    // 🔴 链接块走 layers.linked 独立通道（不并入 dynamicContext）：runtime 在
    // remote-embeddings 模式下 palaceLayer 取 retrieval 后端结果，memory.recall 的
    // dynamicContext 会被丢弃；layers 是跨后端保留的通道（2026-10-21 实测教训）。
    // 🔴 B236 R4：覆盖率闸真实供给——查命中记录哪些有链接（低档降渲染仅对有链接生效）
    const linkedIds = this.store.idsWithLinks
      ? await this.store.idsWithLinks(hits.map((h) => h.record.id))
      : new Set<string>();
    const dynamicContext = [formatRecallContext(hits, options.maxChars ?? 4_000, linkedIds), graphContext]
      .filter(Boolean)
      .join("\n\n");
    return {
      query,
      hits,
      injectedContext: dynamicContext,
      dynamicContext: dynamicContext || undefined,
      navigationContext: navigationContext || undefined,
      evidence: hits.map((hit) => hit.evidence),
      layers: graphContext || navigationContext || linkedContext || eventContext
        ? { graph: graphContext || undefined, navigation: navigationContext || undefined,
            linked: linkedContext || undefined, event: eventContext || undefined }
        : undefined,
    };
  }

  /**
   * 事件卡（2026-12-04 B117）——「同一事件」的缝合出口。
   *
   * 🔴 为什么不把兄弟片全塞进 hits：实测最大簇 38 片正文合计 47,223 字符，
   * 而注入预算 maxChars=4,000、图扩展 cap=4、每条 ≤220 字 ⇒ 结构性送不达
   * （独立评审 P0-3；与上轮「送达面」教训同族）。
   *
   * 方案：独立通道 layers.event 送「摘要卡＋兄弟 id 索引」，≤400 字，
   * 不抢图扩展名额；全文按 id 走 memory_recall(action=get) 取。
   * 原文永远保留可检索——摘要只做索引不做替代（Zep 摘要丢订单号事故的对策）。
   */
  /**
   * 查询与命中的词面重叠（事件卡相关性闸用）。
   *
   * 🔴 两个实测教训：
   * ①**只比标题（summary）不比正文**——正文里「怎么」「什么」这类疑问词 ubiquitous，
   *   实测「今天天气怎么样」因正文含「AI原生企业怎么定义」的「怎么」而误判相关。
   * ②**过滤通用疑问/停用 2-gram**——它们不构成主题信号。
   */
  private queryOverlapCount(query: string, record: MemoryRecord): number {
    const STOP_GRAMS = new Set([
      "怎么", "什么", "如何", "为什", "为什么", "怎样", "哪些", "哪个", "可以", "是否",
      "今天", "明天", "昨天", "一下", "帮我", "我们", "你们", "这个", "那个", "有没", "没有",
    ]);
    const text = (record.summary ?? "").toLowerCase();
    if (!text) return 0;
    const matched = new Set<string>();
    const tokens = query
      .toLowerCase()
      .replace(/[^\p{Script=Han}a-z0-9\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean);
    for (const t of tokens) {
      if (/^[a-z0-9]+$/.test(t)) {
        if (t.length >= 2 && text.includes(t)) matched.add(t);
      } else {
        for (let i = 0; i + 2 <= t.length; i++) {
          const g = t.slice(i, i + 2);
          if (STOP_GRAMS.has(g)) continue;
          if (text.includes(g)) matched.add(g);
        }
      }
    }
    return matched.size;
  }

  /**
   * 取某记忆所属事件的全簇片段（2026-12-04 B117）。
   * 事件卡只列前几个 id，其余靠此入口取全——**卡里承诺的入口必须真实存在**。
   * 入参可以是记忆 id 或事件 id。
   */
  getEventFragments(id: string): { event: unknown; fragments: Array<{ id: string; seq: number; summary: string }> } | null {
    if (!this.eventStore) return null;
    try {
      const got = this.eventStore.getEventForMemory(id) ?? (() => {
        const ev = this.eventStore!.getEvent(id);
        return ev ? { event: ev, siblings: [] as Array<{ memoryId: string; seq: number }> } : null;
      })();
      if (!got) return null;
      const all = this.eventStore.listFragments(got.event.id);
      return {
        event: got.event,
        fragments: all.map((f) => ({ id: f.memoryId, seq: f.seq, summary: f.summary })),
      };
    } catch {
      return null;
    }
  }

  private formatEventCards(hits: MemorySearchHit[], maxChars: number, query?: string): string {
    if (hits.length === 0 || !this.eventStore) return "";
    try {
      const seen = new Set<string>();
      const cards: string[] = [];
      let used = 0;
      for (const hit of hits.slice(0, 5)) {
        // 🔴 相关性闸（2026-12-04 效果 A/B 抓出）：无关查询（「今天天气怎么样」）
        // 本身就会召回不相关记忆（粗排 top160 词面截断，B116），事件卡会把整簇
        // 38 片一起放大 ⇒ 噪声加剧。实测可区分信号：真相关查询与命中标题词面
        // 重叠 3–5 且分 ≥1.18；无关查询重叠 0 且分 <0.76。
        // 判据：命中与查询无词面重叠 且 分数 <1.0 ⇒ 不产卡（双条件，防误杀长标题）。
        // 低分命中须≥2 个主题词重叠：单个词撞车不算相关
        // （实测「推荐一部电影」撞上「纪检审计部推荐小龙」的「推荐」，1 词重叠是巧合非主题）
        if (query && hit.score < 1.0 && this.queryOverlapCount(query, hit.record) < 2) continue;
        const got = this.eventStore.getEventForMemory(hit.record.id);
        if (!got || seen.has(got.event.id)) continue;
        const { event, siblings } = got;
        if (siblings.length === 0) continue; // 单片事件无需缝合
        seen.add(event.id);
        // 🔴 预算自适应（实测教训）：12 个完整 UUID 索引长 455 字符 > 400 预算，
        // 原实现首卡即 break ⇒ 返回空＝「建了但送不达」，与硬截断丢项同族。
        // 修法＝按剩余预算动态决定列几个 id，**降级而非放弃**；id 用 8 位短前缀
        // （memory_recall(action=search) 可按前缀定位，全 id 见 hits）。
        const head =
          `【同一事件】${event.eventDate} ${event.title.slice(0, 40)}` +
          `（共 ${event.fragmentCount} 片，本次命中其一）`;
        const summary = event.summary ? ` 摘要：${event.summary.slice(0, 100)}` : "";
        const outcome = event.outcome ? ` 结果：${event.outcome.slice(0, 40)}` : "";
        // 🔴 用完整 id 不用短前缀：短 id 无法直接 action=get，读者会误以为可取（送达面三问③）。
        // 预算换数量：能列几个列几个，其余给「取全簇」的可执行入口。
        const budget = maxChars - used - head.length - summary.length - outcome.length - 60;
        const fit = Math.max(1, Math.floor(budget / 37)); // 36 位 UUID + 分隔符
        const shown = siblings.slice(0, Math.min(fit, 6)).map((s) => s.memoryId);
        const more = siblings.length > shown.length
          ? `…另 ${siblings.length - shown.length} 片（用 memory_recall(action=event, id=${event.id}) 取全簇）`
          : "";
        // P5 消费侧：事件关系（涉及/产出/时序）一行展示，预算内最多 3 个
        let relLine = "";
        try {
          const rels = this.eventStore.listRelations(event.id);
          if (rels.length) {
            const LABEL: Record<string, string> = { involves: "涉及", produced: "产出", occurred_in: "发生于", followed: "承接", triggered_by: "触发于", blocked_by: "受阻于" };
            const parts = rels.slice(0, 3).map((r) => `${LABEL[r.relation] ?? r.relation}:${r.targetName.slice(0, 16)}`);
            const line = `\n事件关系：${parts.join("｜")}`;
            if (used + head.length + summary.length + outcome.length + line.length + 120 <= maxChars) relLine = line;
          }
        } catch { /* fail-open */ }
        const card = `${head}${summary}${outcome}${relLine}\n其余片段：${shown.join(",")}${more}`;
        if (used + card.length > maxChars && cards.length > 0) break;
        cards.push(card);
        used += card.length;
      }
      return cards.length ? `🧩 事件缝合（命中片段所属的完整事件）:\n${cards.join("\n")}` : "";
    } catch {
      return "";
    }
  }

  /**
   * Custom (P0-2, 2026-08-07): record recall usage for the top hits.
   * Increments metadata.recallCount / lastRecalledAt on the recall path only
   * (never search(), which is also used for dedupe-candidate collection).
   * Fire-and-forget through the mutation queue: never races with user writes,
   * never blocks or breaks the recall response. 5-minute dedup window per
   * record prevents burst re-counting of the same hit.
   */
  /**
   * 🔴 2026-10-21 A-MEM 式链接邻居上下文块：取 top3 命中的 memory_links 邻居
   * （双向），格式化为"🔗 关联记忆"块（summary 级，≤maxChars）。邻居不占 hits
   * 配额——主命中槽常满，填空位设计永不触发；独立成块防淹没主结果。
   * fail-open：表缺失/查询异常返回空串。
   */
  private async formatLinkedNeighbors(
    hits: MemorySearchHit[],
    maxChars: number,
  ): Promise<string> {
    if (hits.length === 0 || !this.store.linkedNeighborIds) return "";
    const topIds = hits.slice(0, 5).map((h) => h.record.id);
    try {
      const neighborIds = await this.store.linkedNeighborIds(topIds, 4);
      if (neighborIds.length === 0) return "";
      const hitIds = new Set(topIds);
      const records = await this.store.load();
      const lines: string[] = [];
      let used = 0;
      for (const id of neighborIds) {
        if (hitIds.has(id)) continue;
        const record = records.find((r) => r.id === id);
        if (!record) continue;
        const summary = (record.summary?.trim() || record.content.trim())
          .replace(/\s+/g, " ")
          .slice(0, 200);
        const line = `- [链接·${record.kind}] ${summary}（get=memory_recall(action=get, id=${id})）`;
        if (used + line.length > maxChars) break;
        lines.push(line);
        used += line.length;
      }
      return lines.length
        ? `🔗 关联记忆（与命中记忆有显式链接，A-MEM 式邻居）:\n${lines.join("\n")}`
        : "";
    } catch {
      return "";
    }
  }

  /** 🔴 2026-10-21 A-MEM：写记忆间链接（store 无实现时静默）。 */
  async addMemoryLink(sourceId: string, targetId: string, relation: string, confidence = 0.5): Promise<void> {
    if (!this.store.addLink) return;
    await this.store.addLink(sourceId, targetId, relation, confidence);
  }

  private recordRecallCounts(hits: MemorySearchHit[]): void {
    if (hits.length === 0) return;
    const top = hits.slice(0, 3);
    const now = this.now();
    const nowMs = now.getTime();
    void this.enqueue(async () => {
      try {
        const records = await this.store.load();
        const touched: MemoryRecord[] = [];
        for (const hit of top) {
          const id = hit.record.id;
          const lastCounted = this.recentRecallCounts.get(id) ?? 0;
          if (nowMs - lastCounted < 5 * 60_000) continue;
          this.recentRecallCounts.set(id, nowMs);
          const record = records.find((r) => r.id === id);
          if (!record) continue;
          const prev =
            typeof record.metadata?.recallCount === "number"
              ? (record.metadata.recallCount as number)
              : 0;
          record.metadata = {
            ...(record.metadata ?? {}),
            recallCount: prev + 1,
            lastRecalledAt: now.toISOString(),
          };
          // S1 复习回档（2026-11-29）：已衰减记忆被再次想起 → 回升一档（上限 clear）。
          // 条件：带 decay changelog 且距上次衰减 >7 天（防每轮刷档）；pinned 不需要回档（本就豁免衰减）。
          const changelog = Array.isArray(record.metadata?.changelog)
            ? (record.metadata.changelog as { action?: string; date?: string }[])
            : [];
          const lastDecay = [...changelog].reverse().find((c) => c?.action === "decay");
          if (lastDecay?.date) {
            const daysSinceDecay = (nowMs - Date.parse(lastDecay.date)) / 86_400_000;
            if (daysSinceDecay > 7) {
              const boosted = stepUpImportance(record.importance);
              if (boosted > record.importance) {
                const from = record.importance;
                record.importance = boosted;
                record.metadata = {
                  ...record.metadata,
                  changelog: [
                    ...changelog,
                    { date: now.toISOString(), action: "recall-boost", reason: "recalled after decay >7d", from, to: boosted },
                  ],
                };
              }
            }
          }
          touched.push(record);
        }
        for (const record of touched) {
          await this.persistRecord(records, record);
        }
      } catch {
        // Never let counting break recall.
      }
    }).catch(() => undefined);
  }

  async buildNavigation(options: {
    scopes?: MemoryScope[];
    maxItems?: number;
    maxChars?: number;
  } = {}): Promise<string> {
    const records = await this.list({ scopes: options.scopes });
    const items = records
      .toSorted((left, right) => {
        const importance = right.importance - left.importance;
        return importance !== 0 ? importance : right.updatedAt.localeCompare(left.updatedAt);
      })
      .slice(0, options.maxItems ?? 6);
    return formatMemoryNavigation(items, options.maxChars ?? 1_200);
  }

  /** Enqueue a mutating operation so read-modify-write sequences don't interleave. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(fn, fn);
    this.mutationQueue = next.then(() => {}, () => {});
    return next;
  }

  private async persistRecord(records: MemoryRecord[], record: MemoryRecord): Promise<void> {
    if (this.store.upsert) {
      await this.store.upsert(record);
      return;
    }
    await this.store.save(records);
  }

  private async deleteRecord(records: MemoryRecord[], id: string): Promise<void> {
    if (this.store.delete) {
      await this.store.delete(id);
      return;
    }
    await this.store.save(records);
  }

  private async syncDerivedState(record: MemoryRecord): Promise<void> {
    await this.retrieval.indexRecord(record);
    await this.syncEntitiesForRecord(record);
    await this.autoLinkRelated(record);
    this.syncEventAnchor(record);
  }

  /**
   * 事件锚同步（2026-12-04 B117）——写入必经汇聚点。
   *
   * 为什么在这里：remember / update / 去重合流全部经 syncDerivedState，
   * 挂在壳层（如 MCP handler）会漏掉不经壳的通道（修复前两问①）。
   *
   * 行为：先脱离旧簇（正文改写可能换锚），再按新锚挂接；无锚则不建簇。
   * fail-open：事件层是增强，异常绝不阻断写入。
   */
  private syncEventAnchor(record: MemoryRecord): void {
    if (!this.eventStore) return;
    try {
      this.eventStore.detach(record.id);
      this.eventStore.attach({
        memoryId: record.id,
        summary: record.summary,
        content: record.content,
        createdAt: record.createdAt,
      });
    } catch {
      // fail-open
    }
  }

  /**
   * 🔴 L2 记忆间链接自动建（2026-12-03，补 A-MEM 43 天欠账）：
   * 取证：memory_links 仅 764 条覆盖 4.6% 记忆，唯一写入方是 handler 的 supersede（4 条）
   * ⇒ 链接层近乎空置，formatLinkedNeighbors 与 L3 扩展都无料可走。
   * 修法：写入必经汇聚点 syncDerivedState 内，与**同实体高相似既有记忆**建 same_topic 边。
   * 判据：共享 ≥1 实体 且 词面/向量相似度 ≥0.72；每条最多 3 条边（防图爆炸）；
   * 只连 lesson/principle/decision/experience（高价值），跳过自身与已存在边（INSERT OR IGNORE）。
   * fail-open：异常静默，绝不阻断写入。
   */
  private async autoLinkRelated(record: MemoryRecord): Promise<void> {
    if (!this.entityStore || !this.store.addLink) return;
    const LINKABLE = new Set(["lesson", "principle", "decision", "experience"]);
    if (!LINKABLE.has(record.kind)) return;
    try {
      const links = await this.entityStore.getLinkedEntities(record.id);
      if (links.length === 0) return;
      const records = await this.store.load();
      const byId = new Map(records.map((r) => [r.id, r]));
      const text = buildSearchText(record);
      const qTokens = uniqueTokens(text);
      const qVec = embedTextHash(text, this.embeddingDimensions);
      const scored = new Map<string, number>();
      // 🔴 取样偏差修正（2026-12-04 实测）：新记忆常只链到超热门实体（leafmem 1522 peers），
      // 原 slice(-60) 取最近 60 条恰好都不相似 ⇒ 阈值永不命中、链接层不增长。
      // 修法：①按实体 IDF 升序优先（稀有实体信息量高）②热门实体用**同 kind 过滤后再取样**
      // ③取样量随实体热度自适应（冷门全取，热门取 200）④阈值分级：稀有实体 0.68／热门 0.78。
      const withIdf = links.map((l) => ({ l })); // 保持原序，下面按 peers 数动态处理
      for (const { l } of withIdf.slice(0, 6)) {
        const peers = await this.entityStore.getLinkedMemories(l.entityId);
        const hot = peers.length > 200;
        const threshold = hot ? 0.78 : 0.68;
        const sample = hot ? peers.slice(-200) : peers;
        for (const p of sample) {
          if (p.memoryId === record.id || scored.has(p.memoryId)) continue;
          const peer = byId.get(p.memoryId);
          if (!peer || !LINKABLE.has(peer.kind)) continue;
          const pt = buildSearchText(peer);
          const lex = tokenOverlapScore(qTokens, uniqueTokens(pt));
          const vec = clamp(cosineSimilarity(qVec, embedTextHash(pt, this.embeddingDimensions)), 0, 1);
          const sim = Math.max(lex, vec);
          if (sim >= threshold) scored.set(p.memoryId, sim);
        }
      }
      const top = [...scored.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
      for (const [pid, sim] of top) {
        await this.addMemoryLink(record.id, pid, "same_topic", sim);
      }
    } catch {
      // fail-open：链接是增强，不得影响写入
    }
  }

  private async syncEntitiesForRecord(record: MemoryRecord): Promise<void> {
    if (!this.entityStore || !this.entityExtractor) {
      return;
    }

    // 🔴 2026-12-04（关系批处理设计 5.2）：update 重抽只重建 co_occurs，
    // 保留语义边（LLM/规则派生，重建成本高；端点已删的边由 store 清掉）。
    // 原无条件全删＝P0-3 同型：一 update 就抹掉离线批处理产物。
    await this.clearEntityLinks(record.id, { keepSemantic: true });
    const text = [record.summary ?? "", record.content].filter(Boolean).join("\n");
    if (!text.trim()) {
      return;
    }

    const extracted = await this.entityExtractor.extract(text);
    const storedEntities = [];
    for (const entity of extracted) {
      // 🔴 annotate 产物落 unverified＋metadata.provisional（评审 P0-2：不新增 kind）。
      // 继承既有治理全套：BANNED_ENDPOINT_KINDS 禁作语义边端点／TTL 归档／approve 升终态。
      const stored = await this.entityStore.upsertEntity({
        name: entity.name,
        aliases: entity.aliases,
        kind: entity.provisional ? "unverified" : entity.kind,
        metadata: entity.provisional
          ? { provisional: true, suggestedKind: entity.kind, discoveredAt: new Date().toISOString() }
          : undefined,
      });
      storedEntities.push(stored);
      await this.entityStore.link(stored.id, record.id, "mentions");
    }
    for (let i = 0; i < storedEntities.length; i++) {
      for (let j = i + 1; j < storedEntities.length; j++) {
        await this.entityStore.relate({
          sourceEntityId: storedEntities[i]!.id,
          targetEntityId: storedEntities[j]!.id,
          relation: "co_occurs",
          memoryId: record.id,
          confidence: 0.5,
        });
      }
    }

    // 🔴 2026-12-04（评审 P1-8）：保边判据补强——「端点实体存在」≠「关系仍被该
    // 记忆支持」。实体是全局共享节点，正文改写后端点几乎必然仍在库中。
    // 判据＝①两端点都仍在**重抽后**的 entity_links 集内 ②有 evidence 的边，
    // evidence 仍是新正文子串（原文锚定）。任一不满足即删该语义边（可由批处理重建）。
    await this.pruneStaleSemanticEdges(record, text);
  }

  /** 重抽后校验保留下来的语义边是否仍被当前正文支持；不支持者删除。 */
  private async pruneStaleSemanticEdges(record: MemoryRecord, text: string): Promise<void> {
    if (!this.entityStore) return;
    try {
      const links = await this.entityStore.getLinkedEntities(record.id);
      const linkedIds = new Set(links.map((l) => l.entityId));
      const normText = text.replace(/\s+/g, " ").trim();
      const rels = await this.entityStore.getRelationsForMemory(record.id);
      for (const rel of rels) {
        if (!isSemanticRelation(rel.relation)) continue;
        const endpointsAlive = linkedIds.has(rel.sourceEntityId) && linkedIds.has(rel.targetEntityId);
        const evidenceOk = !rel.evidence
          || normText.includes(rel.evidence.replace(/\s+/g, " ").trim());
        if (endpointsAlive && evidenceOk) continue;
        await this.entityStore.removeRelation(rel.id);
      }
    } catch {
      // fail-open：剪枝是增强，不得影响写入
    }
  }

  private async clearEntityLinks(memoryId: string, options?: { keepSemantic?: boolean }): Promise<void> {
    if (!this.entityStore) {
      return;
    }
    await this.entityStore.clearRelationsForMemory(memoryId, options);
    const links = await this.entityStore.getLinkedEntities(memoryId);
    for (const link of links) {
      await this.entityStore.unlink(link.entityId, memoryId);
    }
  }

  /**
   * Custom (P0-3, 2026-08-07): entity boosts with inverse-frequency weighting.
   * For each query-matched entity, every linked record gets a boost of
   *   1 / (1 + linkCount / ENTITY_IDF_K)
   * Rare entities (few links) boost strongly; high-cardinality entities
   * (e.g. "weknora" with 181 links) boost weakly, preventing a flood of
   * weakly-related records from crowding out the genuinely relevant ones.
   * Returns map memoryId -> boostMultiplier in (0,1]; capped at 1.0 after
   * accumulating multi-entity boosts. Fail-safe on any store error.
   */
  private async resolveEntityBoosts(query: string): Promise<Map<string, number>> {
    const boosts = new Map<string, number>();
    if (!this.entityStore || !this.entityExtractor) return boosts;
    try {
      const entityIds = await this.resolveEntityIds(query);
      if (entityIds.size === 0) return boosts;
      // Custom (2026-12-03, entity-graph expansion): 一跳语义邻居扩展。
      // 根因（小龙 12-03 深夜）：召回以查询为中心——只有查询提到的实体的直连记忆
      // 被加权，「改 SOUL 想起 DSH 投影」这类资产联想在结构上不可能发生。
      // 修法：沿 entity_relations 的**语义边**（derives_from/projects_to/references，
      // 排除 co_occurs 防噪声）走到邻居实体，其直连记忆获衰减 boost（×0.5）。
      // 一跳为限；fail-safe 不变。
      const neighborIds = new Set<string>();
      // 2026-12-04：枚举收敛到 entity/types.ts 单一常量（评审 P2-1）。
      // boost 用 BOOST_RELATIONS：supersedes 不进 boost（与 E1/E3 取代降权冲突，
      // 评审 P1-4），只走 expand 受限通道；same_topic/related 同理。
      const BOOST_SET = new Set<string>(BOOST_RELATIONS);
      for (const entityId of entityIds) {
        const relsAll = await this.entityStore.getRelationsForEntity(entityId, { limit: 400 });
        const relations = relsAll.filter((r) => BOOST_SET.has(r.relation));
        for (const rel of relations) {
          if (!BOOST_SET.has(rel.relation)) continue;
          const neighbor = rel.sourceEntityId === entityId ? rel.targetEntityId : rel.sourceEntityId;
          if (!entityIds.has(neighbor)) neighborIds.add(neighbor);
        }
      }
      for (const entityId of entityIds) {
        const links = await this.entityStore.getLinkedMemories(entityId);
        if (links.length === 0) continue;
        const boost = 1 / (1 + links.length / ENTITY_IDF_K);
        for (const link of links) {
          boosts.set(link.memoryId, (boosts.get(link.memoryId) ?? 0) + boost);
        }
      }
      for (const neighborId of neighborIds) {
        const links = await this.entityStore.getLinkedMemories(neighborId);
        if (links.length === 0) continue;
        const boost = 0.5 / (1 + links.length / ENTITY_IDF_K);
        for (const link of links) {
          boosts.set(link.memoryId, (boosts.get(link.memoryId) ?? 0) + boost);
        }
      }
      for (const [id, v] of boosts) boosts.set(id, Math.min(v, 1.0));
    } catch {
      // Fail-safe: entity boost is best-effort only.
    }
    return boosts;
  }

  /**
   * Custom (P0-3, 2026-08-07): FTS5 BM25 lexical-match boosts.
   * Queries the pre-built memory_items_fts table for records whose content
   * lexically matches significant ASCII tokens of the query (proper nouns,
   * tool/tech names). Chinese is not indexed by the default unicode61
   * tokenizer, so this mainly strengthens proper-noun / term queries.
   * Boosts are graded by BM25 rank (best match -> 1.0, decaying), so a
   * keyword shared by many records no longer gives them an equal full boost.
   * Fail-safe: returns an empty map on any error (table missing, bad query,
   * non-sqlite backend), never breaking the search path.
   */
  private ftsBoosts(query: string, scopes?: MemoryScope[]): Map<string, number> {
    const boosts = new Map<string, number>();
    if (!this.sqlitePath) return boosts;
    // Significant ASCII tokens (>=2 chars). CJK is not FTS-indexable here.
    const tokens = [...new Set(
      [...query.toLowerCase().matchAll(/[a-z0-9][a-z0-9_.\-]+/g)].map((m) => m[0]),
    )];
    if (tokens.length === 0) return boosts;
    const ftsQuery = tokens.map((t) => `"${t.replace(/["*^(){}[\]]/g, " ")}"`).join(" OR ");
    try {
      using db = openSqliteDatabase(this.sqlitePath);
      const scopeFilter =
        scopes && scopes.length > 0
          ? ` AND fts.scope IN (${scopes.map(() => "?").join(",")})`
          : "";
      const scopeArgs = scopes && scopes.length > 0 ? scopes.map((s) => `${s.type}:${s.id}`) : [];
      // Custom (P0-3 hardening, 2026-08-07): JOIN memory_items so stale FTS rows
      // (left over from deleted records) cannot occupy the LIMIT 30 quota —
      // measured 16/30 slots wasted before this fix.
      //
      // 🔴 2026-10-22（E3）：再加一道 —— **已失效记录不得参与 FTS**。
      // E3 把 2,411 条标成 superseded 后实测 6 条查询的 fts 分项漂移 0.066~0.538：
      // 它们既占满 LIMIT 30 的名额，又通过 idf 影响全库 BM25 统计量。
      // 语义上也说不通：**已被取代的事实不该影响"当前"答案的排序**。
      const rows = db
        .prepare(
          `SELECT fts.id, bm25(memory_items_fts) AS bm25
           FROM memory_items_fts AS fts
           JOIN memory_items AS m ON m.id = fts.id
           WHERE memory_items_fts MATCH ?${scopeFilter}
             AND COALESCE(json_extract(m.metadata_json,'$.status'),'active')
                 NOT IN ('superseded','archived')
             AND COALESCE(json_extract(m.metadata_json,'$.supersededBy'),'') = ''
           ORDER BY bm25(memory_items_fts) LIMIT 30`,
        )
        .all(ftsQuery, ...scopeArgs) as { id: string; bm25: number }[];
      // bm25() returns negative scores; smaller (more negative) = better match.
      rows.forEach((row, rank) => {
        // Rank decay: rank 0 -> 1.0, rank 29 -> ~0.36; never below 0.3.
        const boost = Math.max(0.3, 1.0 - rank * 0.022);
        boosts.set(row.id, Math.max(boosts.get(row.id) ?? 0, boost));
      });
    } catch {
      // Fail-safe: FTS boost is best-effort only.
    }
    return boosts;
  }

  private async resolveEntityIds(query: string): Promise<Set<string>> {
    if (!this.entityStore) {
      return new Set();
    }

    const entityIds = new Set<string>();
    const trimmed = query.trim();
    if (!trimmed) {
      return new Set();
    }

    const directMatches = await Promise.all([
      this.entityStore.findByName(trimmed),
      this.entityStore.findByAlias(trimmed),
      this.entityStore.searchEntities(trimmed, { limit: 8 }),
    ]);
    const extracted = this.entityExtractor ? await this.entityExtractor.extract(trimmed) : [];

    for (const match of directMatches[0] ? [directMatches[0]] : []) {
      entityIds.add(match.id);
    }
    for (const match of directMatches[1] ? [directMatches[1]] : []) {
      entityIds.add(match.id);
    }
    for (const entity of directMatches[2]) {
      entityIds.add(entity.id);
    }

    for (const entity of extracted) {
      const matched = await this.entityStore.findByName(entity.name);
      if (matched) {
        entityIds.add(matched.id);
      }
      for (const alias of entity.aliases ?? []) {
        const aliasMatch = await this.entityStore.findByAlias(alias);
        if (aliasMatch) {
          entityIds.add(aliasMatch.id);
        }
      }
    }

    return entityIds;
  }

  private async formatEntityGraphContext(query: string, hits: MemorySearchHit[]): Promise<string> {
    if (!this.entityStore) {
      return "";
    }

    const entityIds = await this.resolveEntityIds(query);
    for (const hit of hits.slice(0, 5)) {
      const links = await this.entityStore.getLinkedEntities(hit.record.id);
      for (const link of links) {
        entityIds.add(link.entityId);
      }
    }
    if (entityIds.size === 0) {
      return "";
    }

    const names = new Map<string, string>();
    for (const id of entityIds) {
      const entity = await this.entityStore.getEntity(id);
      if (entity) {
        names.set(id, entity.name);
      }
    }

    const lines: string[] = [];
    const seenRelations = new Set<string>();
    // 🔴 2026-12-04：展示层三修——①limit 4 按 created_at DESC 取数，持续新增的
    // co_occurs 把语义边挤出窗口（与 expandFromHits 的 P1 同型，展示层没修）
    // ②co_occurs 不该占展示位（共现≠关系，对用户无信息）③去重键含 memoryId
    // 导致同一对实体的同种关系按不同来源记忆重复打印。
    const BOOST_AND_WEAK = new Set<string>([...SEMANTIC_RELATIONS, ...WEAK_RELATIONS]);
    for (const id of entityIds) {
      const relsAll = await this.entityStore.getRelationsForEntity(id, { limit: 400 });
      const relations = relsAll.filter((r) => BOOST_AND_WEAK.has(r.relation));
      for (const relation of relations) {
        const source = names.get(relation.sourceEntityId) ?? (await this.entityStore.getEntity(relation.sourceEntityId))?.name;
        const target = names.get(relation.targetEntityId) ?? (await this.entityStore.getEntity(relation.targetEntityId))?.name;
        if (!source || !target) {
          continue;
        }
        // 去重按「实体对＋关系」，不含 memoryId（同一关系多来源只展示一次）
        const key = `${relation.sourceEntityId}:${relation.targetEntityId}:${relation.relation}`;
        if (seenRelations.has(key)) {
          continue;
        }
        seenRelations.add(key);
        lines.push(`- ${source} ${relation.relation} ${target}`);
        if (lines.length >= 8) {
          break;
        }
      }
      if (lines.length >= 8) {
        break;
      }
    }

    if (lines.length > 0) {
      return `Related entity graph:\n${lines.join("\n")}`;
    }
    const entityList = [...names.values()].slice(0, 8);
    return entityList.length > 0 ? `Related entities:\n${entityList.map((name) => `- ${name}`).join("\n")}` : "";
  }
}

export function createLeafMem(options: LeafMemOptions = {}): LeafMem {
  return new LeafMem(options);
}

function createDefaultStore(backend: MemoryStorageBackend, storagePath: string): MemoryStore {
  if (backend === "memory") {
    return new InMemoryStore();
  }
  return new SqliteMemoryStore(deriveSqlitePath(storagePath));
}

function resolveStorageBackend(options: LeafMemOptions): MemoryStorageBackend {
  if (options.storage?.backend) {
    return options.storage.backend;
  }
  if (options.store instanceof InMemoryStore) {
    return "memory";
  }
  return "sqlite";
}

function deriveSqlitePath(storagePath: string): string {
  if (storagePath.endsWith(".sqlite") || storagePath.endsWith(".db")) {
    return storagePath;
  }
  return storagePath.includes(".") ? storagePath : `${storagePath}.sqlite`;
}

function matchesRequestedScopes(recordScope: MemoryScope, requestedScopes?: MemoryScope[]): boolean {
  if (!requestedScopes || requestedScopes.length === 0) {
    return true;
  }
  const key = scopeKey(recordScope);
  return requestedScopes.some(
    (scope) => scopeKey(scope) === key || (scope.type === recordScope.type && scope.id === "*"),
  );
}

function resolveScopeWeight(recordScope: MemoryScope, requestedScopes?: MemoryScope[]): number {
  if (!requestedScopes || requestedScopes.length === 0) {
    return 0.5;
  }
  const key = scopeKey(recordScope);
  const match = requestedScopes.find(
    (scope) => scopeKey(scope) === key || (scope.type === recordScope.type && scope.id === "*"),
  );
  if (!match) {
    return 0;
  }
  return clamp(match.weight ?? 1, 0, 1.5) / 1.5;
}

/**
 * 2026-11-16：识别「结构性分块」——带 chunk 溯源信息的记录。
 *
 * 为什么必须由形态判定而非调用方传参：分块摄入是批量脚本，任何新脚本漏传
 * `dedupe:false` 都会让同模板节（「📌 今日一览」「（文件头）」「今日执行摘要」）
 * 因跨日相似度 >0.85 而互相覆盖，表现为「正文日期 ≠ metadata 日期」且 createdAt 停在旧值。
 * 该缺陷 10-21 批量回填日一次产生 77 条不可见损坏（无报错、无告警）。
 *
 * 判定口径（命中任一即视为结构性分块，禁止模糊合并）：
 * ① metadata.chunk（v3 分块器写入的 index/span/seq）；
 * ② metadata.schema（分块器版本标记，如 v3-structural）；
 * ③ metadata.source_file 且 metadata.section 同时存在（旧版分块器的溯源组合）。
 */
function looksStructuralChunk(metadata: Record<string, unknown> | undefined): boolean {
  if (!metadata) return false;
  if (metadata.chunk && typeof metadata.chunk === "object") return true;
  if (typeof metadata.schema === "string" && metadata.schema.length > 0) return true;
  if (typeof metadata.source_file === "string" && typeof metadata.section === "string") return true;
  return false;
}

/**
 * 🔴 B300-L1 跨日合并守卫的日期判据（2026-12-20，评审 F2/F3 纳入）：
 * 复用 extractEventTime（explicit > 面包屑 > 正文 > docDate > 文件名），另认
 * metadata.day（openclaw daily 块的事件日期，不在 enrich 公共来源内）；
 * 统一规范化为 YYYY-MM-DD（ISO datetime 显式值截日期部分，防同日幂等被字符串差异误伤）。
 * 取不到返回 null＝fail-open（守卫不拦无日期记录的合法合并）。
 */
function mergeEventDate(content: string, metadata: Record<string, unknown> | undefined): string | null {
  const raw =
    extractEventTime({ content, metadata })?.eventTime ??
    (typeof metadata?.day === "string" ? metadata.day : null);
  if (!raw) return null;
  const m = /(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/.exec(raw.trim());
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${m[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function buildSearchText(record: MemoryRecord): string {
  return [
    record.kind,
    record.summary ?? "",
    record.content,
    record.tags.join(" "),
    record.scope.type,
    record.scope.id,
  ]
    .filter(Boolean)
    .join("\n");
}

function applyIncomingMarkers(record: MemoryRecord, input: MemoryInput): void {
  const incomingTags = (input.tags ?? []).map((tag) => normalizeText(tag)).filter(Boolean);
  record.tags = [
    ...new Set([...record.tags, ...incomingTags]),
  ];

  const incomingMetadata = input.metadata ? { ...input.metadata } : undefined;
  const incomingSource = input.source?.trim();
  if (!incomingMetadata && (!incomingSource || incomingSource === record.source)) {
    return;
  }

  const previousMetadata = record.metadata ?? {};
  const nextMetadata: Record<string, unknown> = { ...previousMetadata };
  let metadataConflict = false;
  if (incomingMetadata) {
    for (const [key, value] of Object.entries(incomingMetadata)) {
      if (!(key in nextMetadata)) {
        nextMetadata[key] = value;
      } else if (JSON.stringify(nextMetadata[key]) !== JSON.stringify(value)) {
        metadataConflict = true;
      }
    }
  }
  if (incomingSource && incomingSource !== record.source) {
    nextMetadata.sourceHistory = [
      ...new Set([
        record.source,
        ...stringArray(previousMetadata.sourceHistory),
        ...stringArray(incomingMetadata?.sourceHistory),
        incomingSource,
      ]),
    ];
  }
  if ((incomingSource && incomingSource !== record.source) || metadataConflict) {
    nextMetadata.markerHistory = [
      ...objectArray(previousMetadata.markerHistory),
      {
        source: incomingSource ?? "manual",
        tags: incomingTags,
        metadata: incomingMetadata ?? {},
      },
    ];
  }
  record.metadata = nextMetadata;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && !!entry.trim()) : [];
}

function objectArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object" && !Array.isArray(entry))
    : [];
}

function computeRecencyBoost(iso: string, now: Date): number {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) {
    return 0;
  }
  const ageMs = Math.max(0, now.getTime() - timestamp);
  const ageDays = ageMs / 86_400_000;
  return 1 / (1 + ageDays / 30);
}

/**
 * Custom (P1-2, 2026-08-07): a record whose metadata.valid_until is a past
 * date/time is known-stale and should be demoted in recall scoring.
 * Records carrying metadata.supersededBy are already chained to a successor,
 * so they are treated as resolved (not penalized here).
 */
function isPastValidUntil(record: MemoryRecord, now: Date): boolean {
  const validUntil = record.metadata?.validUntil ?? record.metadata?.valid_until;
  if (typeof validUntil !== "string") return false;
  const ts = Date.parse(validUntil);
  if (Number.isNaN(ts)) return false;
  if (record.metadata?.supersededBy !== undefined) return false; // superseded chain resolves it
  return now.getTime() > ts;
}

// ---------------------------------------------------------------------------
// Custom (P1-3, 2026-08-07): delta-ops profile maintenance
// ---------------------------------------------------------------------------
// A profile document is section-based markdown. Sections are "## <title>"
// blocks; any text before the first section header is the preamble.
// Delta ops let the LLM change only the sections it mentions; every
// unmentioned section is mechanically copied verbatim, so prose drift is
// structurally impossible. Zero ops / parse failure => document unchanged.

export type ProfileSection = { title: string; body: string };

/** Custom (Console Plan-A, 2026-08-07): exported for the governance snapshot. */
export function parseProfileSections(content: string): { preamble: string; sections: ProfileSection[] } {
  const lines = content.split("\n");
  let preamble = "";
  const sections: ProfileSection[] = [];
  let current: ProfileSection | null = null;
  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      current = { title: match[1]!.trim(), body: "" };
      sections.push(current);
    } else if (current) {
      current.body += line + "\n";
    } else {
      preamble += line + "\n";
    }
  }
  return { preamble: preamble.replace(/\n+$/, ""), sections };
}

function renderProfileSections(preamble: string, sections: ProfileSection[]): string {
  const parts: string[] = [];
  if (preamble.trim()) parts.push(preamble.trim());
  for (const s of sections) {
    parts.push(`## ${s.title}\n${s.body.replace(/\n+$/, "")}`);
  }
  return parts.join("\n\n") + "\n";
}

// 🔴 B127-W2（2026-12-06）：画像写入侧治理告警（结构化，便于 maintenance 步骤7 机械分拣）。
export type ProfileWarning = { code: "section_oversize" | "profile_oversize" | "section6_stale" | "injection_budget_exceeded"; section: string; detail: string };

export function profileGovernanceWarnings(
  sections: ProfileSection[],
  content: string,
  now: Date,
): ProfileWarning[] {
  const warnings: ProfileWarning[] = [];
  for (const sec of sections) {
    if (sec.body.length > 2000) {
      warnings.push({ code: "section_oversize", section: sec.title, detail: `节正文 ${sec.body.length} 字符超 2000，建议拆分` });
    }
  }
  if (content.length > 6000) {
    warnings.push({ code: "profile_oversize", section: "(全文)", detail: `画像总长 ${content.length} 字符超 6000，建议剪枝` });
  }
  // 🔴 B311（2026-12-21）：注入预算告警——写入侧对着消费侧真实收放算法核。
  // 根因＝原写入告警只查 2000/6000，与注入 cap 3800 脱节：内容增长后 §5 被
  // 静默挤出，靠晨间审计才发现（写入侧与消费侧预算脱节）。本告警用真实
  // formatProfileForInjection 模拟收放，任何优先级表内的节被挤出即报（§6
  // 设计内不注入不算）。提醒非闸门，与既有告警同语义；处置＝压指针/瘦身到全收。
  const injected = formatProfileForInjection(content);
  const injectedTitles = new Set(
    [...injected.matchAll(/^## ([^\n]+)/gm)].map((m) => m[1]!.trim()),
  );
  const squeezed = sections.filter(
    (s) => /^§[1-5]\b/.test(s.title) && !injectedTitles.has(s.title.trim()),
  );
  if (squeezed.length > 0) {
    warnings.push({
      code: "injection_budget_exceeded",
      section: squeezed.map((s) => s.title).join("、"),
      detail: `注入预算 ${PROFILE_INJECTION_MAX_CHARS} 收放后 ${squeezed.length} 节被挤出（${squeezed.map((s) => s.title.slice(0, 14)).join("、")}）——把已在技能/ENV 有权威承载的细则压成指针或剪枝，直到五节全收；禁静默截节`,
    });
  }
  // §6 剪枝提醒：只扫 §6 节 body，按行首日期（条目标记）；「剪枝日志」行是留档不算活跃条目。
  const s6 = sections.find((s) => s.title.startsWith("§6"));
  if (s6) {
    const cutoff = now.getTime() - 30 * 24 * 3600 * 1000;
    const stale: string[] = [];
    for (const line of s6.body.split("\n")) {
      if (/剪枝日志/.test(line)) continue;
      const m = /^[-*]\s*\[?(\d{4}-\d{2}-\d{2})/.exec(line.trim());
      if (m && Date.parse(m[1]!) < cutoff) stale.push(m[1]!);
    }
    if (stale.length > 0) {
      warnings.push({ code: "section6_stale", section: s6.title, detail: `§6 含 ${stale.length} 条 >30 天条目（${stale.slice(0, 3).join("、")}…），按维护纪律④剪枝` });
    }
  }
  return warnings;
}

type ProfileDeltaOp =
  | { op: "set_section"; section: string; content: string }
  | { op: "append_to_section"; section: string; content: string }
  | { op: "remove_section"; section: string };

/**
 * Parse the LLM's delta-ops JSON. Extremely defensive: any malformed input
 * returns [] (=> the document is left unchanged), never throws.
 */
function parseProfileDeltaOps(text: string): ProfileDeltaOp[] {
  try {
    // Tolerate code fences / leading prose: extract the first JSON array.
    const fenceMatch = /\[[\s\S]*\]/.exec(text);
    if (!fenceMatch) return [];
    const raw = JSON.parse(fenceMatch[0]);
    if (!Array.isArray(raw)) return [];
    const ops: ProfileDeltaOp[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const op = item.op;
      const section = typeof item.section === "string" ? item.section.trim() : "";
      const content = typeof item.content === "string" ? item.content : "";
      if (op === "remove_section" && section) {
        ops.push({ op: "remove_section", section });
      } else if ((op === "set_section" || op === "append_to_section") && section && content.trim()) {
        ops.push({ op, section, content: content.trim() });
      }
    }
    return ops;
  } catch {
    return [];
  }
}

/**
 * Apply delta ops mechanically to the section list. Unmentioned sections are
 * preserved verbatim. Returns a new list (never mutates the input).
 */
function applyProfileDeltaOps(sections: ProfileSection[], ops: ProfileDeltaOp[]): ProfileSection[] {
  let result = sections.map((s) => ({ title: s.title, body: s.body }));
  for (const op of ops) {
    if (op.op === "remove_section") {
      result = result.filter((s) => s.title !== op.section);
      continue;
    }
    const idx = result.findIndex((s) => s.title === op.section);
    if (op.op === "set_section") {
      if (idx >= 0) {
        result[idx] = { title: op.section, body: op.content };
      } else {
        result.push({ title: op.section, body: op.content });
      }
    } else if (op.op === "append_to_section") {
      if (idx >= 0) {
        const prev = result[idx]!;
        result[idx] = { title: op.section, body: (prev.body.replace(/\n+$/, "") + "\n" + op.content).replace(/^\n+/, "") };
      } else {
        result.push({ title: op.section, body: op.content });
      }
    }
  }
  return result;
}

function buildSnippet(content: string, queryTokens: string[]): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  if (normalized.length <= 220) {
    return normalized;
  }
  const lower = normalized.toLowerCase();
  const token = queryTokens.find((entry) => lower.includes(entry));
  if (!token) {
    return `${normalized.slice(0, 217)}...`;
  }
  const index = lower.indexOf(token);
  const start = Math.max(0, index - 90);
  const end = Math.min(normalized.length, index + 130);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < normalized.length ? "..." : "";
  return `${prefix}${normalized.slice(start, end)}${suffix}`;
}

function summarizeContent(content: string): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  if (normalized.length <= 120) {
    return normalized;
  }
  return `${normalized.slice(0, 117)}...`;
}

function normalizeSimilarity(value: number): number {
  return clamp((value + 1) / 2, 0, 1);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * SurfCore 吸收 S1（2026-11-29，MIT Mieksido/surfcore memory-card.js 机制借鉴）：
 * 五档清晰度阶梯（vivid→clear→fuzzy→trace→forgotten），映射 importance。
 * 渐进衰减：一次 decay 只降一档（慢慢模糊而非突然跳变）；R6 红线不变——
 * forgotten 只是最低档标记，记录永不删除。pinned 豁免不变。
 */
export const CLARITY_BANDS = [0.85, 0.65, 0.45, 0.3, 0.15] as const;

/** importance → 档位索引（0=vivid … 4=forgotten）。 */
export function clarityBandOf(importance: number): number {
  for (let i = 0; i < CLARITY_BANDS.length; i += 1) {
    if (importance >= CLARITY_BANDS[i]!) return i;
  }
  return CLARITY_BANDS.length - 1;
}

/** 降一档后的 importance（已在最低档则返回原值）。 */
export function stepDownImportance(importance: number): number {
  const band = clarityBandOf(importance);
  const next = Math.min(band + 1, CLARITY_BANDS.length - 1);
  return next === band ? importance : CLARITY_BANDS[next]!;
}

/**
 * 复习回档（recall-boost）：被再次想起的已衰减记忆回升一档，上限 clear(0.65)
 * 不回 vivid——与 surfcore touchMemories「复习效应」同构。仅对带 decay changelog
 * 且距上次衰减 >7 天的记录生效（防每轮召回都刷档）。
 */
export function stepUpImportance(importance: number): number {
  const band = clarityBandOf(importance);
  if (band <= 1) return importance; // vivid/clear 不回升
  const next = band - 1;
  return Math.min(CLARITY_BANDS[next]!, CLARITY_BANDS[1]!);
}

/**
 * 自动重要度评分（scoreMemory 式，surfcore memory-card.js L1139 机制借鉴）：
 * 写入方未显式给 importance 时，按内容信号给初值（替代一律 0.5）。
 * 信号：用户直接说的/承诺约定/纠正冲突/情绪浓度/太短信息量低。
 * 只影响新建默认值，显式 importance 永远优先。
 */
export function scoreImportance(input: { content: string; source?: string; kind?: string }): number {
  const text = input.content ?? "";
  let score = 0.5;
  const reasons: string[] = [];
  if (input.source === "user-feedback") { score += 0.2; reasons.push("用户反馈"); }
  if (/小龙|用户(说|定|要求|明确|纠正)|原话/.test(text)) { score += 0.12; reasons.push("用户明示"); }
  if (/承诺|约定|答应|说好|下次|回头|待会|明天再/.test(text)) { score += 0.08; reasons.push("承诺/约定"); }
  if (/纠正|批评|道歉|重犯|不要再犯|错了|事故/.test(text)) { score += 0.1; reasons.push("纠正/冲突"); }
  if (/🔴|铁律|红线|必须| NEVER|MUST/.test(text)) { score += 0.08; reasons.push("强约束"); }
  if (/开心|喜欢|震撼|惊喜|难过|焦虑|崩溃|兴奋/.test(text)) { score += 0.05; reasons.push("情绪浓度"); }
  if (text.trim().length < 20) { score -= 0.15; reasons.push("太短/信息量低"); }
  if (input.kind === "principle" || input.kind === "identity") { score += 0.1; reasons.push("原则/身份"); }
  return clamp(score, 0.1, 0.95);
}

function buildRecallQuery(query: string, recentMessages?: string[]): string {
  const parts = [
    query.trim(),
    ...(recentMessages ?? []).map((message) => message.trim()).filter(Boolean),
  ].filter(Boolean);
  return parts.join("\n\n").slice(0, 1200);
}

export function formatRecallContext(hits: MemorySearchHit[], maxChars: number, linkedIds?: Set<string>): string {
  if (hits.length === 0) {
    return "";
  }
  const lines = [
    "Relevant long-term memory:",
    "Use these memories as supporting context.",
    "",
  ];
  let used = lines.join("\n").length;
  // 🔴 2026-12-04（记忆全量利用 L3）：图扩展条目用**摘要块**（省预算），
  // 且优先保证至少若干条扩展进入注入——否则主命中 content 全文耗尽 maxChars 后
  // 扩展条目被 break 掉，等于「召回了但没送达」（本轮实测 palace 层 0/4）。
  const isGraph = (h: MemorySearchHit): boolean =>
    Array.isArray(h.evidence) && h.evidence.some((e) => String((e as { source?: string }).source ?? "") === "graph-expansion");
  const ordered = [...hits.filter((h) => !isGraph(h)), ...hits.filter(isGraph)];
  for (const hit of ordered) {
    const markers = [`id: ${hit.record.id}`, `source: ${hit.record.source}`];
    if (hit.record.tags.length > 0) {
      markers.push(`tags: ${hit.record.tags.join(", ")}`);
    }
    if (hit.record.metadata) {
      markers.push(`metadata: ${JSON.stringify(hit.record.metadata)}`);
    }
    const graph = isGraph(hit);
    // 🔴 B236 R4（2026-12-12）：五档清晰度→消费侧可见性渲染（既有阶梯增量，禁第二套分档）。
    // vivid/clear(0,1)＝全文；fuzzy(2)＝只标题＋get指针（选读）；trace/forgotten(3,4)＝仅索引行。
    // 覆盖率闸（评审Y5）：低档降渲染**仅对已有链接记录**生效（无链接降档＝真丢高危，保持全文）。
    // pinned 豁免；FTS 手动查询不受影响（本函数只渲染自动召回注入面）。
    const band = clarityBandOf(hit.record.importance);
    const pinned = hit.record.tags.includes("pinned");
    // Y1修复：双路径统一 linkedIds 供给单源（删 metadata.hasLinks/evidence 宽松子串——可假阳降无链接记录）
    const hasLinks = linkedIds?.has(hit.record.id) ?? false;
    const degrade = band >= 2 && !pinned && (band < 3 || hasLinks);
    const body = graph
      ? `[图关联] ${(hit.record.summary?.trim() || hit.record.content.trim()).replace(/\s+/g, " ").slice(0, 220)}`
      : degrade
        ? (band === 2
          ? `[选读·fuzzy] ${(hit.record.summary?.trim() || hit.record.content.trim()).replace(/\s+/g, " ").slice(0, 80)}…（全文用 memory_recall action=get id=${hit.record.id}）`
          : `[索引·${band === 3 ? "trace" : "forgotten"}] ${(hit.record.summary?.trim() || "").replace(/\s+/g, " ").slice(0, 50)}（id=${hit.record.id}，手动可查）`)
        : hit.record.content.trim();
    const block = [
      `- [${hit.record.kind}] ${hit.record.scope.type}:${hit.record.scope.id} (score ${hit.score.toFixed(2)})`,
      `  markers: ${markers.join("; ")}`,
      `  ${body}`,
    ].join("\n");
    if (used + block.length + 1 > maxChars) {
      if (graph) continue; // 扩展块小，跳过大的继续尝试小的，尽量送达
      break;
    }
    lines.push(block);
    used += block.length + 1;
  }
  return lines.join("\n").trim();
}

export function formatMemoryNavigation(records: MemoryRecord[], maxChars: number): string {
  if (records.length === 0 || maxChars < 120) {
    return "";
  }
  const lines = [
    "Memory navigation:",
    "Use memory_recall(action=get, id=...) to inspect exact records; use memory_recall(action=task_window, taskId=..., message=current query) for task-linked context.",
    "",
  ];
  let used = lines.join("\n").length;
  for (const record of records) {
    const summary = (record.summary?.trim() || record.content.trim()).replace(/\s+/g, " ");
    const taskId = stringMetadata(record.metadata, "taskId");
    const taskLine = taskId ? ` task=memory_recall(action=task_window, taskId=${taskId}, message=current query)` : "";
    const line =
      `- ${record.kind} ${record.scope.type}:${record.scope.id} id=${record.id} ` +
      `get=memory_recall(action=get, id=${record.id})${taskLine} summary=${summary}`;
    if (used + line.length + 1 > maxChars) {
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length > 3 ? lines.join("\n").trim() : "";
}

function buildEvidenceRef(record: MemoryRecord): MemoryEvidenceRef {
  const tools: MemoryEvidenceRef["tools"] = [
    {
      name: "memory_recall",
      arguments: { action: "get", id: record.id },
    },
  ];
  const taskId = stringMetadata(record.metadata, "taskId");
  if (taskId) {
    tools.push({
      name: "memory_recall",
      arguments: { action: "task_window", taskId, message: "<current query>" },
    });
  }
  return {
    recordId: record.id,
    scope: { ...record.scope },
    source: record.source,
    tags: [...record.tags],
    metadata: record.metadata ? { ...record.metadata } : undefined,
    tools,
  };
}

function stringMetadata(metadata: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
