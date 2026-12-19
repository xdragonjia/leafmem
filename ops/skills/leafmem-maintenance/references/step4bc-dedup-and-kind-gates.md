# 4b／4c 门禁细则：双执行器同文重复 与 非标准 kind

> 🔴 **何时读**：执行 SKILL 步骤 4（真重复检测与删除）时读本文件；SKILL.md 正文只留判据与指针。
> 两条门禁均**机械可判定**（`weekly_scan.py` 的 `executor_dups` 字段 ＋ 一条 SQL），不依赖人工目视。

## 目录
1. [4b 双执行器同文重复](#1-4b-双执行器同文重复)
2. [4c 非标准 kind 门禁](#2-4c-非标准-kind-门禁)
3. [来源事故记录](#3-来源事故记录)
4. [复现与回归](#4-复现与回归)

---

## 1. 4b 双执行器同文重复

### 1.1 现象与根因

daily md 曾被两个执行器回流：

| 执行器 | 触发时刻 | state 位置 | 产物结构 |
|---|---|---|---|
| 语义层日更 `13k1c` | 04:30 链内 | 项目 `runs/daily_log_ingest_state.json` | **legacy**：无 `chunk.span` |
| LeafMem 哨兵 ops | 05:30 | `~/.leafmem/daily-ingest-state.json` | **v3**：带 `chunk.span` |

两套 state **互不可见** ⇒ 同一节各入一次。

🔴 **全文 SHA256 判不出**：两者面包屑格式不同（`[日期·标题]` vs `[日期·标题·序/总]`），必须**剥壳后**再比。

### 1.2 为什么上一版 SKILL 漏了它（这是「清了又长」的机制性原因）

`weekly_scan.py` 的「3. 跨日近重复」段（3-gram Jaccard ≥ 0.72）**早已报出**这些配对（实测 jac 0.84–0.92），
但步骤 4 的删除动作**只消费「1. 真重复」段**（全文 SHA256）⇒ **报告了却无人处置**。
2026-11-02 周整清掉 90 条，11-03 又长出 28 组。

### 1.3 判据

**同 `source_file` + 同 `section 主标题` + 剥壳正文 md5 相同**。

- 剥壳（`_bare`）：剥头部面包屑 + **去尾部 `---`** + 折叠全部空白
  - 面包屑正则：`^\[(?:[^\[\]]|\[[^\]]*\]){0,200}\]\s*`（与 `ops/ingest-daily-logs.py` 的 `BREADCRUMB_RE` 同口径）
  - 🔴 尾部 `---`（11-09 补）：v3 分块器写入时本已剔除、legacy 没剔 ⇒ 同一段正文在库里差 3 字符（实证 `e0eb7468` bare=644 / `775fb01a` bare=647，差异恰为文末 `---`）。不补这条，同节同文的 legacy 副本永远判不出来。
- section 归一到**主标题**（`_sec_key`）：剥时间前缀 → 剥 `（续N）` → 取首个左括号前的主干 → **不做 40 字符截断**
  - 三处动态修饰都必剥：① 时间前缀 `09:02` / `09:02–09:40` / `09:0x`；② 续块 `（续2）`；③ 括号内运行编号 `（ext-skill-weekly-check）` vs `（… 第 10 次）`
  - 🔴 为何不逐个正则剥尾部括号：括号内形态太多（编号/耗时/口径），剥不干净会留残括号导致仍不等；**取主标题一次覆盖全部形态**
  - 🔴 为何不再 `[:40]`：截断会把「第 40 字符恰好落在差异位」的长节名放大成关键差异（11-09 事故的第二重成因，两节名前 38 字相同、第 39 字一个是 `）` 一个是空格）
- 🔴 **必须限定 section**：否则会误伤「不同节引用同一段话」的合法情形（见 1.3b）

### 1.3b 🔴 跨节同文不删（11-09 立）

同 `source_file`、剥壳正文相同、但 section 主标题**不同** ⇒ **不删**。

- **性质**：多为源文档在两个节各记了一次同一段（如「每日知识运营 #61」与「今日一览」都复述了同一份哨兵结果）。入库两次是**忠实反映源文档**，删掉会丢失「该段在两节都出现」的结构信息。
- **指纹**：两条 `chunk.span` 首尾相接（`[1370,1730]` / `[1730,2090]`），`chars` 相同、正文逐字节一致。
- **实证（2026-11-09 全库）**：剥壳同文共 **2 组**——1 组同节（`e0eb7468`/`775fb01a`，已删）、1 组异节（`2209616f`/`9ecb7a23`，保留）。原注释「39 组里 7 组属此类」是 10 月基线，11 月已收敛到 1 组。
- 🔴 **这就是 section 约束必须保留的原因**：去掉它，这一组会被误删。

### 1.3c 负例回归（2026-11-09 实跑，改 `_bare`/`_sec_key` 后必须复跑）

| 用例 | 输入 | 期望 | 实测 |
|---|---|---|---|
| T1 正例命中 | 存档取 4 条（2 组已知同文） | 新逻辑 2 组、旧逻辑 0 组 | ✅ 2 / 0 |
| T2 空输入守卫 | `rows=[]` | 返回 0 组且不崩 | ✅ |
| T3 全库零误伤 | 存档 7,460 条 | 仅命中上述 2 组，跨节组不得出现 | ✅ 2 组 |
| T4 真库复跑 | 当前库 | `EXECUTOR_DUPS=0` | ✅ 0 |

🔴 **T1 的「旧逻辑必须为 0」是改动有效性的证明**——新旧逻辑结果若相同则改动是 no-op。历史上有把 no-op 当修复上报的事故（见 CHANGELOG），故此处为硬门禁而非参考项。

### 1.4 处置规则

| 项 | 规则 |
|---|---|
| 保留 | **带 `chunk.span` 的 v3 版**（可溯源、可精确回定位）。反向保留会丢溯源能力 |
| 删除 | legacy 版。`weekly_scan.py` 已算好 `keep_id` / `drop_ids`，照用 |
| 前置 | 与步骤 2.0 同一硬门禁——**先存档（VERIFY=OK）再删**；删前 `~/projects/leafmem/ops/archive_and_purge.py` 归档（2026-12-19 B291 归位产品 ops/） |
| 判据 | `len(executor_dups) == 0`，必须写进周报 |

### 1.5 架构侧：统一写入口 > 兜底拦截

`13k1c` 已于 2026-11-03 改为调用 `~/projects/leafmem/ops/ingest-daily-logs.py` 的**瘦封装**，
共用 `~/.leafmem/daily-ingest-state.json` 一份 state。

🔴 **关键教训（我第一版方案错在这里）**：只加「库内正文指纹兜底」不够——兜底是**先到先得**，
先跑的 legacy 劣质版占位会挡住后跑的 v3 优质版，构成**质量倒挂**，比重复更严重（系统性丢弃溯源信息）。
业界幂等标准是「稳定 content hash + 在写入处约束」，**统一写入口优于兜底拦截**。

`db_fps` 兜底保留，但定位改为「防未知第三执行器」——历史上出现过「以为只有一个写入口」的判断失误。

### 1.6 门禁命令

```bash
python3 ~/.workbuddy/skills/leafmem-maintenance/scripts/weekly_scan.py --json 2>/dev/null \
  | python3 -c "import json,sys; d=json.load(sys.stdin); e=d['executor_dups']; print('EXECUTOR_DUPS=%d'%len(e)); [print('  keep=%s drop=%s'%(g['keep_id'][:8], ','.join(x[:8] for x in g['drop_ids']))) for g in e[:10]]"
```

判读：`EXECUTOR_DUPS=0` → 通过。`>0` → 按 `keep_id`/`drop_ids` 处置后复跑须＝0。

🔴 **判据只管 0，不看降幅**：单看数字下降不算修好，须说明来源（历史残留清完 / 又冒出第三个执行器）。
若归零后下周又长出来，查绕过共享 state 的写入口：

```bash
grep -rn "v1/memories/batch" ~/ --include=*.py
```

---

## 2. 4c 非标准 kind 门禁

### 2.1 允许清单（十种）

`fact / preference / decision / identity / experience / lesson / note / principle / goal / thought`

- **口径来源＝代码真值，不是某版注入文案**：`MemoryKind`（`src/core/types.ts:11-21`）列出 `fact/preference/decision/identity/experience/lesson/note` 七种＋`(string & {})`；`identity` 由 `profile` 通道消费。
- 🔴 **2026-11-29 订正**：原清单只写六种（缺 `fact`、`identity`），与代码脱节的后果＝**把系统自己产出的合法 kind 判成异常**——`src/runtime/runtime.ts:335` 对「记住…」类显式记忆固定写 `kind:"fact"`，`test/platform-service.test.ts:404` 断言该行为；照旧清单跑，每写一条显式记忆就多一条假阳性，周整每轮都要做无谓归并。**判据必须对齐「代码会产出什么」，不得照抄某次注入文案的措辞**（同族教训＝长条目基线硬编码 ID 快照，见 `leafmem-obs-daily` 判据）。
- 🔴 **2026-11-30 扩为十种（`goal`／`thought`）**：由 purpose 主动性引擎（`src/core/purpose-manager.ts`，2026-11-29 上线 `33eb7b2`）写入，是**目标／思路池的状态存储**而非记忆内容，`metadata.goalId`／`thoughtId` 为主键、`dedupe:false` 显式写入。`kind` 对它是**隔离维度**不是内容标签——改成 `note`/`lesson` 会让 `saveGoal`／`findThoughtRecord` 的 `list+kind` 过滤找不回该项，目标池静默丢失。同样**不得按同文重复删除**：同一段文字可被提炼成不同 domain 的目标（11-30 实测 4 对，`goalId` 各不相同，如 verify/learn、fix/create），thought→goal 晋升保留同文属设计。`weekly_scan.py` 已把它们从 `exact_dups` 分离到 `purpose_same_text` 段（只观察不处置），负例注入验证非 purpose 同文仍能检出。

### 2.2 为什么不是「整洁问题」而是「通路问题」

`kind` 直接决定该条走哪条数据通路：

| 通路 | 只读哪些 kind | 源码位置 |
|---|---|---|
| `reflect`（原则蒸馏） | `lesson` / `decision` / `note` | `src/core/memory.ts:708` |
| `profile`（画像刷新） | `preference` / `identity` | `src/core/memory.ts:891` |
| 召回加权 | `principle` 享固定 boost | `src/core/memory.ts:1034` |

⇒ 写错 kind ＝ 该条**永远进不了对应通道** ＝ **内容静默失效**。

`MemoryKind` 的类型定义是 `... | (string & {})`（`src/core/types.ts:11`），
即**类型层不拦任何字符串**，所以只能靠门禁断言兜住。

### 2.3 门禁命令

```bash
sqlite3 ~/.leafmem/memory.sqlite \
  "SELECT COUNT(*) FROM memory_items WHERE kind NOT IN ('fact','preference','decision','identity','experience','lesson','note','principle');"
```

必须＝0。

### 2.4 归并映射（按语义，不按字面）

| 原 kind 语义 | 归并为 | 例 |
|---|---|---|
| 实证后的裁定／改变工作对象的结论 | `decision` | 10-30 两条 S9 因子结论写成 `finding` → `decision` |
| 可执行规则／踩坑后的行为约束 | `lesson` | process_trap / tool_trap / procedural |
| 事实陈述／知识记录 | `note` | domain_finding / workflow（`fact` 已是合法 kind，**不再归并**） |
| 长期不变的原则 | `principle` | 铁律类 |

处置走 `leafmem-cli update <id> --kind <k>`：改前备份、改后回读核 `importance`／`confidence`／字数／`tags` 未变。

---

## 3. 来源事故记录

**2026-11-03（哨兵 `leafmem-obs-daily` 转交遗留项，交互会话按方法论处置）**

- **10-30**：两条 S9 多因子实证结论写入时 kind 用了 `finding`（清单外）。因类型层不拦、也无门禁断言，静默入库。
- **10-31 / 11-02 / 11-03**：连续 3 个周整周期未处置（周整既无 kind 断言，也不知道 `finding` 有问题）。
- **11-03 哨兵**：日报把 `finding` 计数为观察项，转交交互会话。
- **11-03 交互会话**：Step0 读源码发现通路问题（升级严重性）→ 归并为 `decision` → 补两道门禁。

同批还发现：周整清了 90 条重复后次日又长出 28 组，根因是 4b 所述「报告了却无人处置」。

---

## 4. 复现与回归

### 4.1 负例注入（判据非恒真的证明）

`scan_executor_dups` 必须能被故意造的坏数据触发，且不被合法数据误触发：

| 用例 | 输入 | 期望 |
|---|---|---|
| A 同节同文 | 同 file + 同 section + 同正文（一 v3 一 legacy） | **检出 1 组**，keep＝v3 |
| B 异节同文 | 同 file + **不同 section** + 同正文 | 0（防误伤合法引用） |
| C 同节异文 | 同 file + 同 section + **不同正文** | 0 |
| D 非 daily | 无 `source_file` 的条目 | 0（不参与判据） |
| E 空输入 | `[]` | 0 |

实测 2026-11-03：A=1、B=0、C=0、D=0、E=0，5/5 全过。

### 4.2 回归测试

```bash
cd ~/projects/leafmem
python3 ops/test_ingest_cross_root.py    # T1-T7
python3 ops/test_ingest_failure_retry.py # T1-T3
```

两者须全绿。改动 `ops/ingest-daily-logs.py` 或 `weekly_scan.py` 后必跑。
---

## §4d 覆盖走样残留（2026-11-16 立，事故驱动）

### 判据

记录同时满足：① metadata 有 `source_file` 与 `section`（分块回流）；② 正文以 `[YYYY-MM-DD·` 开头；③ 该日期 ≠ `doc_date`（缺则取 `source_file` 文件名日期）。命中数须为 **0**。

### 根因链（已闭环）

1. `core/memory.ts` 的 `remember()` 在 `dedupeThreshold`（默认 0.85）以上**合并进既有记录**：替换 `content`、保留 `createdAt`/`ingested_at`、`tags` 并集、写 `markerHistory`。
2. 日志分块天然同模板：「📌 今日一览」「（文件头）」「今日执行摘要」跨日相似度 >0.85。
3. 调用方漏传 `dedupe:false`（v3 分块器已传，旧导入器未传）→ 后一日内容并进前一日记录。
4. 结果：**无报错、无告警、FTS 一致、条数正常**，只有「正文自称日期 vs 溯源日期」比对可见。
5. 实证：2026-10-21 旧导入器批量回填一次产生 77 条；10-21～11-03 窗口累计 82 条；legacy 写入于 11-03 后停止（日期分布为证），所以「每周仍复发」的旧结论属**归因错误**——是存量残留，不是活着的写入者。

### 增量拦截（汇聚点，不靠调用方自觉）

`src/core/memory.ts` → `looksStructuralChunk(metadata)`：命中 `metadata.chunk` / `metadata.schema` / (`source_file` 且 `section`) 任一条 ⇒ 跳过模糊合并。位置在 `remember()` 的去重门内，**所有通道（CLI/MCP/HTTP 单条/batch）共用**，属于必经汇聚点。
回归：`npm test`（341 例）；负例注入方法＝把 `!structuralChunk` 从条件里删掉，`structural chunks skip fuzzy merge` 必须变红，恢复后全绿。

### 存量处置（正文内容权威）

```
# 1) 修前存档
python3 scripts/archive_dump.py <备份路径>
# 2) PATCH 元数据（必须带 scope，否则 404；preserveUpdatedAt 防污染 recency）
PATCH /v1/memories/<id>?scope=agent:workbuddy  {"metadata":{...},"preserveUpdatedAt":true}
```

- `doc_date` 一律改为正文日期。
- `source_file`：能按磁盘包含核验就补正（样本要**先剥面包屑前缀** `^\[[^\]]*\]`，否则永远失配——面包屑是分块器加的，原文没有）；不能核验的按日期约定推定并写 `metadata_repaired.note='source_file_by_date_convention'` + `unverified_reason`。
- 删除仅限「存在配对正确孪生」的记录；无孪生禁删（会丢内容）。
- 回读三断言：内容 md5 不变 / `doc_date` 已生效 / `updatedAt` 未变。

### 读数字的坑（同批实证）

`weekly_scan.py --json` 的碎片簇字段是 `max_jac` 与 `is_fragment`。写成 `maxJac` 时 Python 取不到键、`dict.get(...,0)` 静默返回 0 ⇒ 报告里出现「真碎片簇 0 个」的**权威假阴性**，连续四周无人发现（真实值 28）。凡从 JSON 取判据字段，先打印 `list(d.keys())` 断言键存在，再取值。

## §4e 指令型偏好/决策残留（2026-12-07，B-261207-02）

### 根因与修复（写入端，已落地）

- 根因：`runtime.ts` preference 线索正则含裸词「请用」，任何祈使指令（请用 tools.schedule_create…/实测任务/隔离验收）命中即存 preference。11-30 清 4 条、12-07 清 7+1 条（fdaa9f74 在周检后 5 小时写入＝活缺陷）。
- 修复：`src/system/sanitize.ts` 导出 `isOperationalInstruction`（v8 强/弱分层：强信号＝API 调用形态/测试脚手架/任务参数任意长度拦；弱信号＝工具名提及/祈使调用/一次性语境仅 ≤200 字符且无持续语境词拦）。落点＝`runtime.captureTurn` 存储循环单点（覆盖 service 预置 proposals/adapters/未来 LLM 全路径），仅 `source=turn_inference ∧ kind∈{preference,decision}`。
- **不在 memory_write 加守卫**：Stop-drive 是宿主语义提炼通道（不同根因），加正则会误拦合法提炼（manual decision 含 rrule=/mcp__ 属正常）。
- explicit_remember（记住：…）豁免＝显式声明即升层机制。

### 哨兵判据（1d 段，独立宽判据）

🔴 不用守卫同一套正则做哨兵（评审实证：判据放行的哨兵照样放行＝兜底空转）。1d **全量列出** source=turn_inference 的 preference/decision 供人工复核，附强信号高优先标记。复核裁定：指令/测试形态→删或降 note；真偏好保留；团队过程裁定/自动化转录→降 note。

### 存量处置先例（2026-12-07）

- preference 删 5（备份 polluted-preference-5-before-purge-20261207.json）；decision 12 条剥壳/降 note（备份 turn-inference-decision-12-before-20261207.json）；teammate-message 剥标签保正文（实质裁定史不丢）。
- 改 kind 必核：recallCount/tags/meta 未变＋FTS kind 同步（JOIN m.kind!=f.kind 计数=0）。

### 排错表

| 症状 | 第一动作 |
|---|---|
| 用户报告「说过以后都用 X 怎么忘了」 | 拿原句跑 isOperationalInstruction 查误拦；恢复通道＝「记住：…」 |
| 1d 段出现 strong_hit=True | 逐条全文核→指令形态删/降 note（先备份） |
| 1d 段待复核项 | 人工裁定真偏好保留（当前 4 条已裁定：5d1965ab/981ef338/3034884c/6a1bd385） |
| 守卫改判据后 | 必跑 test/operational-instruction-guard.test.ts（正负例 fixture 内联固化）＋负例注入（短路守卫→4 测试变红） |
| 守卫「已修」但 1d 又冒出指令流水 | 按 §4e-v9 三个漏点逐个实测（`^请用` 锚点／DTSTART 未列强信号／>200 字短路弱信号），禁只看 strong_hit=False 就判「非指令形态」 |

### §4e-v9 守卫二次缺陷（2026-12-14，同族第 3 次）

- **实证**：12-08/12-09 4 条 `schedule_edit` 运行流水（"…预计完成09:57。请用schedule_edit把…（DTSTART;TZID=…），prompt不变"）以 kind=preference、source=turn_inference 入库，v8 守卫 4/4 漏放（`isOperationalInstruction` 实测 false）。
- **三个漏点（缺一都会漏，修一处不够）**：①`OP_SCHEDULE_IMPERATIVE` 写成 `^请用…` **锚定行首**——正文中间的「请用 schedule_edit」永不命中；②`OP_TASK_PARAMS` 未含 `DTSTART\s*[;:]`（iCalendar 调度参数，真偏好不会带）；③弱信号在 `text.length > 200` 时**整体短路**，长跑批流水天然超 200 字。
- **修法**：命令式允许句界前缀 `(?:^|[。；;，,：:\n])`（仍属弱信号，`以后/默认` 语境照样放行）；DTSTART 升级为强信号（任意长度拦，覆盖长流水）。
- **生效链（缺一＝没修）**：改 `src/system/sanitize.ts` → `npm run build`（tsc 产 `dist/`）→ `launchctl kickstart -k gui/$(id -u)/com.leafmem.agent` 重启写入端 → 用 **dist** 复测同一批样本（本轮 dist 复测 4/4 拦、2/2 真偏好放行）。只改 src 不重建不重启，跑批仍按旧 dist 放行。
- **回归基线**：`test/operational-instruction-guard.test.ts` 12/12（新增 4 条真实污染 fixture ＋ 1 条 durable 负例）；改前同 fixture 4 条全 false＝fixture 有分辨力非 no-op。
- **存量处置**：删 5 条（4 条 schedule 流水 ＋ 1 条 93 字截断垃圾 fcb686fd），走 govern(delete) 且删前存档；复扫 1d 仅余 4 条已裁定真偏好。

### 验收基线（2026-12-07）

npm test 480/480；V5 隔离实例（serve --config 临时库，key 须 mm_ 前缀 ≥20 字符）四注入；生产活体重放 stored=0；三源 9,683。
