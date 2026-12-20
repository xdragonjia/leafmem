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

// 🔴 2026-12-13 追问 A1/A3 补丁：本地黑名单 helper 已删——判据下沉 core 单一真相源
// （剥 \p{Cf}\p{Cc} 全量＋Hangul filler＋U+2800 特判→白名单可见字符；B75 黑名单
// 二次失败换维度）。core.remember/update 同判据，HTTP/MCP/SDK 全通道一致。
import { isEmptyMemoryText } from "../core/memory.js";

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
    let invalid = 0;
    let failed = 0;
    for (const item of memories) {
      // 🔴 2026-12-13 追问 A2 修：非法元素（null/数字/字符串/数组）不再静默丢弃——
      // 计 invalid 并入 warning，调用方可对账全部提交项（count+skipped+invalid+failed=提交数）。
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        invalid++;
        continue;
      }
      const memory = item as Record<string, unknown>;
      // 🔴 2026-12-13 空内容守卫（批量同构，core 单一真相源判据）：逐条拒空跳过不影响合法条；
      // 🟡-3 修：计 skipped，全空批返回 warning 防静默成功语义。
      if (isEmptyMemoryText(memory.content, memory.summary)) {
        skipped++;
        continue;
      }
      const context = writeContext(ctx.projectId, url, memory.context, memory.scope ?? body.scope);
      // 🔴 2026-12-13 追问 P2 🟡-2 修：逐条兜底 core throw（长度闸/未来闸）——
      // 原一条 throw 即全批 500 中断丢合法条，与「逐条不中断」语义矛盾。
      // failed 独立计数并入 warning，保 A2 对账语义。
      try {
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
      } catch {
        failed++;
      }
    }
    const rejected = skipped + invalid + failed;
    const warnParts = [
      skipped > 0 ? `${skipped} 条空内容（含不可见字符）被拒收跳过` : "",
      invalid > 0 ? `${invalid} 条非法元素（非对象）被丢弃` : "",
      failed > 0 ? `${failed} 条写入失败（core 闸拒收）` : "",
    ].filter(Boolean);
    json(res, 201, { memories: records, count: records.length, skipped, invalid, failed, ...(rejected > 0 ? { warning: warnParts.join("；") } : {}) });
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
    // 🔴 2026-12-14 硬上限截断根治：原默认 1000＋Math.min(limit,5000) 使浏览页/
    // 导出只见最近 5000 条（库 10981 时钉死 5000，最旧约 6000 条不可见不可搜）。
    // 缺省＝全量（console 浏览/导出须见全库）；显式 limit 仍 cap 5000 护小页调用方。
    const rawLimit = parseInt(url.searchParams.get("limit") ?? "0", 10);
    const limit = rawLimit > 0 ? Math.min(rawLimit, 5000) : 0;
    const context = memoryContextFromQuery(ctx.projectId, url);
    const records = await ctx.platform.listMemories({ context, limit });
    // 🔴 2026-12-14 截断可观测性（内阁 H1＋直答同点）：显式 limit 命中 cap 时
    // 如实下发 truncated＋totalCount，禁让调用方猜是否被截断。
    const totalCount = await ctx.platform.countMemories({ context });
    json(res, 200, {
      exportedAt: new Date().toISOString(),
      count: records.length,
      totalCount,
      truncated: records.length < totalCount,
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
      json(res, 400, { error: "empty_memory_rejected", message: "content 与 summary 均为空（含不可见字符），拒收（空记录无记忆价值；须给内容或摘要）" });
      return;
    }
    const context = writeContext(ctx.projectId, url, body.context, body.scope);
    let record;
    try {
      record = await ctx.platform.writeMemory({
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
    } catch (e) {
      // 🔴 2026-12-13 追问 A1/A3：core 汇聚点 throw 兜底转 400（防 server 500 误导排障）。
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("empty_memory_rejected")) {
        json(res, 400, { error: "empty_memory_rejected", message: msg });
        return;
      }
      throw e;
    }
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
    // 🔴 追问 G1 修：existing=null 先走 404（原合并判空把「scope 不匹配找不到记录」
    // 误报 400 内容问题，误导排障；fail-safe 不变，记录未被触碰）。
    // 🔴 追问 A3 修：本层判的是更新前合并态——core.update 已下沉 effective 态判空
    // （contentChanged 时 summary 重派生后双空 throw），本层保留作快速 400 出口，
    // core 兜底封死 content-only 空串形态（旧 summary 非空放行→重派生双空）。
    if (patch.content !== undefined || patch.summary !== undefined) {
      const existing = await ctx.platform.getMemory(destructiveRef);
      if (!existing) {
        json(res, 404, { error: "Memory not found" });
        return;
      }
      const mergedContent = patch.content !== undefined ? patch.content : (existing as any)?.content;
      const mergedSummary = patch.summary !== undefined ? patch.summary : (existing as any)?.summary;
      if (isEmptyMemoryText(mergedContent, mergedSummary)) {
        json(res, 400, { error: "empty_memory_rejected", message: "PATCH 后 content 与 summary 均为空（含不可见字符），拒收（禁把记录清成空）" });
        return;
      }
    }
    let updated;
    try {
      updated = await ctx.platform.updateMemory({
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
          // B300-L2：受保护台账键删除/replace 丢弃须显式 forceProtected
          forceProtected: patch.forceProtected === true,
        },
      });
    } catch (e) {
      // 🔴 追问 A3：core effective 态判空 throw 兜底转 400（content-only 空串/零宽
      // 过本层合并判空后，core 重派生 summary 判双空拒收——真汇聚点封死）。
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("empty_memory_rejected")) {
        json(res, 400, { error: "empty_memory_rejected", message: msg });
        return;
      }
      throw e;
    }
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
