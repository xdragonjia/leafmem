import type { MemoryRecord, MemoryScope, MemorySearchHit } from "../core/types.js";
import type { MemoryEmbeddingProviderConfig, MemoryQmdConfig, MemoryRetrievalBackend } from "../system/types.js";
import type { VectorStore } from "./vector-store.js";

export type RetrievalHit = {
  source: "builtin" | "qmd";
  score: number;
  snippet: string;
  record?: MemoryRecord;
  searchHit?: MemorySearchHit;
  path?: string;
  metadata?: Record<string, unknown>;
};

export type RetrievalRecallResult = {
  query: string;
  hits: RetrievalHit[];
  injectedContext: string;
};

export type EmbeddingVector = number[];

export interface MemoryEmbeddingProvider {
  readonly id: string;
  embedQuery(text: string, signal?: AbortSignal): Promise<EmbeddingVector>;
  embedDocuments(texts: string[], signal?: AbortSignal): Promise<EmbeddingVector[]>;
}

export type RetrievalManagerOptions = {
  memory: {
    // 2026-10-22：把 E1/E4 的检索选项一并开放——否则 retrieval 层无法把
    // includeInactive / asOf / freshnessBias 传给 core（漏一个就是"选项被静默丢弃"）。
    search(query: string, options?: {
      scopes?: MemoryScope[];
      maxResults?: number;
      minScore?: number;
      includeInactive?: boolean;
      asOf?: string;
      freshnessBias?: boolean;
      signal?: AbortSignal;
    }): Promise<MemorySearchHit[]>;
    list(options?: { scopes?: MemoryScope[]; limit?: number }): Promise<MemoryRecord[]>;
    /** B236 R4：哪些id有链接（覆盖率闸）。 */
    idsWithLinks?(ids: string[]): Promise<Set<string>>;
  };
  backend?: MemoryRetrievalBackend;
  embeddings?: MemoryEmbeddingProviderConfig;
  qmd?: MemoryQmdConfig;
  embeddingProvider?: MemoryEmbeddingProvider;
  vectorStore?: VectorStore;
  /** B0.6（2026-10-22）：文档向量的持久缓存（跨进程）。缺失则退化为纯内存缓存。 */
  vectorCache?: {
    getMany(ids: string[], modelId: string): Map<string, { updatedAt: string; modelId: string; vector: number[] }>;
    putMany(entries: Array<{ id: string; updatedAt: string; modelId: string; vector: number[] }>): void;
    /** 2026-12-01：删除级联清缓存（防孤儿向量）。可选以兼容旧实现。 */
    deleteMany?(ids: string[]): number;
  };
};
