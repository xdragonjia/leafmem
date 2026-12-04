/**
 * 事件锚解析（2026-12-04，B117）。
 *
 * 事实依据：98.6% 的经历日志正文头部自带 `[YYYY-MM-DD·标题]` 结构
 * （实测 5,556/5,636 条 daily-log），这是零 LLM 成本的确定性事件锚。
 *
 * 同构物：Graphiti SagaNode（同一事件的多 episode 聚成故事线）、
 * LangChain ParentDocumentRetriever 的 parent_id（写入时归属比事后聚类稳）。
 */

/** 锚正则：正文头部 `[日期·标题]`，分隔符兼容 · 与 • */
const ANCHOR_RE = /\[(\d{4}-\d{2}-\d{2})[·•]([^\]]{4,120})/;

/**
 * 分片后缀：`·1/2`、`·续1`、`·续2/3` 等。
 * 🔴 必须先剥后缀再取 key，否则同一事件会被拆成多个 anchor
 * （实测：不剥后缀 445 簇/1,349 条，剥后 719 簇/2,278 条，缝合率差 40%）。
 */
const FRAGMENT_SUFFIX_RE = /[·•]\s*(续)?\d+\s*(\/\s*\d+)?\s*$/;

/** 分片号：从 `·2/4` 提取 2，用于业务序（入库序≠业务序，回填片段会错位） */
const FRAGMENT_NUM_RE = /[·•]\s*(?:续)?(\d+)\s*\/\s*\d+\s*$/;

export interface EventAnchor {
  /** 业务日期 YYYY-MM-DD */
  date: string;
  /** 归一化后的事件标题（剥分片后缀与尾部省略号） */
  title: string;
  /** 唯一键 `date|title`，全标题不截断 */
  anchorKey: string;
  /** 分片号（标题带 ·n/m 时有值），用于簇内业务序 */
  fragmentNum?: number;
}

/**
 * 从记忆文本解析事件锚。
 *
 * 只扫头部：实测全部锚 offset=0（在 summary 或 content 开头），
 * 扫全文会把正文中引用的其他日期误当锚。
 */
export function parseEventAnchor(summary?: string | null, content?: string | null): EventAnchor | null {
  const head = `${summary ?? ""}\n${(content ?? "").slice(0, 300)}`;
  const m = ANCHOR_RE.exec(head);
  if (!m) return null;
  const date = m[1]!;
  const rawTitle = m[2]!.trim();
  const numMatch = FRAGMENT_NUM_RE.exec(rawTitle);
  const fragmentNum = numMatch ? Number(numMatch[1]) : undefined;
  const title = rawTitle.replace(FRAGMENT_SUFFIX_RE, "").replace(/…+$/, "").trim();
  if (title.length < 4) return null;
  return { date, title, anchorKey: `${date}|${title}`, fragmentNum };
}

/** 事件 id：由归一化 anchorKey 派生，与 UNIQUE 约束同源 */
export function eventIdFromAnchor(anchorKey: string): string {
  // 轻量稳定 hash（不引 crypto，保持本模块零依赖可在浏览器/测试环境用）
  let h = 0x811c9dc5;
  for (let i = 0; i < anchorKey.length; i++) {
    h ^= anchorKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `evt_${h.toString(16).padStart(8, "0")}`;
}
