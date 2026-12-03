// ---------------------------------------------------------------------------
// Entity types
// ---------------------------------------------------------------------------

export type Entity = {
  id: string;
  name: string;
  aliases: string[];
  kind: EntityKind;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type EntityKind = "person" | "project" | "tech" | "tool" | "org" | (string & {});

export type EntityLink = {
  entityId: string;
  memoryId: string;
  relation: string;
  confidence: number;
  createdAt: string;
};

export type EntityRelation = {
  id: string;
  sourceEntityId: string;
  targetEntityId: string;
  relation: string;
  memoryId?: string;
  confidence: number;
  createdAt: string;
  /** 2026-12-04：边的原文依据（LLM 批处理必带）。update 后锚定校验用。 */
  evidence?: string;
  /** 2026-12-04：生成时记忆正文 hash；不匹配＝边可能失效（stale）。 */
  contentHash?: string;
  /** 2026-12-04：产出通道（llm-batch / rule / manual），重跑清理按此区分。 */
  origin?: string;
};

/**
 * 🔴 语义关系枚举唯一常量（2026-12-04，评审 P2-1：原散落 4 处副本，
 * 本轮根因正是 boost 与 expand 两处不一致）。新增关系只改这里。
 * `projects_to` 为预留（当前无生产者，仅历史手工边使用）。
 */
export const SEMANTIC_RELATIONS = [
  "derives_from",
  "projects_to",
  "references",
  "supersedes",
  "caused_by",
  "prerequisite_of",
] as const;

/** 参与召回加权的语义边（supersedes 除外：与 E1/E3 取代降权语义冲突，评审 P1-4）。 */
export const BOOST_RELATIONS = [
  "derives_from",
  "projects_to",
  "references",
  "caused_by",
  "prerequisite_of",
] as const;

/** 弱信号：只走 expand（受限通道），不进 boost。 */
export const WEAK_RELATIONS = ["same_topic", "related"] as const;

/** LLM 批处理允许产出的关系（不含 projects_to 预留项）。 */
export const BATCH_RELATIONS = [
  "derives_from",
  "supersedes",
  "caused_by",
  "prerequisite_of",
  "references",
] as const;

/** 🔴 语义边端点质量黑名单（评审 P0-1：L1 兜底主题词不得作语义边端点）。 */
export const BANNED_ENDPOINT_KINDS = new Set(["topic", "unverified", "archived"]);

export function isSemanticRelation(relation: string): boolean {
  return (SEMANTIC_RELATIONS as readonly string[]).includes(relation);
}

// ---------------------------------------------------------------------------
// Entity store interface
// ---------------------------------------------------------------------------

export interface EntityStore {
  upsertEntity(input: {
    name: string;
    aliases?: string[];
    kind: EntityKind;
    metadata?: Record<string, unknown>;
  }): Promise<Entity>;

  findByName(name: string): Promise<Entity | null>;
  findByAlias(alias: string): Promise<Entity | null>;
  getEntity(id: string): Promise<Entity | null>;

  link(entityId: string, memoryId: string, relation: string, confidence?: number): Promise<void>;
  unlink(entityId: string, memoryId: string): Promise<void>;
  relate(input: {
    sourceEntityId: string;
    targetEntityId: string;
    relation: string;
    memoryId?: string;
    confidence?: number;
    evidence?: string;
    contentHash?: string;
    origin?: string;
  }): Promise<EntityRelation>;
  /** 按产出通道清某记忆的语义边（批处理重跑前清旧产物）；返回删除数。 */
  clearRelationsByOrigin(memoryId: string, origin: string): Promise<number>;
  /** 按 id 删单条关系边（正文改写后失效边剪枝用）。 */
  removeRelation(relationId: string): Promise<void>;
  /**
   * Clear relations derived from a memory.
   * `keepSemantic` (2026-12-04, relation-batch design 5.2): on the update path,
   * preserve non-co_occurs semantic edges (LLM/rule-derived, costly to rebuild)
   * whose endpoints still exist; co_occurs is always rebuilt by re-extraction.
   * The forget path passes nothing (full clear).
   */
  clearRelationsForMemory(memoryId: string, options?: { keepSemantic?: boolean }): Promise<void>;

  getLinkedMemories(entityId: string): Promise<EntityLink[]>;
  getLinkedEntities(memoryId: string): Promise<EntityLink[]>;
  getRelationsForEntity(entityId: string, options?: { limit?: number }): Promise<EntityRelation[]>;
  getRelationsForMemory(memoryId: string): Promise<EntityRelation[]>;

  searchEntities(query: string, options?: { limit?: number }): Promise<Entity[]>;
  listEntities(options?: { limit?: number }): Promise<Entity[]>;

  /**
   * Custom (Console Plan-A, 2026-08-07): aggregate entity-graph stats for the
   * governance view. Read-only and cheap; call sites treat failure as "no data".
   */
  getEntityStats(): Promise<{ entityCount: number; totalLinks: number }>;
}

// ---------------------------------------------------------------------------
// Entity extractor interface
// ---------------------------------------------------------------------------

export type ExtractedEntity = {
  name: string;
  kind: EntityKind;
  aliases?: string[];
};

export interface EntityExtractor {
  extract(text: string): Promise<ExtractedEntity[]>;
}
