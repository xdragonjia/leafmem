import type { IncomingMessage, ServerResponse } from "node:http";
import type { RequestContext } from "./server.js";
import { bindAuthorizedContext, json, readBody } from "./server.js";
import { memoryContextFromQuery } from "./scope-context.js";

/** 2026-08-11 scope-resolution fix: writes must honour an explicit scope.
 *
 * Bug: POST /v1/memories only read body.context, so a top-level body.scope
 * (or nothing at all) silently fell through to the session-local projectId
 * scope (proj_local_*) — records became invisible to agent-scoped recall and
 * console views. Precedence now: body.scope > body.context.scope > URL ?scope=.
 * If none provided, keep the legacy projectId behavior (console session pool).
 */
function writeContext(
  projectId: string,
  url: URL,
  bodyContext: unknown,
  bodyScope?: unknown,
): Record<string, unknown> {
  const pick = (value: unknown): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim() : undefined;
  const scope =
    pick(bodyScope) ??
    pick((bodyContext as Record<string, unknown> | undefined)?.scope) ??
    pick(url.searchParams.get("scope"));
  if (scope) {
    return memoryContextFromQuery(
      projectId,
      new URL(`http://local/v1/memories?scope=${encodeURIComponent(scope)}`),
    ) as unknown as Record<string, unknown>;
  }
  return bindAuthorizedContext(projectId, bodyContext);
}

/** 🔴 2026-12-13 空内容守卫共用判据（评审🟡-1：String.trim 不去 U+200B 零宽，
 *  注入零宽串可绕过守卫落 project scope）。剥零宽/控制字符后 trim 判空。 */
function isEmptyMemoryText(content: unknown, summary: unknown): boolean {
  const strip = (v: unknown) => String(v ?? "").replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "").trim();
  return !strip(content) && !strip(summary);
}

export async function handleMemoryRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: RequestContext,
  path: string,
  url: URL,
): Promise<void> {
  // POST /v1/memories/batch — create many
  if (path === "/v1/memories/batch" && req.method === "POST") {
    const body = (await readBody(req)) as Record<string, unknown>;
    const memories = Array.isArray(body.memories) ? body.memories : [];
    const records = [];
    let skipped = 0;
    for (const item of memories) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        continue;
      }
      const memory = item as Record<string, unknown>;
      // 🔴 2026-12-13 空内容守卫（批量同构）：逐条拒空跳过不影响合法条；
      // 🟡-3 修：计 skipped，全空批返回 warning 防静默成功语义。
      if (isEmptyMemoryText(memory.content, memory.summary)) {
        skipped++;
        continue;
      }
      const context = writeContext(ctx.projectId, url, memory.context, memory.scope ?? body.scope);
      records.push(await ctx.platform.writeMemory({
        context: context as any,
        kind: (memory.kind as string) ?? "note",
        content: (memory.content as string) ?? "",
        summary: memory.summary as string | undefined,
        confidence: memory.confidence as number | undefined,
        importance: memory.importance as number | undefined,
        source: memory.source as string | undefined,
        tags: memory.tags as string[] | undefined,
        metadata: memory.metadata as Record<string, unknown> | undefined,
        // 2026-10-22：透传 dedupe=false，供分块摄入跳过模糊合并
        dedupe: memory.dedupe === false ? false : undefined,
      }));
    }
    json(res, 201, { memories: records, count: records.length, skipped, ...(skipped > 0 ? { warning: `${skipped} 条空内容（含零宽）被拒收跳过` } : {}) });
    return;
  }

  // DELETE /v1/memories/batch — delete many
  if (path === "/v1/memories/batch" && req.method === "DELETE") {
    const body = (await readBody(req)) as Record<string, unknown>;
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
    // 2026-08-11 fix (same root cause as the single-DELETE 404 incident):
    // batch used a bare projectId context, so recordBelongsToProject never
    // matched agent-scoped records and every batch delete silently returned
    // {deleted: 0}. Mirror the single-DELETE semantics: an explicit scope=
    // selection is required to touch agent-scoped records.
    // 2026-10-22（E1 收尾实测）：scope 只认 query 参数，body 里的 scope 被忽略 ⇒
    // 传 {"ids":[...],"scope":"agent:workbuddy"} 会**静默返回 deleted:0**（我本人踩了一次）。
    // 现在两处都接受；并且当"有 ids 却一条都没删掉"时回一个 warning，不再假装成功。
    const bodyScope = typeof body.scope === "string" ? body.scope.trim() : "";
    const hasExplicitScope = Boolean(url.searchParams.get("scope")?.trim() || bodyScope);
    const context = hasExplicitScope
      ? (bodyScope && !url.searchParams.get("scope")?.trim()
          ? memoryContextFromQuery(
              ctx.projectId,
              new URL(`http://local/?scope=${encodeURIComponent(bodyScope)}`),
            )
          : memoryContextFromQuery(ctx.projectId, url))
      : { projectId: ctx.projectId };
    let deleted = 0;
    for (const id of ids) {
      if (await ctx.platform.deleteMemory({ context, id })) {
        deleted++;
      }
    }
    const payload: Record<string, unknown> = { deleted };
    if (ids.length > 0 && deleted === 0 && !hasExplicitScope) {
      payload.warning =
        "deleted 0 of " + ids.length +
        ": agent-scoped records require an explicit scope, e.g. ?scope=agent:workbuddy (or body.scope)";
    }
    json(res, 200, payload);
    return;
  }

  // GET /v1/memories/export — export JSON
  if (path === "/v1/memories/export" && req.method === "GET") {
    const limit = parseInt(url.searchParams.get("limit") ?? "1000", 10);
    const records = await ctx.platform.listMemories({
      context: memoryContextFromQuery(ctx.projectId, url),
      limit: Math.min(limit, 5000),
    });
    json(res, 200, {
      exportedAt: new Date().toISOString(),
      count: records.length,
      memories: records,
    });
    return;
  }

  // POST /v1/memories — create
  if (path === "/v1/memories" && req.method === "POST") {
    const body = (await readBody(req)) as Record<string, unknown>;
    // 🔴 2026-12-13 空内容守卫（小龙截图抓 a4ce8d1b 空 note 落 project scope）：
    // 空 content 且空 summary 的记录无记忆价值，且无 scope 时 writeContext 默认落
    // project:proj_local_*（违反 agent scope 铁律、agent 召回不可见）。汇聚点拒收，
    // 防任何通道（直接 POST/脚本/测试）再产空记录。正规通道 CLI/hook/MCP 均带内容不受影响。
    if (isEmptyMemoryText(body.content, body.summary)) {
      json(res, 400, { error: "empty_memory_rejected", message: "content 与 summary 均为空（含零宽字符），拒收（空记录无记忆价值；须给内容或摘要）" });
      return;
    }
    const context = writeContext(ctx.projectId, url, body.context, body.scope);
    const record = await ctx.platform.writeMemory({
      context: context as any,
      // 🔴 2026-10-22：此前单条创建**没有透传 dedupe**，导致 dedupe:false 在单条路径被静默忽略
      // （实测：恢复脚本写回一条与既有块同文的记录，被 0.85 合并进原块并返回其 id，
      //  随后按该 id 删除，误删了真实块）。批量路径早已透传，单条漏了。
      dedupe: body.dedupe === false ? false : undefined,
      kind: (body.kind as string) ?? "note",
      content: (body.content as string) ?? "",
      summary: body.summary as string | undefined,
      confidence: body.confidence as number | undefined,
      importance: body.importance as number | undefined,
      source: body.source as string | undefined,
      tags: body.tags as string[] | undefined,
      metadata: body.metadata as Record<string, unknown> | undefined,
    });
    json(res, 201, record);
    return;
  }

  // GET /v1/memories — list
  if (path === "/v1/memories" && req.method === "GET") {
    const limit = parseInt(url.searchParams.get("limit") ?? "50", 10);
    const cursor = url.searchParams.get("cursor") ?? undefined;
    const kinds = url.searchParams.get("kinds")?.split(",").filter(Boolean);
    const tags = url.searchParams.get("tags")?.split(",").filter(Boolean);
    const records = await ctx.platform.listMemories({
      context: memoryContextFromQuery(ctx.projectId, url),
      limit: Math.min(limit, 200),
      cursor,
      kinds,
      tags,
      metadata: parseMetadataFilters(url),
    });
    json(res, 200, { memories: records, count: records.length });
    return;
  }

  // Extract ID for single-resource routes
  const idMatch = path.match(/^\/v1\/memories\/([^/]+)(?:\/history)?$/);
  if (!idMatch) {
    json(res, 404, { error: "Not found" });
    return;
  }
  const id = idMatch[1]!;
  const ref = { context: memoryContextFromQuery(ctx.projectId, url), id };
  const writeRef = { context: { projectId: ctx.projectId }, id };
  // Destructive ops require an explicit scope= selection (2026-08-08):
  // view=shared / no-scope callers must NOT be able to mutate agent-scoped
  // records (project isolation, see console tests). The console sends the
  // currently selected scope on its delete button, so this stays usable.
  const hasExplicitScope = Boolean(url.searchParams.get("scope")?.trim());
  const destructiveRef = hasExplicitScope ? ref : writeRef;

  // GET /v1/memories/:id/history
  if (path.endsWith("/history") && req.method === "GET") {
    const events = ctx.events
      ? ctx.events.recent({ limit: 500 }).events.filter((event) => event.data?.["recordId"] === id)
      : [];
    json(res, 200, { events, count: events.length });
    return;
  }

  // GET /v1/memories/:id
  if (req.method === "GET") {
    const record = await ctx.platform.getMemory(ref);
    if (!record) {
      json(res, 404, { error: "Memory not found" });
      return;
    }
    json(res, 200, record);
    return;
  }

  // PATCH /v1/memories/:id
  if (req.method === "PATCH") {
    const patch = (await readBody(req)) as Record<string, unknown>;
    // 🔴 2026-12-13 🟡-2 修（评审：PATCH 双空→200 清空旁路，守卫只封 POST）：
    // 若 patch 显式传 content/summary，合并原记录后判空→400（防把既有记录清成空）。
    if (patch.content !== undefined || patch.summary !== undefined) {
      const existing = await ctx.platform.getMemory(destructiveRef);
      const mergedContent = patch.content !== undefined ? patch.content : (existing as any)?.content;
      const mergedSummary = patch.summary !== undefined ? patch.summary : (existing as any)?.summary;
      if (isEmptyMemoryText(mergedContent, mergedSummary)) {
        json(res, 400, { error: "empty_memory_rejected", message: "PATCH 后 content 与 summary 均为空（含零宽），拒收（禁把记录清成空）" });
        return;
      }
    }
    const updated = await ctx.platform.updateMemory({
      ref: destructiveRef,
      patch: {
        content: patch.content as string | undefined,
        summary: patch.summary as string | undefined,
        kind: patch.kind as string | undefined,
        confidence: patch.confidence as number | undefined,
        importance: patch.importance as number | undefined,
        source: patch.source as string | undefined,
        tags: patch.tags as string[] | undefined,
        metadata: patch.metadata as Record<string, unknown> | undefined,
        // 2026-11-20：metadata 默认合并；显式整包替换须传 metadataMode:"replace"
        metadataMode: patch.metadataMode === "replace" ? "replace" : undefined,
        // 2026-10-22（B3）：回填/标记类更新传 true，保持 updatedAt 不变
        preserveUpdatedAt: patch.preserveUpdatedAt === true,
      },
    });
    if (!updated) {
      json(res, 404, { error: "Memory not found" });
      return;
    }
    json(res, 200, updated);
    return;
  }

  // DELETE /v1/memories/:id
  // (2026-08-08 fix) use the scope-aware ref: the old writeRef carried only
  // projectId, so recordBelongsToProject could never match agent-scoped
  // records and every delete returned 404.
  if (req.method === "DELETE") {
    const deleted = await ctx.platform.deleteMemory(destructiveRef);
    if (!deleted) {
      json(res, 404, { error: "Memory not found" });
      return;
    }
    json(res, 204, null);
    return;
  }

  json(res, 405, { error: "Method not allowed" });
}

function parseMetadataFilters(url: URL): Record<string, unknown> | undefined {
  const metadata: Record<string, unknown> = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (key.startsWith("metadata.")) {
      metadata[key.slice("metadata.".length)] = value;
    }
  }
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}
