/**
 * Sanitize host-captured turn text before it enters the memory store.
 *
 * Host transcripts embed system-injected boilerplate (SOUL.md, identity files,
 * `<system-reminder>` / `<additional_data>` / `<memory_and_skills_reminder>`
 * blocks, connector status lists) verbatim. If captured raw, the rule extractor
 * stores system boilerplate as durable "preferences" — real incident
 * 2026-08-11: two `turn_inference` records containing raw `<system-reminder>`
 * markup had to be deleted. This module is the server-side root-cause defense;
 * the hook bridge (ops/hooks/leafmem-hooks.mjs) carries an equivalent client-side
 * copy so garbage never even reaches the API.
 */

/**
 * Return the human-authored plain text of a captured message, or "" when
 * nothing human-authored remains.
 */
export function sanitizeCapturedText(text: string | undefined | null): string {
  if (typeof text !== "string" || !text.trim()) return "";
  let out = text;

  // 1. Prefer the <user_query> body when the host wraps the human message.
  const uq = out.match(/<user_query>([\s\S]*?)<\/user_query>/i);
  if (uq?.[1] && uq[1].trim()) {
    out = uq[1];
  }

  // 2. Strip system-injected blocks.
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

  // 2026-12-07 (B-261207-02): teammate-message scaffolding leaked into stored
  // decisions/preferences (10 turn_inference records started with the raw tag;
  // one preference was a pure empty shell). Strip the TAGS but KEEP the body —
  // the inner text is real teammate adjudication content (79-397 chars in the
  // live corpus), discarding it wholesale would lose genuine decision history.
  out = out
    .replace(/<teammate-message[^>]*>/gi, " ")
    .replace(/<\/teammate-message>/gi, " ");

  const trimmed = out.trim();
  if (!trimmed) return "";
  // Guard: if the remainder still smells like injection scaffolding, skip.
  if (/^(#|##)\s*(SOUL\.md|IDENTITY\.md|USER\.md)/i.test(trimmed)) return "";
  if (/<(hook|user-context|memory\b)/i.test(trimmed.slice(0, 60))) return "";

  // 2026-09-11 guard (real incidents 09-10 + 09-11: 7951-char automation
  // task-book stored whole as a turn_inference "decision" -> recall 400).
  // For automation sessions the <user_query> body IS a system-generated task
  // book, not human speech — the extraction above therefore cannot save us.
  // Strong markers (XML scaffolding / host automation phrases) never appear in
  // normal human messages; weaker phrasing markers only reject when the text is
  // also long, so a short human quote mentioning them is not affected.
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
 * 2026-12-07 (B-261207-02, second recurrence of the 11-30 incident family):
 * deterministic write-side guard against ONE-OFF OPERATIONAL / TEST
 * INSTRUCTIONS being inferred as durable preferences/decisions.
 *
 * Root cause: the preference cue regex contains the bare word 请用, so any
 * imperative like "请用 tools.schedule_create 建一次性定时任务…" matched and was
 * stored as kind=preference (7 purged 12-07 04:09, an 8th arrived 09:00 the
 * same day — live defect, not residue). sanitize cannot catch these: they are
 * short, human-authored, and carry no XML scaffolding.
 *
 * Design v8 (independent review R1/Y1/Y4 incorporated; see leafmem-productization
 * design/指令型偏好污染-写入端守卫设计-20261207.md):
 * - STRONG signals (API-call shape / test scaffolding / task params) reject at
 *   any length — the 243/471-char schedule instructions are real pollution.
 * - WEAK signals (tool-name mention / imperative call / one-off context) only
 *   apply to short single-turn utterances (<=200 chars) WITHOUT durable-preference
 *   context (以后/每次/默认…). Structured long-form memories and "以后用 X 工具"
 *   genuine preferences pass.
 * - Scope at the call site: source=turn_inference ONLY (host rule inference).
 *   explicit_remember / manual / user-feedback / automation / session_commit are
 *   the agent's deliberate distillation channel and are NOT guarded here; the
 *   weekly_scan 1d sentinel lists ALL turn_inference preference/decision rows
 *   for human review (independent wider criterion, not this same regex).
 *
 * Verified 2026-12-07 (v8): 10/10 instruction samples rejected (incl. 4 decision
 * one-off forms and Chinese tool names), 12/12 genuine preference phrasings
 * passed, 7/7 archived pollution fixtures rejected, 5/5 kept preferences passed,
 * 0 false positives within the guarded source scope across the live corpus.
 */
const OP_DURABLE_CONTEXT = /以后|每次|默认|通常|一直|都[用按]|别手动|不要再|永远/u;
const OP_CALL_SHAPE = /tools\.\w+|mcp__|\brun_code\s*\(/iu;
const OP_TOOL_MENTION =
  /leafbrain_\w+|\brun_code\b|\b[a-z][a-z0-9]*_[a-z][a-z0-9_]*\s*(?:工具|\()/iu;
// v9 (2026-12-14): the imperative used to be anchored at line start (`^请用`),
// so a mid-message "…预计完成09:57。请用schedule_edit把…" never matched — that
// anchoring let 5 schedule-edit run-progress utterances through on 12-08/12-09.
// Allow a sentence boundary OR start; keep this in the WEAK group so genuine
// durable preferences containing 以后/默认 still pass.
const OP_SCHEDULE_IMPERATIVE =
  /(?:^|[。；;，,：:\n])\s*(?:(?:\d+|[一二三四五六七八九十]+)[).、：:]\s*)?(?:请用|请调用|直接调用|帮我调)\s*schedule[-_]\w+/iu;
// v10: numbered/bulleted mid-message imperatives ("…2) 已过项…。3) 请用 schedule_edit …")
// put an enumerator between the sentence boundary and 请用, so the anchored
// pattern above never fired; allow a leading enumerator there as well and keep
// this in the WEAK group (short, no durable context).
const OP_ENUM_IMPERATIVE =
  /[。；;\n]\s*(?:\d+[).、：:]|[一二三四五六七八九十]+、)\s*(?:请用|请调用|直接调用|帮我调|改用)\s*(?!\s*(?:Markdown|中文|英文|表格|简体中文|繁体中文|列表|JSON|yaml|纯文本))/u;
const OP_TEST_SCAFFOLD =
  /测试你的|实测任务|隔离验收|只读验收|只做一件事|注入面验证|验收第[一二三四五]条/u;
// v9 (2026-12-14): DTSTART/TZID is an iCalendar scheduling parameter — no genuine
// durable preference ever carries it. Adding it as a STRONG signal also covers the
// long (>200 chars) run-progress messages where weak signals are skipped by length.
const OP_TASK_PARAMS =
  /rrule=|RRULE:FREQ=|DTSTART\s*[;:]|target=this_session|schedule-[0-9a-f]{8}|参数\s*[:：]?\s*\{/iu;
const OP_FORMAT_OBJECT =
  "(?:Markdown|中文|英文|表格|简体中文|繁体中文|列表|JSON|yaml|纯文本)";
const OP_IMPERATIVE_ASCII = new RegExp(
  `^请用\\s*(?!${OP_FORMAT_OBJECT}\\b)[A-Za-z_][\\w.]*[\\s（(]`,
  "u",
);
const OP_IMPERATIVE_TOOL = /请用\s*[\w\u4e00-\u9fff]+\s*工具/u;
const OP_ONEOFF_ACTION =
  /(?:这次|本次|仅此一次|这一次|for this run|this time only|just this once).{0,20}(?:改用|先用|帮我|把|抓|跑|删|上传|wipe|use)|(?:改用|先用).{0,12}(?:这次|本次|跑完)/iu;
// v10 (2026-12-28): one-off informational asks ("你好，小虾，请用一句话告诉我现在几点了。")
// matched the bare 请用 cue and were stored as preferences — a greeting+question is
// not a durable preference. Weak signal: interrogative / ask-for-answer shape.
const OP_ONEOFF_ASK =
  /(?:告诉我|回答我|说一下|查一下|算一下|介绍一下)[^。]{0,12}(?:几点|几号|星期几|多久|是什么|为什么|怎么)|(?:现在)?几点(?:了|钟)|\(\?|？\s*$/u;

export function isOperationalInstruction(text: string): boolean {
  if (typeof text !== "string" || !text) return false;
  // Strong signals: unambiguous instruction shapes, any length.
  if (
    OP_CALL_SHAPE.test(text) ||
    OP_TEST_SCAFFOLD.test(text) ||
    OP_TASK_PARAMS.test(text)
  ) {
    return true;
  }
  // Weak signals: only short single-turn utterances without durable context.
  if (text.length > 200 || OP_DURABLE_CONTEXT.test(text)) return false;
  return (
    OP_TOOL_MENTION.test(text) ||
    OP_SCHEDULE_IMPERATIVE.test(text) ||
    OP_IMPERATIVE_ASCII.test(text) ||
    OP_IMPERATIVE_TOOL.test(text) ||
    OP_ONEOFF_ACTION.test(text) ||
    OP_ONEOFF_ASK.test(text) ||
    OP_ENUM_IMPERATIVE.test(text)
  );
}
