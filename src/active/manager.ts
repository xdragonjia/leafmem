import { normalizeScope, type MemoryScope } from "../core/types.js";
import type { MemoryInferencerResult } from "../system/types.js";
import type {
  ActiveMemoryDocument,
  ActiveMemoryKind,
  ActiveMemoryManagerOptions,
} from "./types.js";

const DEFAULT_CONTEXT_MAX_CHARS = 400;
const DEFAULT_EXPERIENCE_MAX_CHARS = 800;

export class ActiveMemoryManager {
  private readonly now: () => Date;
  private readonly contextMaxChars: number;
  private readonly experienceMaxChars: number;

  constructor(private readonly options: ActiveMemoryManagerOptions) {
    this.now = options.now ?? (() => new Date());
    this.contextMaxChars = options.contextMaxChars ?? DEFAULT_CONTEXT_MAX_CHARS;
    this.experienceMaxChars = options.experienceMaxChars ?? DEFAULT_EXPERIENCE_MAX_CHARS;
  }

  async read(kind: ActiveMemoryKind, scope: MemoryScope): Promise<ActiveMemoryDocument | null> {
    return await this.options.store.get(kind, normalizeScope(scope));
  }

  async write(input: {
    kind: ActiveMemoryKind;
    scope: MemoryScope;
    content: string;
    metadata?: Record<string, unknown>;
  }): Promise<ActiveMemoryDocument> {
    return await this.options.store.put({
      kind: input.kind,
      scope: normalizeScope(input.scope),
      content: input.content.trim(),
      metadata: input.metadata,
      updatedAt: this.now().toISOString(),
    });
  }

  async clearContext(scope: MemoryScope): Promise<boolean> {
    return await this.options.store.delete("context", normalizeScope(scope));
  }

  async distillContext(input: {
    scope: MemoryScope;
    sessionSummary: string;
    maxChars?: number;
  }): Promise<ActiveMemoryDocument> {
    const scope = normalizeScope(input.scope);
    const current = await this.read("context", scope);
    const maxChars = input.maxChars ?? this.contextMaxChars;
    const fallback = clampChars(input.sessionSummary.trim(), maxChars);
    const result = await this.infer({
      kind: "context",
      system:
        "Summarize the working context into a concise active-memory note. " +
        "Keep current task state, decisions, pending items, and blockers.",
      prompt: input.sessionSummary,
      maxChars,
    });
    return await this.write({
      kind: "context",
      scope,
      content: result.ok ? clampChars(result.text, maxChars) : fallback,
      metadata: current?.metadata,
    });
  }

  async distillExperience(input: {
    scope: MemoryScope;
    newData: string;
    maxChars?: number;
  }): Promise<ActiveMemoryDocument> {
    const scope = normalizeScope(input.scope);
    const current = await this.read("experience", scope);
    const maxChars = input.maxChars ?? this.experienceMaxChars;
    const fallback = clampChars(
      [current?.content.trim(), input.newData.trim()].filter(Boolean).join("\n\n"),
      maxChars,
    );
    const result = await this.infer({
      kind: "experience",
      system:
        "Maintain a concise reusable experience document. Keep durable lessons, strategies, and behavior guidance. " +
        "Do not keep raw conversational detail.",
      prompt: buildExperiencePrompt(current?.content, input.newData),
      currentContent: current?.content,
      maxChars,
    });
    return await this.write({
      kind: "experience",
      scope,
      content: result.ok ? clampChars(result.text, maxChars) : fallback,
      metadata: current?.metadata,
    });
  }

  async formatRecall(scope: MemoryScope): Promise<string> {
    const context = await this.read("context", scope);
    const experience = await this.read("experience", scope);
    // Custom (2026-08-09): inject the distilled user profile into recall.
    // Previously the profile was built by maintenance(profile) but never fed
    // back into recall, so distilled knowledge never guided the agent — a
    // dead loop. Capped to keep the active layer from crowding out hits.
    const profile = await this.read("profile", scope);
    // 🔴 B125（2026-12-06）：头部硬截断 1500 → 按节优先级选取（§3 铁律硬保留）。
    // 原 clampChars 头部 slice 恰好保住 §1§2、丢掉 §3§4 铁律/约定——B113/B118v2
    // 「头部硬截断丢关键段」同族第 3 处。设计＝leafbrain-productization/design/
    // 注入面完善-B125B126-设计-20261206.md（独立评审 0 致命 7 隐患全采纳）。
    const profileText = profile?.content.trim()
      ? formatProfileForInjection(profile.content.trim())
      : "";
    const blocks = [
      profileText ? `User profile:\n${profileText}` : "",
      context?.content.trim()
        ? `Active context:\n${context.content.trim()}`
        : "",
      experience?.content.trim()
        ? `Active experience:\n${experience.content.trim()}`
        : "",
    ].filter(Boolean);
    return blocks.join("\n\n");
  }

  private async infer(input: {
    kind: "context" | "experience";
    system: string;
    prompt: string;
    maxChars: number;
    currentContent?: string;
  }): Promise<MemoryInferencerResult> {
    if (!this.options.inferencer) {
      return { ok: false, error: "No inferencer configured" };
    }
    return await this.options.inferencer({
      kind: input.kind,
      system: input.system,
      prompt: input.prompt,
      maxChars: input.maxChars,
      currentContent: input.currentContent,
    });
  }
}

function buildExperiencePrompt(currentContent: string | undefined, newData: string): string {
  return [
    "## Current experience",
    currentContent?.trim() || "(empty)",
    "",
    "## New data",
    newData.trim(),
  ].join("\n");
}

function clampChars(content: string, maxChars: number): string {
  if (content.length <= maxChars) {
    return content;
  }
  return content.slice(0, maxChars).trimEnd();
}

// ── B125 画像按节注入（2026-12-06）──────────────────────────────────────────
// 范式＝B121v2 结构化限额：整节收放（禁句中截断）/安全类硬保留/跳过非 break/
// 全文指针。外部依据＝Letta memory blocks（每块 limit＋整理非截断）。
// 🔴 B311（2026-12-21 小龙「不能稀里糊涂把章节截断」）：导出供写入侧治理告警
// 对同一预算核（profileGovernanceWarnings injection_budget_exceeded）——
// 写入侧与消费侧共用单一常量，禁两处各写数字（多写入方判据单一真相源）。
export const PROFILE_INJECTION_MAX_CHARS = 3800;
const PROFILE_FULLTEXT_POINTER =
  "（画像节选，全文：memory_recall / leafmem_memory_recall(action=active_get)）";
// 节优先级：§3 铁律(0)＞§1 身份(1)＞§4 约定(2)＞§2 偏好(3)＞§5 环境(4)。
// §6 动态项目不注入（BACKLOG 承载）；未知节保守丢弃＋stderr 告警（防静默吞新节）。
const PROFILE_SECTION_PRIORITY: Record<string, number> = { "3": 0, "1": 1, "4": 2, "2": 3, "5": 4 };

export function formatProfileForInjection(
  content: string,
  cap: number = PROFILE_INJECTION_MAX_CHARS,
): string {
  const text = content.trim();
  if (!text) return "";
  const firstSection = text.search(/^## /m);
  if (firstSection === -1) {
    // 自由格式降级：按行整行收放（禁头部 slice/句中截断），超限附指针。
    return assembleWholeUnits(text.split("\n"), cap, "\n");
  }
  // 剥噪：首个 ## 之前＝标题＋维护纪律（编辑规范，非用户事实）。
  const bodyText = text.slice(firstSection);
  const parts = bodyText.split(/(?=^## )/m).filter((s) => s.trim());
  const sections: Array<{ priority: number; body: string }> = [];
  let excluded = false;
  for (const part of parts) {
    const m = part.match(/^## §(\d+)/);
    const priority = m ? PROFILE_SECTION_PRIORITY[m[1]] : undefined;
    if (priority === undefined) {
      excluded = true;
      if (m) {
        process.stderr.write(`[leafmem] profile §${m[1]} 不在注入优先级表，已丢弃（全文走 active_get）\n`);
      }
      continue;
    }
    sections.push({ priority, body: part.trim() });
  }
  if (sections.length === 0) {
    return assembleWholeUnits(parts.map((p) => p.trim()), cap, "\n\n");
  }
  sections.sort((a, b) => a.priority - b.priority);
  const kept: string[] = [];
  let used = 0;
  let dropped = excluded;
  const hardCap = cap * 2; // §3 绝对硬顶（Taleb：防膨胀 §3 无界全量注入）
  for (const sec of sections) {
    const cost = sec.body.length + 2;
    if (sec.priority === 0) {
      if (used + cost <= hardCap) {
        kept.push(sec.body); used += cost;
      } else {
        // 超硬顶：§3 节内按行收放＋告警（不静默全注）。
        process.stderr.write(`[leafmem] profile §3 超绝对硬顶 ${hardCap}，节内按行收放\n`);
        const lines = sec.body.split("\n");
        const room = Math.max(0, hardCap - used);
        const sub: string[] = [];
        let u = 0;
        for (const line of lines) {
          if (u + line.length + 1 <= room) { sub.push(line); u += line.length + 1; }
          else { dropped = true; }
        }
        kept.push(sub.join("\n")); used += u;
        dropped = true;
      }
      continue;
    }
    if (used + cost <= cap) { kept.push(sec.body); used += cost; }
    else { dropped = true; } // 跳过非 break：后续小节仍可入（B121v2 同构）
  }
  const body = kept.join("\n\n");
  return dropped ? `${body}\n${PROFILE_FULLTEXT_POINTER}` : body;
}

function assembleWholeUnits(units: string[], cap: number, sep: string): string {
  const kept: string[] = [];
  let used = 0;
  let dropped = false;
  for (const unit of units) {
    const cost = unit.length + sep.length;
    if (used + cost <= cap) { kept.push(unit); used += cost; }
    else { dropped = true; }
  }
  const body = kept.join(sep).trim();
  return dropped && body ? `${body}\n${PROFILE_FULLTEXT_POINTER}` : body;
}
