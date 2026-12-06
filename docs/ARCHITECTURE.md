# LeafMem Architecture

LeafMem is a layered memory subsystem for AI agents. It keeps durable records, compressed working state, and task-local context separate, then composes them at recall time.

## Layers

| Layer | Purpose | Stored as |
|-------|---------|-----------|
| 长期记忆（Palace） | Durable long-term memory records | `memory_items` |
| Active memory | Compressed current context and reusable experience | `active_documents` |
| Task context | Per-task transcript entries, rolling summary, and decisions | `task_context*` tables |
| Purpose（动机层） | Persona core / beliefs / drives / thoughts / goals —— "此刻该做什么"的状态池 | `memory_items`（kind=identity/thought/goal，按 personaRole/goalId/thoughtId 区分） |
| Retrieval | Optional vector / QMD retrieval on top of palace records | built-in scoring, vector store, or QMD |

### Purpose → Behavior Wiring（2026-12-02）

动机层不是展示仪表盘上的数值，而是**状态进入实际消费的提示词，再由结果反馈修订**。
当前真实链路如下：

| 状态 | 生成/演化 | 实际消费者 | 影响与边界 |
|---|---|---|---|
| persona core | 稳定身份与价值取向，跨经历一致才沉淀 | WorkBuddy SOUL daily 活页；DSH `dsh-soul` pre-step | 词表映射为工作七维 bias 地板（含 audit）；不是每次阅读都重写 |
| beliefs | 经历后的自身反思＋处境＋反例＋不确定性＋证据 | 同一活页与 DSH pre-step，携带处境/反例 | 暂定/已验证都可参考；撤回不再注入；外部材料命令拒写 |
| drives | 人格偏置＋近期素材亲和＋时间衰减 | `PurposeManager.formGoals/selectGoal` | 影响候选分类与选择权重；不是人格强度、不是每句话的模板 |
| thoughts | 完整、有实质、未过期的未成型想法 | WorkBuddy 活页/晨间素材；DSH pre-step | 是下次接着想的素材，不是自动执行任务 |
| goals | 惦记/BACKLOG/GOALS/学习素材形成候选 | 晨间建议卡片；回执与实施证据 | 建议不是执行；高风险强制建议态；DSH 主动 tick 默认只观察 |

因此「人格塑造」不是字段越多越像人，而是：

```text
具体相处/任务结果 → 自身反思（处境＋反例＋证据）→ 下一次相关回答的提示
         ↑                                            ↓
         └────── 用户纠正 / 独立任务验证 / 撤回 ──────┘
```

外部参考（2026-12-02 实证调研，见项目日志）：SurfCore v0.8.9 将角色卡＋按场景裁剪的
衰减记忆卡注入每次 QQ 消息/每次 B 站醒来；`dsh-feiyu-mood` 在回合后由模型判断情绪变化，
将有依据的当前理由注入下一轮且随时间回稳；`dsh-bili-subagent` 让子代理负责看内容、伙伴自己
决定怎么说。共同点是状态有明确消费端与回放证据，不是把「灵魂」当装饰标签。
反方边界：公共评论的固定人设/口癖会退化为模板刷屏；本系统不复制自动评论、卖萌或虚拟养成数值。

## Module Structure

```text
src/
├── core/              Palace CRUD, search, recall, dedup, storage
│   ├── memory.ts      LeafMem class
│   ├── storage.ts     SqliteMemoryStore + InMemoryStore
│   ├── types.ts       MemoryRecord, MemoryScope, MemoryStore
│   ├── hash-embedding.ts
│   └── tokenize.ts
├── active/            Active context + experience distillation
├── task/              Task entries, summary, decisions, prompt windows
├── retrieval/         Builtin retrieval, remote embedding rerank, QMD
├── maintenance/       Experience attribution, calibration, rebuild
├── runtime/           Turn capture and layered recall orchestration
├── mcp/               JSON-RPC tool handler and stdio server
├── adapters/          Generic, Hermes, OpenClaw, and WorkBuddy adapters
├── bridge/            Markdown projection bridge adapters
├── platform/          Project-aware service boundary
├── http/              Local HTTP API and console routes
├── auth/              Local project API key support
├── inspect/           Event log, recall inspection, webhook dispatch
├── agents/            Local multi-agent setup manager
├── console/           Browser control plane
└── bin/               CLI entrypoints
```

## Layered Recall Flow

```mermaid
flowchart LR
  Query["New query"] --> Active["Read active context and experience"]
  Query --> Task["Build task window"]
  Query --> Palace["Palace recall"]
  Query --> Retrieval["Retrieval stack"]

  Active --> Merge["Merge layers"]
  Task --> Merge
  Palace --> Merge
  Retrieval --> Merge
  Merge --> Prompt["injectedContext"]
```

The recall result can expose both prompt-ready text and structured hits. MCP `memory_recall` with `action: "recall"` keeps the full `hits[].record`, including `source`, `tags`, and `metadata`.

## Turn Capture Flow

```mermaid
flowchart TB
  Turn["User turn"] --> Proposals["Infer memory proposals (keyword heuristic)"]
  Proposals --> Palace["Write durable palace records"]
  Turn --> Task["Append task entries"]
  Task --> Summary["Update task rolling summary"]
  Turn --> Active["Distill active context"]
  Stop["Stop hook"] --> Drive{"substantive turn and zero stored?"}
  Drive -- yes, once per session --> Block["decision:block -> agent writes via memory_write + task_append(rollingSummary)"]
  Drive -- no --> Pass["allow stop"]
```

Two capture paths coexist (2026-08-11):
- **Heuristic path**: the Stop bridge POSTs the turn to `/v1/turns/capture`; a keyword
  rule extractor (remember/preference/decision/identity phrasings) stores matches.
  Free, no LLM, but blind to complex work turns.
- **Agent-driven path**: when the session did substantive work (user+assistant
  >= 15 chars) yet nothing was stored, the Stop hook returns
  `{"decision":"block"}` with an instruction, pulling the agent back to write
  durable memories and task context itself. Loop guards: (1) host
  `stop_hook_active` flag never blocks twice; (2) `~/.leafmem/capture-state.json`
  allows at most one drive per session; (3) stored>0 or trivial sessions pass.
  Disable with `LEAFMEM_HOOK_STOP_DRIVE=0`.

`task_append` accepts an optional `rollingSummary` (2026-08-11) so tasks created
purely via appends are not left "transcript without summary" on the console.

### Task Lifecycle

Tasks are born `active` and **never close themselves** — there is no timeout or
auto-archive. The only transitions are explicit: `memory_write(action=task_append)`
accepts an optional `status` (active/paused/completed/archived) and
`TaskContextManager.setStatus()` flips it programmatically. The Stop-drive
instruction tells the agent to pass `status="completed"` when the tracked work
is finished — and to rewrite `rollingSummary` to a closed-out version in the
same call (a completed badge next to stale "pending" text misleads more than a
missing summary). This was hardened after a real incident (2026-08-11) where the
status enum existed in types but no write path exposed it, leaving every
task_append-created task permanently "active" on the console.

## SQLite Schema

Default local MCP storage path: `~/.leafmem/memory.sqlite`

| Table | Purpose |
|-------|---------|
| `memory_items` | Palace records with scope, kind, content, summary, confidence, importance, source, tags, metadata, timestamps |
| `memory_items_fts` | FTS5 full-text index for palace records |
| `active_documents` | Active `context` and `experience` documents by scope |
| `task_context` | Task metadata |
| `task_context_entries` | Ordered task transcript entries |
| `task_context_state` | Rolling summary per task |
| `task_context_bookmarks` | Decisions and task bookmarks |
| `entities` | Lightweight entity records |
| `entity_links` | Entity to memory links |
| `entity_relations` | Entity graph edges (see below) |

The schema is created automatically on first connection. SQLite runs with WAL mode and foreign keys enabled.

### Entity Relation Semantics (2026-12-04)

`entity_relations` columns: `id, source_entity_id, target_entity_id, relation, memory_id, confidence, created_at, evidence, content_hash, origin`.
The last three are added by an idempotent `ALTER TABLE` migration on open (`migrateEntityRelationColumns`).

- **evidence** — verbatim substring of the source memory that justifies the edge (LLM batch must supply it).
- **content_hash** — hash of the memory text at extraction time; mismatch means the edge may be stale.
- **origin** — producer channel (`llm-batch` / rule / NULL for manual). Re-runs clear only their own channel's edges.

Relation enums live in ONE place: `src/entity/types.ts`.

| Constant | Members | Consumer |
|---|---|---|
| `SEMANTIC_RELATIONS` | derives_from, projects_to*, references, supersedes, caused_by, prerequisite_of | graph expansion (`expandFromHits`) |
| `BOOST_RELATIONS` | same minus `supersedes` | ranking boost (`resolveEntityBoosts`) |
| `WEAK_RELATIONS` | same_topic, related | expansion only |
| `BATCH_RELATIONS` | SEMANTIC minus `projects_to` | offline LLM batch output |
| `BANNED_ENDPOINT_KINDS` | topic, unverified, archived | batch quality gate |

\* `projects_to` is reserved — no producer currently writes it.

`supersedes` is deliberately excluded from boost: the system already down-weights superseded
records (E1 searchability filter, E3 FTS exclusion). Boosting along supersede edges would lift
obsolete facts back into the main ranking. It still participates in expansion, which is
decay-limited and source-labelled.

`co_occurs` never propagates — co-occurrence is not a relation.

**Edge lifecycle**: `syncEntitiesForRecord` (update / remember dedupe-merge paths) rebuilds
`co_occurs` but preserves semantic edges, then `pruneStaleSemanticEdges` drops any edge whose
endpoints fell out of the re-extracted link set OR whose evidence is no longer a substring of
the new text. `forget()` clears everything. Batch re-runs call `clearRelationsByOrigin` first so
edges from an older text version cannot coexist with new ones.

🔴 **External writers must enable foreign keys**: `PRAGMA foreign_keys=ON` is per-connection.
Python's `sqlite3` defaults to OFF, so governance scripts that delete entities without it leave
dangling edges (1,798 found and cleaned on 2026-12-04). Entity merges must also repoint
`entity_relations`, not just `entity_links`, and record per-edge detail in the merge ledger so
un-merge can move them back.

### Time Convention (2026-08-12)

- **Storage & API**: all timestamps are ISO 8601 UTC strings (`...Z`), in every
  table. Task-family tables were migrated from epoch-ms INTEGER by
  `migrateTaskTimestampsToIso` (runs on every open, idempotent); readers also
  normalize legacy integers defensively.
- **Console display**: all rendering converts to Asia/Shanghai (Beijing time)
  via `Intl.DateTimeFormat` with explicit `timeZone`, never the browser's local
  zone and never raw UTC strings. One set of fmtDate/fmtTime/fmtDateTime
  helpers is the single display entry point.

## Scope Model

Memory records are scoped so recall can merge broad and narrow context without mixing unrelated projects.

Supported scope types:

```text
agent | session | user | task | document | project | repo
```

For project-aware platform usage, repo scope is project-qualified internally. For agent setup, LeafMem intentionally keeps MCP recall broad by default so agents can share one user memory store, while durable writes can still use `agent:<id>` scopes.

Scope resolution rules (`resolveContextScopes`, hardened 2026-08-11 after a real incident where explicit writes landed in a session-local `proj_local_*` scope):

- An explicit scope selection (`anyScope`, e.g. from body/query `scope=agent:workbuddy`) targets **both** recall and writes — never recall-only with writes silently falling back to the session project scope.
- `allScopes` (console "全部记忆") resolves to an empty recall-scope list, meaning "search the whole library". It must not collapse to the session project scope.
- `POST /v1/memories` honours a top-level body `scope` field (precedence: body.scope > body.context.scope > URL ?scope). Previously only the query param worked and body scope was silently dropped.

### Initial Import: LLM-mediated distillation

The six-file installer import is no longer mechanical line-sharding (which produced 300+ fragments: dividers, orphan headings, split list items). The installer records a pending-distillation state; the host agent distills each file into 1-4 paragraph-unit memories (INSTALL guide step 7.5). `parseMarkdownEntries` remains only as a legacy safety net: structural dividers and orphan headings are never imported alone, nested bullets merge into their parent, and the single-machine store no longer masks credentials.

## Storage Boundaries

- Builtin palace search loads scoped records into memory for scoring. It is intended for small to medium local stores.
- Larger collections should use the retrieval stack with remote embeddings or QMD.
- Active memory is stored in SQLite. Markdown bridge adapters mirror durable memory files for host compatibility.
- Generic adapters stay thin. Host-specific wrappers should reuse the host's model/provider/auth where possible.

## Purpose Layer（动机层）

记忆解决「知道什么」，动机层解决「此刻该做什么」。五个状态池均落 `memory_items`，但与长期记忆**去重隔离**：`goal`/`thought` 按 goalId/thoughtId 主键（`dedupe:false`），同文不同 ID 不是重复（thought→goal 晋升保留同文属设计）；周维护禁归并禁删。

链路：人格文本 → bias 地板（七维，含 audit 审计存量）→ drives 倾向 → 目标假设 → 晨间建议卡片 → 回执结算。人格判断链（beliefs）为 append-only 修订链：同 key 修订须带前版指纹（expectedPreviousHash），reflection 须自著（外部材料原句/命令拒收），verify:true 累计真实任务验证后 tentative→verified；篡改任一历史版本使 `/persona/verify` 失败。路由与字段全表见 `docs/API.md` §HTTP Purpose Routes。

消费方：console 动机层页 · WorkBuddy 晨间主动回合 · DSH dsh-soul 插件（前额叶块）· 日终复盘人格反哺 · SOUL daily 活页。

## Design Decisions（实测论证存档）

> 本节收录从 README（用户手册）迁出的设计论证与实测数据。README 只留用户面事实；「为什么这样设计」的证据链在此与 CHANGELOG。

### 自动化 CLI-first（2026-09-04 实测）

自动化/定时会话中 `mcp__leafmem__*` 恒不可用：一次性自动化实测（5.5.1 与 5.5.3 一致）直连返回 absent——宿主把自定义 MCP 工具塞进 deferred 索引后寻址失效，既不能直连也无法经 ToolSearch 发现；交互会话直连正常，两条路径的工具注册机制不同。宿主行为不可控 ⇒ 自动化把独立 CLI 通道作为主通道而非降级备胎。

### Hook 双保险（0.3.0）

纯规则模式下 task_append 不触发、commit 时机不可控。生命周期 hook（UserPromptSubmit 召回注入 / Stop capture）把写入与召回改为机制保障；SOUL.md 规则路径保留为降级保险。

### 检索打分调优（v0.3.24，2026-10 实测）

- 词法长度归一 `sqrt`：原「查询覆盖率」实现下长文档恒得满分（5,100 字记录 lexical=1.000）；
- principle 加成 `tiebreak`：flat（无条件 +0.1）会让 principle 挤掉更相关记录，改为分差 ≤0.01 时才优先；
- RERANK_TOP_K 40→20：实测质量不降、p50 少 700ms；RERANK_DOC_CHARS=4000 为质量饱和点（截断越狠质量越差）。

### 状态页默认关闭（2026-10-22 实测）

库内 10 条状态页全部下线后重跑同一套 41 题 golden 评测：core R@1 28/28、R@8 38/38、retrieval R@1 31/31、R@8 39/39、MRR 0.827 vs 0.828——逐项相同，对「回答原始问题」检索贡献为 0；recallCount 显示这些页从未被真实召回。唯一可量化价值＝约 7.9 倍压缩（3.1 条源记忆约 2,160 字 → 1 条约 270 字），属低频状态查询的预生成缓存。保留而非删除的理由：①机制（结论先行＋问题式标题＋溯源＋演化指针）实测有效（陈述式标题命中 0/3，问题式 3/3）；②source_refs 与知识系统资产契约同构；③高频状态查询场景可直接复用。目录注入（stableContext 短目录）同因默认关闭（LEAFMEM_STATUS_PAGE_MAX=0；设 12 开启，约 640 字/10 条）。

### 日志回流不做语义分块（NAACL 2025 借鉴）

embedding 语义分块成本换不来稳定收益且易过碎 ⇒ 结构分块（段落/列表/表格/代码块天然边界）。面包屑标题前缀写进正文为 Anthropic contextual retrieval 同族做法（零 LLM 成本）。分块写入 dedupe:false：服务端 0.85 模糊合并会把同节兄弟块覆盖成一条（实测相邻块相似度均值 0.647、极值 0.917）。

### 建链成本纪律（2026 开源记忆系统调研）

写入时调 LLM 建链是调研点名的成本陷阱（每条新记忆 k 次 LLM 调用）⇒ 引擎不做，宿主按节奏：规则建链每日、LLM 判断建链/演化（A-MEM evolution）每周低频。

### LongMemEval 重测口径（2026-10-22）

remember 自 2026-09-11 起单条 6,000 字上限，LME 数据含 15,058 字会话 ⇒ 原「1 session=1 条记录」跑法失效。按上限切块入库（更接近真实形态），记录粒度变细、R@10 更难命中，R@10 略降主因是方法变化，不可与旧数字直接比较。LoCoMo 方法未变（84.2/92.0/0.734 vs 旧 84.1/92.0/0.733 持平）⇒ v0.3.24 打分改动在外部数据集无实质影响。
