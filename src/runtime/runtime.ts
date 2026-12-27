import { type LeafMem } from "../core/memory.js";
import type { MemoryRecord, MemoryScope } from "../core/types.js";
import type { MemoryInferencer } from "../system/types.js";
import { isOperationalInstruction } from "../system/sanitize.js";
import type { TaskContextEntry } from "../task/types.js";
import type {
  CapturedMemoryProposal,
  MemoryCaptureResult,
  MemoryProposalExtractor,
  MemoryProposalExtractorInput,
  MemoryRuntime,
  MemoryRuntimeOptions,
  MemoryTurnInput,
} from "./types.js";

/**
 * E4.4（2026-10-22）：状态页目录注入。
 *
 * 解决的问题：状态页只对"别名枚举得到"的问法有效。实测 5 个未预见口语问法命中 4 个，
 * 剩下「npm 审核过没过」失败——因为别名写的是"npm包**发版成功**没"，没覆盖"**审核**"这个侧面。
 * 侧面是开放集合，靠别名穷举不可能覆盖完。
 *
 * 做法：把 active 状态页的**问题标题**作为一段短目录放进 stableContext（不参与排序、
 * 不改任何检索打分），模型即使没检索到正文，也能看到"有这些状态可查"并自行引用。
 * 成本：约 100~150 字（8 条 × ≤28 字），状态页周频变化故用 60s 缓存，稳态零额外 IO。
 */
const STATUS_PAGE_TTL_MS = 60_000;
/**
 * 🔴 2026-10-22 19:30 默认关闭（值改 0）。A/B 实测（副本库把 10 条状态页全标 superseded，
 * 跑同一套 41 题 golden）：core R@1 28/28、R@8 38/38、retrieval R@1 31/31、R@8 39/39、
 * MRR 0.827 vs 0.828 ⇒ **目录注入与状态页本体对「回答原始问题」零贡献**。
 * 且实测 13 条状态页里 recallCount 仅 1 条非空（那 1 次是验收测试本身）＝从未被真实使用。
 * 故按「手段可以废弃」停用；需要复验时设 LEAFMEM_STATUS_PAGE_MAX=12 打开。
 */
const STATUS_PAGE_MAX = Number(process.env.LEAFMEM_STATUS_PAGE_MAX ?? 0);
const STATUS_PAGE_TITLE_CHARS = 28;
let statusPageCache: { at: number; text: string } | null = null;

async function buildStatusPageLayer(
  memory: { list: (o: { scopes?: unknown[] }) => Promise<Array<Record<string, unknown>>> },
  scopes: unknown[],
): Promise<string> {
  if (STATUS_PAGE_MAX <= 0) return "";
  const now = Date.now();
  if (statusPageCache && now - statusPageCache.at < STATUS_PAGE_TTL_MS) {
    return statusPageCache.text;
  }
  try {
    const all = await memory.list({ scopes });
    const snaps = all
      .filter((r) => {
        const m = (r.metadata ?? {}) as Record<string, unknown>;
        return m.kindOfSnapshot === "weekly-status" && m.status !== "superseded" && m.status !== "archived";
      })
      .toSorted((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))
      .slice(0, STATUS_PAGE_MAX);
    const text = snaps.length === 0
      ? ""
      : [
          "## 记忆状态页（可直接回答「这件事现在怎么样了」）",
          ...snaps.map((r) => {
            const m = (r.metadata ?? {}) as Record<string, unknown>;
            return `- ${String(m.section ?? "").slice(0, STATUS_PAGE_TITLE_CHARS)}`;
          }),
        ].join("\n");
    statusPageCache = { at: now, text };
    return text;
  } catch {
    return ""; // fail-open：目录只是增强，取不到不影响主链路
  }
}

export function createMemoryRuntime(params: {
  memory: LeafMem;
  defaultScopes?: MemoryScope[];
  maxRecallChars?: number;
  maxTotalChars?: number;
  proposalExtractor?: MemoryProposalExtractor;
}): MemoryRuntime {
  const options: MemoryRuntimeOptions = {
    defaultScopes: params.defaultScopes,
    maxRecallChars: params.maxRecallChars ?? 4_000,
  };
  // 🔴 B127-W3（2026-12-06）：全链总软预算（评审致命1/2 根治版）。
  // 硬保留仅 profile 块；其余层按剩余预算整层收放；丢 palace/retrieval ⇒ hits 同步清空
  //（B115 同源不变量，防「对账说真话注入说假话」慢性毒药）。
  const maxTotalChars = params.maxTotalChars ?? 12_000;

  return {
    async buildRecallContext(turn: MemoryTurnInput) {
      turn.signal?.throwIfAborted();
      const scopes = turn.scopes ?? [];
      const maxChars = turn.maxChars ?? options.maxRecallChars ?? 4_000;
      // B0.7 诊断：LEAFMEM_TIMING=1 时分阶段打点。recall 是 UserPromptSubmit 每轮必付的
      // 成本，没有分段数据就只能靠猜（实测 HTTP 1.5s 而各子调用相加只有 1.05s，
      // 差额在哪层此前无法定位）。
      const timing = process.env.LEAFMEM_TIMING === "1";
      const marks: Array<[string, number]> = [];
      const mark = (label: string): void => {
        if (timing) marks.push([label, Date.now()]);
      };
      mark("start");
      const palaceRecall = await params.memory.recall({
        query: turn.userMessage,
        recentMessages: turn.recentMessages,
        scopes,
        maxChars,
        includeInactive: turn.includeInactive,
        asOf: turn.asOf,
        signal: turn.signal,
      });
      mark("palaceRecall");
      const retrievalRecall = await params.memory.retrieval.recall(turn.userMessage, {
        scopes,
        maxChars,
        includeInactive: turn.includeInactive,
        asOf: turn.asOf,
        signal: turn.signal,
      });
      mark("retrievalRecall");
      turn.signal?.throwIfAborted();
      const activeBlocksRaw = (
        await Promise.all(scopes.map(async (scope) => await params.memory.active.formatRecall(scope)))
      )
        .map((block) => block.trim())
        .filter(Boolean);
      // 🔴 B129-M5（评审 H4/O4）：per-scope 文档级去重——双 scope（agent:workbuddy
      // 与 project）同内容 context 双写致每轮重复注入（12-06 注入块实证）。按块内
      // 各文档段（User profile/Active context/Active experience）内容去重，保序；
      // 非整块全等（双 scope 仅 context 同而 profile 异时整块去重会漏）。
      const seenSegs = new Set<string>();
      const activeBlocks: string[] = [];
      for (const block of activeBlocksRaw) {
        const segs = block.split(/\n\n(?=User profile:|Active context:|Active experience:)/);
        const kept = segs.filter((s) => {
          const key = s.trim();
          if (!key || seenSegs.has(key)) return false;
          seenSegs.add(key);
          return true;
        });
        if (kept.length > 0) activeBlocks.push(kept.join("\n\n"));
      }
      const activeLayer = activeBlocks.join("\n\n");
      turn.signal?.throwIfAborted();
      mark("activeBlocks");
      const taskWindow = turn.taskId
        ? await params.memory.task.buildWindow({
            taskId: turn.taskId,
            currentQuery: turn.userMessage,
            toolContext: turn.toolContext,
            maxChars: Math.max(400, Math.floor(maxChars * 0.35)),
          })
        : null;
      mark("taskWindow");
      turn.signal?.throwIfAborted();
      const shouldBuildNavigation =
        retrievalRecall.hits.length > 0 ||
        Boolean(activeLayer) ||
        Boolean(taskWindow?.injectedContext);
      const navigationLayer = palaceRecall.navigationContext || (shouldBuildNavigation
        ? await params.memory.buildNavigation({
            scopes,
            maxChars: maxChars < 300 ? 0 : Math.min(1_200, Math.max(500, Math.floor(maxChars * 0.2))),
          })
        : "");
      mark("navigation");
      const palaceLayer =
        params.memory.retrieval.backend === "builtin" &&
        params.memory.retrieval.usesRemoteEmbeddings
          ? retrievalRecall.injectedContext
          : palaceRecall.injectedContext;
      const retrievalLayer =
        params.memory.retrieval.backend === "qmd" ? retrievalRecall.injectedContext : undefined;
      mark("statusPages");
      const statusPageLayer = await buildStatusPageLayer(
        params.memory as unknown as { list: (o: { scopes?: unknown[] }) => Promise<Array<Record<string, unknown>>> },
        scopes,
      );
      // 🔴 2026-10-21：A-MEM 链接邻居块经 layers.linked 跨后端保留（remote-embeddings
      // 模式 palaceLayer 取 retrieval 后端，memory.recall 的 dynamicContext 被丢）——
      // 在组合层显式并入，保证链接上下文不随后端选择丢失。
      const linkedLayer = palaceRecall.layers?.linked;
      // 🔴 2026-12-04 B117：事件卡与 linked 同族——跨后端保留通道，组合层显式并入。
      // 不并入则 remote-emb 模式下随 core.dynamicContext 一起被丢弃（10-21 实测教训）。
      const eventLayer = palaceRecall.layers?.event;
      // 🔴 B127-W3：全层统一预算装配。硬保留＝activeLayer 内 User profile 段（含 §3 铁律）；
      // context/experience 子块与 statusPage/navigation/task/retrieval/palace/linked/event
      // 全部参与预算丢弃（低优先先丢：navigation→statusPage→task→retrieval→palace→linked→event）。
      // 输出顺序保持 stable 在前 dynamic 在后（KV 缓存友好，一期路2 共识）。
      const profileSegs: string[] = [];
      const activeRest: string[] = [];
      for (const block of activeBlocks) {
        const pi = block.indexOf("User profile:");
        if (pi >= 0) {
          const before = block.slice(0, pi).trim();
          const after = block.slice(pi);
          // profile 段到下一个已知块标题为止（Active context/Active experience）
          const ends = [after.indexOf("\nActive context:"), after.indexOf("\nActive experience:")].filter((x) => x >= 0);
          const cut = ends.length > 0 ? Math.min(...ends) : after.length;
          profileSegs.push(after.slice(0, cut).trim());
          const restAfter = after.slice(cut).trim();
          if (before) activeRest.push(before);
          if (restAfter) activeRest.push(restAfter);
        } else {
          activeRest.push(block);
        }
      }
      const profileHard = profileSegs.join("\n\n").trim();
      let budgetUsed = profileHard.length;
      const totalDropped: string[] = [];
      // 丢弃优先级序列（先丢者在前）；每层整层收放，禁句中截断。
      const dropOrder: Array<{ name: string; text: string | undefined }> = [
        { name: "navigation", text: navigationLayer || undefined },
        { name: "statusPage", text: statusPageLayer || undefined },
        { name: "task", text: taskWindow?.injectedContext || undefined },
        { name: "retrieval", text: retrievalLayer },
        { name: "palace", text: palaceLayer || undefined },
        { name: "linked", text: linkedLayer || undefined },
        { name: "event", text: eventLayer || undefined },
        { name: "activeRest", text: activeRest.join("\n\n") || undefined },
      ];
      const keptLayers = new Map<string, string>();
      // 先按保留优先级（反序＝高优先先占预算）装配：activeRest→event→linked→palace→retrieval→task→statusPage→navigation
      for (const layer of [...dropOrder].reverse()) {
        if (!layer.text) continue;
        if (budgetUsed + layer.text.length + 2 <= maxTotalChars) {
          keptLayers.set(layer.name, layer.text);
          budgetUsed += layer.text.length + 2;
        } else {
          totalDropped.push(layer.name);
        }
      }
      const stableContext = [profileHard, keptLayers.get("activeRest"), keptLayers.get("statusPage"), keptLayers.get("navigation")]
        .filter(Boolean).join("\n\n").trim();
      turn.signal?.throwIfAborted();
      // 🔴 B127-W3：dynamic 各层取预算装配后的保留集（被丢层不进注入文本）。
      const dynamicContext = [keptLayers.get("task"), keptLayers.get("retrieval"), keptLayers.get("palace"), keptLayers.get("linked"), keptLayers.get("event")]
        .filter(Boolean)
        .join("\n\n")
        .trim();
      if (timing) {
        mark("assemble");
        const stages = marks
          .slice(1)
          .map(([label, at], i) => `${label}=${at - marks[i][1]}`);
        console.log(
          `[leafmem] recall timing ${stages.join(" ")} total=${marks.at(-1)![1] - marks[0][1]}ms`,
        );
      }
      // 🔴 2026-12-04（B115 复验抓出）：hits 必须与实际注入的 palaceLayer **同源**。
      // 原 {...palaceRecall} 使 hits 恒取 core.recall，而 remote-emb 模式注入层取
      // retrieval.recall——两次独立召回各自做图扩展，种子/排序不同 ⇒ inspect 的
      // hits 图项与注入文本图项不是同一批，消费侧按 ID 对账必然错位（实测 0/4 假阴性）。
      const palaceIsRetrieval =
        params.memory.retrieval.backend === "builtin" &&
        params.memory.retrieval.usesRemoteEmbeddings;
      const deliveredHitsRaw = palaceIsRetrieval
        ? retrievalRecall.hits
            .filter((h) => h.record)
            .map((h) => ({
              record: h.record!,
              score: h.score,
              evidence: (h.metadata as { evidence?: unknown[] } | undefined)?.evidence ?? [],
            }))
        : palaceRecall.hits;
      // 🔴 B127-W3（评审致命2）：丢 palace/retrieval 层 ⇒ hits 同步清空——
      // B115 同源不变量扩展到预算丢弃场景（注入无而 hits 有＝对账假阴性复发）。
      const palaceKept = keptLayers.has("palace") || keptLayers.has("retrieval");
      const deliveredHits = palaceKept ? deliveredHitsRaw : [];
      const injectedContext = [stableContext, dynamicContext].filter(Boolean).join("\n\n").trim();
      // 🔴 B127-W4：§3 到达率指纹——限定 User profile 段内搜索（防 context/experience
      // 字面假阳性，评审隐患6）；独立文件 profile_injection_log.jsonl（不污染 B121
      // injection_log 分母，build_utilization arrival_rate 口径不变）。
      // 🔴 测试隔离（2026-12-06 实测教训）：npm test 的 console/http 测试走真实
      // HTTP 路由→runtime，指纹写生产文件＝测试轮混入到达率分母（6 缺轮假告警根因）。
      // NODE_ENV=test 或 LEAFMEM_NO_INJECTION_LOG=1 时跳过；生产服务两变量均不设。
      if (process.env.NODE_ENV !== "test" && process.env.LEAFMEM_NO_INJECTION_LOG !== "1") {
        try {
          const fs = await import("node:fs");
          const os = await import("node:os");
          const path = await import("node:path");
          const dir = path.join(os.homedir(), ".leafbrain", "ontology", "runs");
          fs.mkdirSync(dir, { recursive: true });
          const s3 = profileHard.includes("## §3") ? 1 : 0;
          fs.appendFileSync(path.join(dir, "profile_injection_log.jsonl"),
            JSON.stringify({
              ts: new Date().toISOString(), host: "leafmem-runtime",
              profile_s3: s3, total_chars: injectedContext.length,
              total_dropped: totalDropped, scopes: scopes.map((s) => `${s.type}:${s.id}`),
            }) + "\n");
        } catch { /* 度量 fail-open：不阻塞召回主链 */ }
      }
      return {
        ...palaceRecall,
        hits: deliveredHits as typeof palaceRecall.hits,
        injectedContext,
        stableContext: stableContext || undefined,
        dynamicContext: dynamicContext || undefined,
        navigationContext: keptLayers.get("navigation") || undefined,
        layers: {
          active: activeLayer || undefined,
          task: keptLayers.get("task") || undefined,
          retrieval: keptLayers.get("retrieval"),
          palace: keptLayers.get("palace") || undefined,
          graph: palaceRecall.layers?.graph,
          navigation: keptLayers.get("navigation") || undefined,
          linked: keptLayers.get("linked"),
          event: keptLayers.get("event"),
        },
      };
    },

    async captureTurn(turn: MemoryTurnInput): Promise<MemoryCaptureResult> {
      const rawProposals = turn.proposals ?? await extractMemoryProposals(params.proposalExtractor, turn);
      // 2026-12-07 (B-261207-02): single-point write-side guard at the storage
      // loop — covers EVERY capture path (service pre-computed proposals,
      // adapters afterTurn/captureTurnLight, future LLM extractor) without
      // relying on each caller filtering. Scope: host rule inference only
      // (source=turn_inference); explicit remembers and the agent's deliberate
      // distillation writes (manual/user-feedback/automation/session_commit via
      // memory_write) are a different channel, bounded by the weekly sentinel.
      // v10 (2026-12-28): the heuristic cue matches the RAW turn text, but the
      // candidate content is normalized to its first sentence (normalizeMemoryCandidate).
      // A mid-message "请用…" one-off instruction therefore left a lead sentence
      // ("verify-round 中期通报…") with no operational shape — guard the raw
      // userMessage too so the derived preference is dropped with its source.
      const rawTurn = typeof turn.userMessage === "string" ? turn.userMessage : "";
      const rawTurnOperational = isOperationalInstruction(rawTurn);
      // v10: normalization keeps only the lead sentence — if that stored text is
      // merely the prefix BEFORE an operational imperative still present later in
      // the raw turn, the derived preference is an artifact of the cue, not a
      // durable preference.
      const derivedFromImperativeTail = (content: string): boolean => {
        if (!rawTurn || !content) return false;
        const at = rawTurn.indexOf(content.trim());
        if (at < 0) return false;
        const tail = rawTurn.slice(at + content.trim().length);
        return /(?:请用|请调用|直接调用|帮我调|改用|请帮|run_code|tools\.|mcp__)/iu.test(tail);
      };
      const proposals = rawProposals.filter(
        (proposal) =>
          proposal.source !== "turn_inference" ||
          (proposal.kind !== "preference" && proposal.kind !== "decision") ||
          (!isOperationalInstruction(proposal.content) && !rawTurnOperational && !derivedFromImperativeTail(proposal.content)),
      );
      const scopes = resolveScopes(turn.scopes, options.defaultScopes);
      const taskEntries: TaskContextEntry[] = [];
      if (turn.taskId && scopes[0]) {
        const task = await params.memory.task.get(turn.taskId);
        if (!task) {
          await params.memory.task.create({
            taskId: turn.taskId,
            scope: scopes[0],
            title: turn.taskTitle?.trim() || turn.taskId,
          });
        }
        const userEntry = await params.memory.task.appendEntry({
          taskId: turn.taskId,
          role: "user",
          content: turn.userMessage,
        });
        if (userEntry) {
          taskEntries.push(userEntry);
        }
        if (turn.assistantMessage?.trim()) {
          const assistantEntry = await params.memory.task.appendEntry({
            taskId: turn.taskId,
            role: "assistant",
            content: turn.assistantMessage,
          });
          if (assistantEntry) {
            taskEntries.push(assistantEntry);
          }
        }
        await params.memory.task.distillRollingSummary({ taskId: turn.taskId });
      }
      if (scopes.length === 0) {
        return { proposals, stored: [], taskEntries };
      }
      const stored: MemoryRecord[] = [];
      for (const proposal of proposals) {
        const scope = proposal.scopes?.[0] ?? scopes[0];
        if (!scope) {
          continue;
        }
        stored.push(
          await params.memory.remember({
            scope,
            kind: proposal.kind,
            content: proposal.content,
            summary: proposal.summary,
            confidence: proposal.confidence,
            importance: proposal.importance,
            source: proposal.source,
            tags: proposal.tags,
            metadata: proposal.metadata,
          }),
        );
      }
      const sessionSummary = [
        ...(turn.recentMessages ?? []),
        `user: ${turn.userMessage.trim()}`,
        turn.assistantMessage?.trim() ? `assistant: ${turn.assistantMessage.trim()}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      for (const scope of scopes) {
        if (sessionSummary.trim()) {
          await params.memory.active.distillContext({
            scope,
            sessionSummary,
          });
          await params.memory.maintenance.deepConsolidateIfDue({ scope });
        }
      }
      return { proposals, stored, taskEntries };
    },

    async captureReflection(input) {
      const scopes = resolveScopes(input.scopes, options.defaultScopes);
      const scope = scopes[0];
      if (!scope || !input.summary.trim()) {
        return null;
      }
      const stored = await params.memory.remember({
        scope,
        kind: "experience",
        content: input.summary.trim(),
        summary: input.summary.trim(),
        confidence: 0.7,
        importance: 0.7,
        source: "reflection",
        tags: input.tags,
        metadata: input.metadata,
      });
      await params.memory.active.distillExperience({
        scope,
        newData: input.summary.trim(),
      });
      await params.memory.maintenance.deepConsolidateIfDue({ scope });
      if (input.taskId) {
        await params.memory.task.addDecision({
          taskId: input.taskId,
          content: input.summary.trim(),
          metadata: input.metadata,
        });
      }
      return stored;
    },

    buildSystemHint() {
      return [
        "Use layered memory when answering: active context for current work, task context for local decisions, and long-term memory for durable facts and preferences.",
        "Inject recalled memory before the main answer when it materially improves accuracy or continuity.",
        "Persist durable user preferences, explicit remember requests, and reusable lessons after the turn.",
      ].join(" ");
    },
  };
}

// 2026-08-12 quality floor (real incident: a sanitized transcript remainder of
// "." passed the preference cue and was stored as a memory with content ".").
// Heuristic capture must never store content with no substantive payload.
function isSubstantiveMemoryContent(value: string): boolean {
  const core = (value ?? "").replace(/[\s.,，。·…!！?？;；:：\-—_#*`"'“”‘’()（）\[\]【】]/g, "");
  return core.length >= 6;
}

export function inferMemoryProposals(turn: MemoryTurnInput): CapturedMemoryProposal[] {
  // 2026-08-11: strip host attachment markers before matching — a user quote
  // like "我是通过 proxifier… @image#1:Clipboard_Screenshot.png" was stored
  // verbatim as an identity memory because the markers survived into content.
  const text = turn.userMessage.replace(/@image#?\d*:\S+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) {
    return [];
  }

  const proposals: CapturedMemoryProposal[] = [];
  const explicitRemember = normalizeMemoryCandidate(
    stripLeadingCue(text, /^(remember(?: that| this)?|please remember|记住|记一下|请记住)\s*[:,\-]?\s*/iu),
  );
  if (explicitRemember) {
    proposals.push({
      kind: "fact",
      content: explicitRemember,
      summary: explicitRemember,
      confidence: 0.92,
      importance: 0.85,
      source: "explicit_remember",
      tags: ["explicit", "remember"],
    });
  }

  if (/(i prefer|i like|please reply|use chinese|use english|我更喜欢|请用|以后用|不要用)/iu.test(text)) {
    const candidate =
      explicitRemember && /(i prefer|i like|please reply|use chinese|use english|我更喜欢|请用|以后用|不要用)/iu.test(explicitRemember)
        ? explicitRemember
        : normalizeMemoryCandidate(text);
    proposals.push({
      kind: "preference",
      content: candidate,
      summary: candidate,
      confidence: 0.82,
      importance: 0.8,
      source: "turn_inference",
      tags: ["preference"],
    });
  }

  if (/(we decided|let'?s use|we will use|改用|我们决定|我们以后用)/iu.test(text)) {
    const candidate = normalizeMemoryCandidate(text);
    proposals.push({
      kind: "decision",
      content: candidate,
      summary: candidate,
      confidence: 0.78,
      importance: 0.78,
      source: "turn_inference",
      tags: ["decision"],
    });
  }

  // 2026-08-14 v3 identity rule (four incidents: 0.3.5, 08-14 17:43/22:26/22:28).
  // The old design — bare 我是 cue anywhere + a prefix blacklist — is provably
  // fragile: (a) the blacklist regexes carried a trailing \b which NEVER matches
  // between CJK chars in JS regex, so "我是通过/在…" was never excluded; (b) any
  // sentence that merely *quotes* the two chars ("…里有"我是"这两个字吗？") or
  // describes a transient state ("刚才我是在班车上") still fired the cue.
  // New design flips to a STRUCTURAL positive test: an identity declaration puts
  // the cue at the sentence start (optional greeting first), is a short
  // declarative (no question mark), and the cue is not wrapped in quotes.
  // Action-verb exclusion stays as a second guard, this time without \b.
  const quotedCue = /["“'']我是["”'']|["“'']i am["”'']/iu.test(text);
  const isQuestion = /[？?]/u.test(text) || /[吗呢吧呀]\s*$/u.test(text);
  const cueAtStart =
    /^(?:你好|您好|hi|hello|hey)[,，!！\s]*(?:我是|我的名字是|my name is|i am\b)/iu.test(text) ||
    /^(?:我是|我的名字是|my name is|i am\b)/iu.test(text);
  const actionPhrasing =
    /我是(?:通过|用|在|正在|从|去|想|要|来|靠|按|按照|先|刚|因为|为了|觉得|认为)/u.test(text) ||
    /\bi am (?:going to|trying to|using|working|living|staying|accessing)\b/iu.test(text);
  if (cueAtStart && !actionPhrasing && !isQuestion && !quotedCue && text.length <= 100) {
    const candidate = normalizeMemoryCandidate(text);
    proposals.push({
      kind: "identity",
      content: candidate,
      summary: candidate,
      confidence: 0.76,
      importance: 0.75,
      source: "turn_inference",
      tags: ["identity"],
    });
  }

  // 2026-09-11 length gate (real incidents 09-10 + 09-11: a 7951-char
  // automation task book matched the "改用" decision cue mid-text and was
  // stored WHOLE as content==summary -> recall 400). Rule cues are meant to
  // catch short one-line declarations; any inferred candidate longer than
  // this is a transcript remainder, never a human statement. Explicit
  // remembers (user said "记住: ...") may legitimately carry long content —
  // they are exempt here and bounded by the 6000-char ceiling in core.
  const MAX_RULE_PROPOSAL_CHARS = 500;
  const MAX_EXPLICIT_PROPOSAL_CHARS = 6000;
  return dedupeProposals(proposals)
    .filter(
      (proposal) =>
        proposal.content.length <=
        (proposal.source === "explicit_remember"
          ? MAX_EXPLICIT_PROPOSAL_CHARS
          : MAX_RULE_PROPOSAL_CHARS),
    )
    .filter((proposal) => isSubstantiveMemoryContent(proposal.content));
}

const MEMORY_EXTRACTION_SYSTEM_PROMPT =
  "Extract durable memory candidates from this turn. Return JSON array only. " +
  "Each item should have kind, content, optional summary, confidence, importance, source, tags, metadata. " +
  "Use kinds like fact, preference, decision, identity, experience. Skip transient chat and guesses.";

export class LlmMemoryProposalExtractor implements MemoryProposalExtractor {
  constructor(private readonly inferencer: MemoryInferencer) {}

  async extract(input: MemoryProposalExtractorInput): Promise<CapturedMemoryProposal[]> {
    const fallback = inferMemoryProposals(input);
    const result = await this.inferencer({
      kind: "memory_extraction",
      system: MEMORY_EXTRACTION_SYSTEM_PROMPT,
      prompt: [
        `User: ${input.userMessage}`,
        input.assistantMessage ? `Assistant: ${input.assistantMessage}` : "",
        input.recentMessages?.length ? `Recent:\n${input.recentMessages.join("\n")}` : "",
        input.toolContext ? `Tool context:\n${input.toolContext}` : "",
      ].filter(Boolean).join("\n\n"),
      maxChars: 2000,
    });
    if (!result.ok) {
      return fallback;
    }
    const parsed = parseProposalArray(result.text);
    return parsed.length > 0 ? dedupeProposals(parsed) : fallback;
  }
}

async function extractMemoryProposals(
  extractor: MemoryProposalExtractor | undefined,
  turn: MemoryTurnInput,
): Promise<CapturedMemoryProposal[]> {
  return extractor ? extractor.extract(turn) : inferMemoryProposals(turn);
}

function stripLeadingCue(value: string, pattern: RegExp): string | null {
  const stripped = value.replace(pattern, "").trim();
  return stripped && stripped !== value ? stripped : null;
}

function normalizeMemoryCandidate(value: string | null): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    return "";
  }
  const sentences = trimmed
    .split(/(?<=[.!?。！？])\s+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  if (sentences.length < 2) {
    return trimmed;
  }
  const followup = sentences.slice(1).join(" ");
  if (
    !/[?？]/u.test(followup) &&
    !/^(what|which|when|where|why|how|should|can|could|would|will|do|does|did|is|are|am|what's|what is|有没有|是否|要不要|该|应该|怎么|如何|什么|哪|能不能|可不可以)\b/iu.test(
      sentences[1] ?? "",
    )
  ) {
    return trimmed;
  }
  return sentences[0]!;
}

function resolveScopes(primary?: MemoryScope[], fallback?: MemoryScope[]): MemoryScope[] {
  return (primary && primary.length > 0 ? primary : fallback) ?? [];
}

function dedupeProposals(proposals: CapturedMemoryProposal[]): CapturedMemoryProposal[] {
  const seen = new Set<string>();
  const deduped: CapturedMemoryProposal[] = [];
  for (const proposal of proposals) {
    const key = `${proposal.kind}:${proposal.content.trim().toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(proposal);
  }
  return deduped;
}

function parseProposalArray(text: string): CapturedMemoryProposal[] {
  try {
    const parsed = JSON.parse(extractJsonArray(text)) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
      .map((item): CapturedMemoryProposal | null => {
        const content = typeof item.content === "string" ? item.content.trim() : "";
        const kind = typeof item.kind === "string" && item.kind.trim() ? item.kind.trim() : "note";
        if (!content) {
          return null;
        }
        const proposal: CapturedMemoryProposal = {
          kind,
          content,
          summary: typeof item.summary === "string" ? item.summary.trim() : content,
          confidence: typeof item.confidence === "number" ? item.confidence : 0.75,
          importance: typeof item.importance === "number" ? item.importance : 0.65,
          source: typeof item.source === "string" ? item.source : "llm_extraction",
          tags: Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === "string") : ["llm"],
          metadata: item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata)
            ? item.metadata as Record<string, unknown>
            : undefined,
        };
        return proposal;
      })
      .filter((proposal): proposal is CapturedMemoryProposal => proposal !== null);
  } catch {
    return [];
  }
}

function extractJsonArray(text: string): string {
  const codeBlock = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlock) return codeBlock[1]!.trim();
  const array = text.match(/\[[\s\S]*\]/);
  return array ? array[0] : text.trim();
}
