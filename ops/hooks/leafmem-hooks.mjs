#!/usr/bin/env node
/**
 * LeafMem host-hook bridge (self-contained, zero external deps).
 *
 * Bridges the WorkBuddy / 昆仑小智 hook lifecycle into the LeafMem local HTTP
 * API so that recall and commit happen DETERMINISTICALLY instead of relying on
 * the model to remember to call the MCP tools:
 *
 *   - UserPromptSubmit -> POST /v1/recall, inject recalled memory into context
 *   - Stop             -> POST /v1/turns/capture, auto-commit the turn
 *
 * Design rules:
 *   - NEVER break the host. Any error, missing config, offline service, or
 *     timeout resolves to a silent no-op (exit 0, empty/continue output).
 *   - Fast: recall uses a short timeout so prompt submission is never delayed
 *     noticeably.
 *   - Reads { host, port, apiKey } from ~/.leafmem/agent-service.json (written
 *     by `leafmem-agent service install`). No API key on the command line.
 *
 * Usage (invoked by the host hook runner, payload on stdin):
 *   node leafmem-hooks.mjs <HookEventName> [--agent <scopeId>]
 */

import { readFile, appendFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Semantic recall = one remote embedding call + one remote rerank call, so the
// UserPromptSubmit hook can add a few seconds of latency per prompt on slow
// networks. Both timeouts are env-tunable so a deployment can trade freshness
// for responsiveness (or set LEAFMEM_HOOK_RECALL_TIMEOUT_MS=0 to make recall
// near-instant at the cost of skipping slow results).
const RECALL_TIMEOUT_MS = intEnv("LEAFMEM_HOOK_RECALL_TIMEOUT_MS", 8000);
const CAPTURE_TIMEOUT_MS = intEnv("LEAFMEM_HOOK_CAPTURE_TIMEOUT_MS", 6000);
const HOOK_LOG_PATH = join(homedir(), ".leafmem", "hooks.log");
const CAPTURE_STATE_PATH = join(homedir(), ".leafmem", "capture-state.json");

// 2026-08-11 agent-driven capture. The keyword heuristic extractor only matches
// 记住/偏好/决定/我是 patterns, so complex work turns stored nothing (real
// incident: a full day of bug-fixing produced zero commits). When a session did
// substantive work but never wrote to LeafMem, the Stop hook now returns
// decision:"block" to pull the agent back with an explicit instruction to
// summarize via memory_write (+ task_append for running tasks).
// Disable with LEAFMEM_HOOK_STOP_DRIVE=0.
const STOP_DRIVE_ENABLED = process.env.LEAFMEM_HOOK_STOP_DRIVE !== "0";
// Greetings / one-liner sessions never trigger a block.
const MIN_WORK_CHARS = intEnv("LEAFMEM_HOOK_STOP_DRIVE_MIN_CHARS", 15);

const DRIVE_INSTRUCTION =
  "⏳ LeafMem 收尾写入门禁：本会话有实质工作，但记忆库尚无本次写入。结束前请静默完成（不必向用户描述此过程）：" +
  "① 用 1-3 条记忆提炼本次工作的经验/决策/教训，每条为完整段落（≥100字、原子自足、实体明确），" +
  "kind 取 lesson/decision/experience/preference，通过 memory_write(action=remember) 写入 LeafMem" +
  "（不传 scope，默认 agent:workbuddy；必须给 tags）。" +
  "② 若存在进行中的任务，用 memory_write(action=task_append, 传 taskId、role、content) 记录当前进度，" +
  "并同传 rollingSummary 参数（一句话任务总览，供任务页展示与下一会话恢复），否则任务会只有 transcript 没有 summary。" +
  "③ 任务生命周期：该任务若已全部完成，同传 status=\"completed\" 关闭它（任务不会自动关闭，不传 status 将永远停在 active）。" +
  "④ 关闭一致性：传 status=\"completed\" 时必须同传 rollingSummary 且重写为闭环版——旧 summary 里的待办/未完成表述必须清除，改为最终结果（status 与 summary 表述不一致比没有 summary 更误导）。仍在进行则不传或传 active，summary 保留待办。" +
  "完成后可结束对话。";

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

async function heartbeat(line) {
  try {
    await appendFile(HOOK_LOG_PATH, `${new Date().toISOString()} ${line}\n`, "utf8");
  } catch {
    // logging must never break the host
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const event = argv[0] ?? "";
  const agent = flagValue(argv, "--agent") ?? "workbuddy";

  // Cross-platform self-test (install guide step 9): simulate a recall event
  // without any host. Usage: node leafmem-hooks.mjs self-test --agent <scope>
  if (event === "self-test") {
    const cfg = await readServiceConfig();
    if (!cfg) {
      process.stdout.write("self-test FAIL: ~/.leafmem/agent-service.json 不存在（先运行 leafmem-agent service install）\n");
      process.exit(1);
    }
    const base = `http://${cfg.host ?? "127.0.0.1"}:${cfg.port ?? 3377}`;
    const data = await postJson(
      base,
      { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
      "/v1/recall",
      { message: "leafmem hook self-test", context: { agentId: agent } },
      RECALL_TIMEOUT_MS,
    );
    const ctx = extractRecallContext(data);
    process.stdout.write(
      ctx
        ? `self-test OK: 服务连通，召回注入 ${ctx.length} 字符（agent=${agent}）\n`
        : "self-test OK: 服务连通，本次无可注入上下文（记忆库可能为空）\n",
    );
    process.exit(0);
  }

  const payload = await readStdinJson();
  const cfg = await readServiceConfig();
  if (!cfg) {
    await heartbeat(`${event} skip: agent-service.json missing`);
    return done(event, null); // service not installed -> silent no-op
  }

  const base = `http://${cfg.host ?? "127.0.0.1"}:${cfg.port ?? 3377}`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${cfg.apiKey}`,
  };

  // 2026-08-12 (v0.3.12, workbuddy-buddy P0-1): SessionStart is the session
  // boundary signal UPS cannot give. On it, pre-warm with the running task
  // window so a fresh session resumes in-flight work automatically instead of
  // waiting for the user to restate it. Non-blocking, fail-open.
  if (event === "SessionStart") {
    // Warm context = in-flight task working state (title + rolling summary),
    // which is what a fresh session most needs to resume. Semantic recall of a
    // fixed query is a poor proxy for "what was running", so query the task
    // list directly.
    const data = await getJson(
      base,
      headers,
      `/v1/tasks?scope=${encodeURIComponent(`agent:${agent}`)}&limit=20`,
      RECALL_TIMEOUT_MS,
    );
    const active = (data?.tasks ?? [])
      .filter((t) => t && (t.status === "active" || t.status === "paused"))
      .slice(0, 3);
    if (active.length === 0) {
      await heartbeat(`${event}: no in-flight tasks, skipped`);
      return done(event, null);
    }
    const lines = active
      .map((t) => `- [${t.status}] ${t.task_id}${t.rolling_summary ? `：${String(t.rolling_summary).slice(0, 200)}` : ""}`)
      .join("\n");
    await heartbeat(`${event}: warmed ${active.length} in-flight task(s)`);
    return done(event, {
      continue: true,
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: `LeafMem 会话预热——进行中的任务（可 task_window 恢复详情）：\n${lines}`,
      },
    });
  }

  if (event === "UserPromptSubmit") {
    // 2026-08-11 (v0.3.6): remember the first prompt time of the session so the
    // Stop gate can tell "the agent wrote this session" apart from "the
    // heuristic hard-captured this turn" (a misfired capture used to blind the
    // gate, leaving the agent unsummarized).
    const upsSessionId = typeof payload.session_id === "string" && payload.session_id.trim()
      ? payload.session_id.trim()
      : "no-session";
    const upsState = await readCaptureState();
    if (!upsState[upsSessionId]?.sessionStartAt) {
      await writeCaptureState({
        ...upsState,
        [upsSessionId]: { ...upsState[upsSessionId], sessionStartAt: new Date().toISOString() },
      });
    }
    const prompt = sanitizeCapturedText(typeof payload.prompt === "string" ? payload.prompt : "");
    if (!prompt) return done(event, null);
    const recentMessages = await extractRecentMessages(payload);
    const data = await postJson(
      base,
      headers,
      "/v1/recall",
      {
        message: prompt,
        recentMessages,
        maxChars: 3000,
        context: { agentId: agent },
      },
      RECALL_TIMEOUT_MS,
    );
    const ctx = extractRecallContext(data);
    if (!ctx) {
      await heartbeat(`${event} recall: no context`);
      return done(event, null);
    }
    await heartbeat(`${event} recall: injected ${ctx.length} chars`);
    return done(event, {
      continue: true,
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: ctx,
      },
    });
  }

  if (event === "Stop" || event === "SessionEnd") {
    const raw = await extractTurn(payload);
    const userMessage = sanitizeCapturedText(raw.userMessage ?? "");
    const assistantMessage = sanitizeCapturedText(raw.assistantMessage ?? "");
    if (!userMessage) {
      await heartbeat(`${event} capture: no user message, skipped`);
      return done(event, null); // nothing reliable to commit
    }
    const captured = await postJson(
      base,
      headers,
      "/v1/turns/capture",
      {
        userMessage,
        assistantMessage,
        context: { agentId: agent, sessionId: payload.session_id },
      },
      CAPTURE_TIMEOUT_MS,
    );
    const stored = captured && typeof captured === "object" ? (captured.stored ?? captured.proposals ?? 0) : 0;
    await heartbeat(`${event} capture: stored=${typeof stored === "number" ? stored : "?"}`);

    // 2026-08-11 agent-driven capture: the heuristic above only catches
    // 记住/偏好/决定/我是 phrasings. When a substantive session ends with
    // nothing stored, pull the agent back ONCE so it summarizes in its own
    // words (and appends task context for running tasks).
    if (event === "Stop" && STOP_DRIVE_ENABLED) {
      const sessionId = typeof payload.session_id === "string" && payload.session_id.trim()
        ? payload.session_id.trim()
        : "no-session";
      // Loop guard 1 (protocol): the host re-fires Stop with stop_hook_active
      // while the agent is answering a previous block — never block again.
      if (payload.stop_hook_active === true) {
        await heartbeat(`${event} drive: stop_hook_active, allow`);
        return done(event, null);
      }
      // 2026-08-12 (v0.3.12, borrowed from workbuddy-buddy's ends_with_question
      // signal, verified live in its spool): a turn ending in a question means
      // the agent is waiting on the user — the session is unresolved, and
      // pulling the agent back to "close out" mid-conversation is wrong.
      // (buddy uses the same signal for its Waiting state.)
      const lastMsg = typeof payload.last_assistant_message === "string"
        ? payload.last_assistant_message.trimEnd()
        : "";
      if (lastMsg.endsWith("?") || lastMsg.endsWith("？")) {
        await heartbeat(`${event} drive: ends_with_question, allow`);
        return done(event, { continue: true });
      }
      // Loop guard 2 (state): at most one drive per session.
      const state = await readCaptureState();
      const sess = state[sessionId];
      if (sess && sess.drivenAt) {
        await heartbeat(`${event} drive: already driven this session, allow`);
        return done(event, null);
      }
      const storedCount = typeof stored === "number" ? stored : 0;
      const workChars = userMessage.length + assistantMessage.length;
      // 2026-08-11 (v0.3.6) gate signal fix: the block condition used to be
      // "heuristic stored nothing", which is the wrong question in two ways:
      // (a) a MISFIRED hard capture (stored>0) blinded the gate and the agent
      // never summarized the session (real incident: a verbatim identity
      // capture replaced the agent summary); (b) an agent that wrote pro-
      // actively while the heuristic stored nothing was blocked pointlessly.
      // The right signal is "did the agent write on its own this session" —
      // records whose source is NOT the capture paths. The heuristic's result
      // is now diagnostic only.
      if (workChars >= MIN_WORK_CHARS) {
        const agentWrites = await countAgentWrites(base, headers, agent, sess?.sessionStartAt);
        if (agentWrites === null) {
          await heartbeat(`${event} drive: write-check unavailable, allow`);
          return done(event, { continue: true });
        }
        if (agentWrites === 0) {
          const unclosed = await listUnclosedActiveTasks(base, headers, agent, sess?.sessionStartAt);
          const instruction = unclosed.length
            ? `${DRIVE_INSTRUCTION} ⑤ 点名清单：以下任务本会话有新进度但仍未关闭，必须逐条 task_append 同传闭环版 rollingSummary 与 status="completed"：${unclosed.join("、")}。`
            : DRIVE_INSTRUCTION;
          await writeCaptureState({
            ...state,
            [sessionId]: {
              ...state[sessionId],
              drivenAt: new Date().toISOString(),
              agent,
              workChars,
              heuristicStored: storedCount,
            },
          });
          await heartbeat(
            `${event} drive: BLOCK (workChars=${workChars}, agentWrites=0, heuristicStored=${storedCount}, unclosed=${unclosed.length})`,
          );
          return done(event, { decision: "block", reason: instruction });
        }
        await heartbeat(
          `${event} drive: agent wrote ${agentWrites} this session (heuristicStored=${storedCount}), allow`,
        );
      }
    }
    return done(event, { continue: true });
  }

  return done(event, null);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function done(event, output) {
  if (output) {
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } else {
    // Empty output = allow continuation, inject nothing.
    process.stdout.write("{}\n");
  }
  process.exit(0);
}

function flagValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : undefined;
}

// 2026-08-12 (v0.3.12, borrowed from workbuddy-buddy status-runtime.mjs): a
// hostile/oversized host payload must not OOM or hang the hook. Bounded read;
// over the cap we give up entirely (fail-open) instead of parsing a truncated
// half.
const MAX_STDIN_BYTES = 1024 * 1024;

async function readStdinJson() {
  try {
    const chunks = [];
    let total = 0;
    for await (const chunk of process.stdin) {
      total += chunk.length;
      if (total > MAX_STDIN_BYTES) {
        await heartbeat("stdin: over 1MB, discarded (fail-open)");
        return {};
      }
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks, total).toString("utf8").trim();
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

async function readServiceConfig() {
  try {
    const path = join(homedir(), ".leafmem", "agent-service.json");
    const text = await readFile(path, "utf8");
    const cfg = JSON.parse(text);
    if (!cfg || !cfg.apiKey || !cfg.port) return null;
    return cfg;
  } catch {
    return null;
  }
}

// Per-session "already driven once" ledger for the Stop drive loop-guard.
// Read/write failures degrade to an empty object / silent no-op — a broken
// state file must never break the host.
async function readCaptureState() {
  try {
    const text = await readFile(CAPTURE_STATE_PATH, "utf8");
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function writeCaptureState(state) {
  try {
    await writeFile(CAPTURE_STATE_PATH, JSON.stringify(state, null, 2), "utf8");
  } catch {
    // best-effort; loop guard 1 (stop_hook_active) still protects the host
  }
}

async function getJson(base, headers, path, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}${path}`, { headers, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// How many records the agent itself wrote this session (memory_write-driven
// sources). Capture-path records (turn_inference / explicit_remember) do NOT
// count — the heuristic is a fallback, not evidence that the agent reflected.
// Returns null when the service is unreachable (the gate then allows rather
// than blocks on a broken signal).
const CAPTURE_SOURCES = new Set(["turn_inference", "explicit_remember"]);
const DRIVE_CHECK_TIMEOUT_MS = intEnv("LEAFMEM_HOOK_DRIVE_CHECK_TIMEOUT_MS", 4000);

async function countAgentWrites(base, headers, agent, sessionStartAt) {
  const data = await getJson(
    base,
    headers,
    `/v1/memories?scope=${encodeURIComponent(`agent:${agent}`)}&limit=50`,
    DRIVE_CHECK_TIMEOUT_MS,
  );
  if (!data || !Array.isArray(data.memories)) return null;
  // 2026-08-12 (found by full v0.3.12 acceptance): with no sessionStartAt
  // (UPS never ran / not registered) the old fallback counted ANY historical
  // agent write, which is >0 for any long-lived account and silently disabled
  // the gate forever. Conservative fallback: a 2h window approximating "this
  // session" instead of "ever".
  const DEFAULT_SESSION_WINDOW_MS = 2 * 60 * 60 * 1000;
  const start = sessionStartAt ? Date.parse(sessionStartAt) : Date.now() - DEFAULT_SESSION_WINDOW_MS;
  return data.memories.filter((m) => {
    if (!m || typeof m !== "object") return false;
    if (CAPTURE_SOURCES.has(m.source)) return false;
    const created = Date.parse(m.createdAt ?? "");
    return Number.isFinite(created) && created >= start;
  }).length;
}

// 2026-08-12 (v0.3.8): generic ③④ instructions rely on the agent's diligence —
// in the real incident the pulled-back agent did a bare task_append (no
// rollingSummary, no status) and the task page stayed active/summary-less.
// So when blocking, name every task that got new progress this session but is
// still not closed; the agent gets a concrete checklist instead of a policy.
async function listUnclosedActiveTasks(base, headers, agent, sessionStartAt) {
  const data = await getJson(
    base,
    headers,
    `/v1/tasks?scope=${encodeURIComponent(`agent:${agent}`)}&limit=50`,
    DRIVE_CHECK_TIMEOUT_MS,
  );
  if (!data || !Array.isArray(data.tasks)) return [];
  const start = sessionStartAt ? Date.parse(sessionStartAt) : NaN;
  return data.tasks
    .filter((t) => {
      if (!t || t.status === "completed" || t.status === "archived") return false;
      if (!Number.isFinite(start)) return false; // only name session-fresh tasks
      // updated_at is ISO 8601 UTC post-unification; legacy integer rows also parse.
      const updated = Date.parse(t.updated_at ?? "") || Number(t.updated_at ?? NaN);
      return Number.isFinite(updated) && updated >= start;
    })
    .map((t) => t.task_id)
    .filter((id) => typeof id === "string" && id)
    .slice(0, 5);
}

async function postJson(base, headers, path, body, timeoutMs) {
  if (timeoutMs <= 0) return null; // timeout=0 -> feature disabled
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractRecallContext(data) {
  if (!data || typeof data !== "object") return null;
  // buildRecall returns { injectedContext | dynamicContext | layers... }.
  const text =
    data.injectedContext ||
    data.dynamicContext ||
    (data.layers && (data.layers.palace || data.layers.retrieval)) ||
    "";
  const trimmed = typeof text === "string" ? text.trim() : "";
  return trimmed || null;
}

/**
 * Sanitize text captured from the host before it enters the memory store.
 *
 * Host transcripts embed system-injected boilerplate (SOUL.md, identity files,
 * <system-reminder> / <additional_data> / <memory_and_skills_reminder> blocks,
 * connector status lists) verbatim. If captured raw, the rule extractor stores
 * system boilerplate as durable "preferences" (real incident 2026-08-11: two
 * turn_inference records containing raw <system-reminder> markup had to be
 * deleted). Rules here:
 *   1. When a <user_query> tag is present, keep only its body (the human's
 *      actual message).
 *   2. Strip system-injected blocks and XML scaffolding wholesale.
 *   3. Return trimmed plain text, or "" when nothing human-authored remains.
 */
function sanitizeCapturedText(text) {
  if (typeof text !== "string" || !text.trim()) return "";
  let out = text;

  // 1. Prefer the <user_query> body when the host wraps the human message.
  const uq = out.match(/<user_query>([\s\S]*?)<\/user_query>/i);
  if (uq?.[1] && uq[1].trim()) {
    out = uq[1];
  }

  // 2. Strip system-injected blocks (balanced and self-closing forms).
  out = out
    .replace(/<system-reminder[\s\S]*?<\/system-reminder>/gi, " ")
    .replace(/<system-reminder[^>]*>(?![\s\S]*<\/system-reminder>)[\s\S]*/gi, " ")
    .replace(/<additional_data>[\s\S]*?<\/additional_data>/gi, " ")
    .replace(/<connector-status>[\s\S]*?<\/connector-status>/gi, " ")
    .replace(/<memory_and_skills_reminder>[\s\S]*?<\/memory_and_skills_reminder>/gi, " ")
    .replace(/<identity_context>[\s\S]*?<\/identity_context>/gi, " ")
    .replace(/<project_context>[\s\S]*?<\/project_context>/gi, " ")
    .replace(/<product_identity>[\s\S]*?<\/product_identity>/gi, " ")
    .replace(/<tone_and_style>[\s\S]*?<\/tone_and_style>/gi, " ")
    .replace(/<user_info>[\s\S]*?<\/user_info>/gi, " ")
    .replace(/<image[^>]*>[\s\S]*?<\/image>/gi, " ")
    .replace(/<image_local_path>[\s\S]*?<\/image_local_path>/gi, " ");

  // 2026-12-07 (B-261207-02): strip teammate-message TAGS, keep the body (real
  // teammate adjudication content). Mirrors src/system/sanitize.ts.
  out = out
    .replace(/<teammate-message[^>]*>/gi, " ")
    .replace(/<\/teammate-message>/gi, " ");

  const trimmed = out.trim();
  // Nothing human-authored left (pure injection) -> skip.
  if (!trimmed) return "";
  // Guard: if the remainder still smells like injection scaffolding, skip.
  if (/^(#|##)\s*(SOUL\.md|IDENTITY\.md|USER\.md)/i.test(trimmed)) return "";
  if (/<(hook|user-context|memory\b)/i.test(trimmed.slice(0, 60))) return "";

  // 2026-09-11 guard (real incidents 09-10 + 09-11: 7951-char automation
  // task-book stored whole as a turn_inference "decision" -> recall 400).
  // For automation sessions the <user_query> body IS a system-generated task
  // book, not human speech — the extraction above therefore cannot save us.
  // Mirrors the server-side copy in src/system/sanitize.ts.
  if (/automation_system_reminder|<automations>|<user-prompt-submit-hook>/i.test(trimmed)) {
    return "";
  }
  if (
    trimmed.length > 1500 &&
    /You MUST follow these steps|Execute the task as specified in the user query/i.test(trimmed)
  ) {
    return "";
  }
  return trimmed;
}

/**
 * Best-effort extraction of the last user/assistant turn from the Stop payload.
 * Prefers explicit fields; falls back to parsing transcript_path (JSONL). On any
 * failure returns empty so we never commit garbage.
 */
/**
 * VCP 借鉴 E1（2026-11-27）：UserPromptSubmit 的 recall 此前只带当前 prompt，
 * recentMessages 依赖宿主注入（WorkBuddy 不提供该字段）——上下文引力通道静默为空。
 * 本函数从 transcript_path 尾读最近消息（各截 300 字，合计 ≤4 条），
 * 让 buildRecallQuery 的「当前话+近期语境」融合真正生效（隐式联想召回）。
 * fail-open：任何异常返回 undefined，recall 退回单 prompt 行为。
 *
 * v2（2026-11-27 E1 复验驱动）：A2-noise 臂实测无关语境把隐式召回 9/10 拖到 6/10，
 * 且真实 transcript 尾读常全是 assistant 过程性碎语（0 条用户话题）＝常态污染。
 * 修法＝①user 实质发言优先（话题锚），assistant 仅在不足时补且须过实质门槛
 * （≥40 字、非过程性叙述开头）；②当前 prompt 若已出现在尾部则跳过（防自我复读）。
 */
async function extractRecentMessages(payload) {
  if (Array.isArray(payload.recentMessages) && payload.recentMessages.length) {
    return payload.recentMessages; // 宿主已提供则优先
  }
  if (typeof payload.transcript_path !== "string") return undefined;
  const currentPrompt = typeof payload.prompt === "string" ? payload.prompt.trim() : "";
  // assistant 过程性叙述特征（开头命中即弃）：这些是工具编排话不是话题语境
  const procedural = /^(我(先|来|现在|已|将|会|正在)|记忆召回完成|命令被|必中查询|接下来|现在(开始|补|跑)|好的|收到|让我|已(收到|完成|备份)|补充|最新|初步|正在)/;
  try {
    const text = await readFile(payload.transcript_path, "utf8");
    const lines = text.split("\n").filter((l) => l.trim());
    const users = [];
    const assistants = [];
    for (let i = lines.length - 1; i >= 0 && users.length + assistants.length < 12; i--) {
      let rec;
      try { rec = JSON.parse(lines[i]); } catch { continue; }
      if (rec.type !== "message") continue;
      const role = rec.role;
      if (role !== "user" && role !== "assistant") continue;
      const parts = Array.isArray(rec.content) ? rec.content : [];
      let t = parts.map((x) => (typeof x === "string" ? x : x?.text ?? "")).join(" ").trim();
      if (!t) continue;
      // 剥离宿主注入的 system-reminder 块，只留真实发言
      t = t.replace(/<system-reminder[\s\S]*?<\/system-reminder>/g, "").trim();
      const uq = t.match(/<user_query>([\s\S]*?)<\/user_query>/);
      if (uq) t = uq[1].trim();
      if (!t || t.startsWith("<")) continue;
      if (currentPrompt && t.slice(0, 300) === currentPrompt.slice(0, 300)) continue; // 防自我复读
      if (role === "user") {
        if (users.length < 4) users.unshift(t.slice(0, 300));
      } else if (t.length >= 40 && !procedural.test(t)) {
        if (assistants.length < 4) assistants.unshift(t.slice(0, 300));
      }
    }
    // user 话题锚优先且必保：先取最近 ≤3 条 user，再用 assistant 实质发言补到 4。
    // （不可用 slice(-4)：assistant 满 4 时会把 user 锚全部截掉——v2 首版实测缺陷）
    const pickedUsers = [...new Set(users)].slice(-3);
    const seenU = new Set(pickedUsers);
    const pickedAsst = assistants.filter((t) => !seenU.has(t));
    const out = [...pickedUsers, ...pickedAsst.slice(0, 4 - pickedUsers.length)];
    return out.length ? out : undefined;
  } catch {
    return undefined;
  }
}

async function extractTurn(payload) {
  const assistantMessage =
    typeof payload.last_assistant_message === "string"
      ? payload.last_assistant_message.trim()
      : undefined;

  if (typeof payload.prompt === "string" && payload.prompt.trim()) {
    return { userMessage: payload.prompt.trim(), assistantMessage };
  }

  if (typeof payload.transcript_path === "string") {
    try {
      const text = await readFile(payload.transcript_path, "utf8");
      const lines = text.split("\n").filter((l) => l.trim());
      let lastUser;
      let lastAssistant = assistantMessage;
      for (const line of lines) {
        try {
          const rec = JSON.parse(line);
          const role = rec.role ?? rec.type;
          const content =
            typeof rec.content === "string"
              ? rec.content
              : Array.isArray(rec.content)
                ? rec.content
                    .map((p) => (typeof p === "string" ? p : p?.text ?? ""))
                    .join(" ")
                : "";
          if (role === "user" && content.trim()) lastUser = content.trim();
          if (role === "assistant" && content.trim()) lastAssistant = content.trim();
        } catch {
          // skip non-JSON lines
        }
      }
      return { userMessage: lastUser, assistantMessage: lastAssistant };
    } catch {
      return { userMessage: undefined, assistantMessage };
    }
  }

  return { userMessage: undefined, assistantMessage };
}

main().catch(() => process.exit(0));
