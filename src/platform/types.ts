import type {
  MemoryRecallResult,
  MemoryRecord,
  MemoryScope,
  MemorySearchHit,
} from "../core/types.js";
import type { MemoryCaptureResult } from "../runtime/types.js";

// ---------------------------------------------------------------------------
// Product-level context model
// ---------------------------------------------------------------------------

/**
 * The shared coordinate system across managed API, coding agent surface,
 * embedded runtime surface, bridge layer, and console.
 */
export type MemoryContext = {
  projectId: string;
  repoId?: string;
  userId?: string;
  agentId?: string;
  agentIds?: string[];
  sessionId?: string;
  taskId?: string;
  /** 2026-08-10: true = no scope filtering at all (console "全部记忆" view). */
  allScopes?: boolean;
  /** 2026-08-10: browse one explicit scope of any type (console scope picker). */
  anyScope?: { type: string; id: string };
};

/**
 * Result of resolving a MemoryContext into core-level scopes.
 *
 * `writeScope`  — the single primary scope used when persisting a durable record.
 * `recallScopes` — ordered scope list used for search and layered recall.
 */
export type ResolvedScopes = {
  writeScope: MemoryScope;
  recallScopes: MemoryScope[];
};

// ---------------------------------------------------------------------------
// Product-level memory kind additions
// ---------------------------------------------------------------------------

export const PRODUCT_MEMORY_KINDS = [
  "repo_convention",
  "workflow_rule",
  "task_state",
] as const;

export type ProductMemoryKind = (typeof PRODUCT_MEMORY_KINDS)[number];

// ---------------------------------------------------------------------------
// Platform service input / output types
// ---------------------------------------------------------------------------

export type CaptureTurnInput = {
  context: MemoryContext;
  userMessage: string;
  assistantMessage?: string;
  recentMessages?: string[];
  toolContext?: string;
  taskTitle?: string;
};

export type RecallInput = {
  context: MemoryContext;
  message: string;
  recentMessages?: string[];
  toolContext?: string;
  maxChars?: number;
  inspect?: boolean;
  /** E1：包含 superseded/archived（默认不含） */
  includeInactive?: boolean;
  /** E1：as-of 查询（按 eventTime 切片；缺 eventTime 的记录仍可见） */
  asOf?: string;
};

export type WriteMemoryInput = {
  context: MemoryContext;
  kind: string;
  content: string;
  summary?: string;
  confidence?: number;
  importance?: number;
  source?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  /** 2026-10-22：false = 跳过服务端语义去重（分块摄入用，见 core/types.ts MemoryInput.dedupe）。 */
  dedupe?: boolean;
};

export type ListMemoriesInput = {
  context: MemoryContext;
  scopeTargets?: Array<"project" | "repo" | "user" | "agent" | "session" | "task">;
  kinds?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  limit?: number;
  cursor?: string;
};

export type MemoryRecordRef = {
  context: MemoryContext;
  id: string;
};

export type UpdateMemoryInput = {
  /** 元数据维护类写入（回填/标记）传 true：不刷新 updatedAt，避免污染 recency */
  preserveUpdatedAt?: boolean;
  kind?: string;
  content?: string;
  summary?: string;
  confidence?: number;
  importance?: number;
  source?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  /** 2026-11-20：默认 merge（防裸写冲掉既有键）；显式整包替换传 "replace" */
  metadataMode?: "merge" | "replace";
  /** B300-L2：显式放行受保护台账键的删除/replace 丢弃（默认引擎拒绝） */
  forceProtected?: boolean;
};

// ---------------------------------------------------------------------------
// Recall inspection
// ---------------------------------------------------------------------------

export type RecallInspection = {
  context: MemoryContext;
  message: string;
  injectedContext: string;
  stableContext?: string;
  dynamicContext?: string;
  navigationContext?: string;
  layers?: {
    active?: string;
    task?: string;
    retrieval?: string;
    palace?: string;
    graph?: string;
    navigation?: string;
    linked?: string;
  };
  hits?: MemorySearchHit[];
};

// ---------------------------------------------------------------------------
// Governance snapshot (Console Plan-A, 2026-08-07)
// ---------------------------------------------------------------------------
// Read-only view of the P0/P1 enhancement outputs so the Console can surface
// what the engine actually distilled: the user profile, distilled principles,
// and recall/entity usage stats.

export type ProfileSectionView = {
  title: string;
  content: string;
};

export type PrincipleView = {
  id: string;
  summary: string;
  // 2026-08-12: full text so the console can expand in place (previously the
  // insight page only showed summary + tags).
  content: string;
  tags: string[];
  importance: number;
  supportsCount: number;
  lastRefreshedAt?: string;
};

export type RecallHotItem = {
  id: string;
  kind: string;
  recallCount: number;
  lastRecalledAt?: string;
  summary: string;
};

export type GovernanceSnapshot = {
  profile: {
    present: boolean;
    updatedAt?: string;
    preamble: string;
    sections: ProfileSectionView[];
  };
  principles: PrincipleView[];
  stats: {
    principleCount: number;
    totalRecallCount: number;
    entityCount: number;
    entityLinkCount: number;
  };
  recallHot: RecallHotItem[];
};

// ---------------------------------------------------------------------------
// Platform service contract
// ---------------------------------------------------------------------------

export interface PlatformMemoryService {
  resolveContextScopes(context: MemoryContext): ResolvedScopes;

  captureTurn(input: CaptureTurnInput): Promise<MemoryCaptureResult>;

  buildRecall(input: RecallInput): Promise<MemoryRecallResult>;

  inspectRecall(input: RecallInput): Promise<RecallInspection>;

  writeMemory(input: WriteMemoryInput): Promise<MemoryRecord>;

  listMemories(input: ListMemoriesInput): Promise<MemoryRecord[]>;

  /** Enumerate all durable records regardless of scope (console scope picker). */
  listAllMemories(limit?: number): Promise<MemoryRecord[]>;

  /** 🔴 2026-12-14 截断可观测性：与 listMemories 同 scope 解析的全量计数（SQL COUNT，不加载正文）。 */
  countMemories(input: { context: MemoryContext; scopeTargets?: ListMemoriesInput["scopeTargets"] }): Promise<number>;

  getMemory(input: MemoryRecordRef): Promise<MemoryRecord | null>;

  updateMemory(input: {
    ref: MemoryRecordRef;
    patch: UpdateMemoryInput;
  }): Promise<MemoryRecord | null>;

  deleteMemory(input: MemoryRecordRef): Promise<boolean>;

  /** Custom (Console Plan-A, 2026-08-07): read-only governance snapshot. */
  getGovernanceSnapshot(input: { context: MemoryContext }): Promise<GovernanceSnapshot>;

  /** S2（2026-11-29）：动机层访问器——purpose 路由复用既有 LeafMem 实例（不建第二存储）。 */
  purposeMemory(): import("../core/memory.js").LeafMem;
}
