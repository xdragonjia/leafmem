# 脚本与工具用法手册

> 🔴 **何时读**：需要知道某个脚本的完整参数、输出字段、退出码时读本文件。SKILL.md「参考文件」区只留一行职责摘要。
> 🔴 **全为只读脚本**（`archive_dump.py` 以 `file:...?mode=ro` 打开 sqlite），绝不写删；删除/整合动作一律经 MCP 在 SKILL.md 对应步骤执行。

## 目录
- [scripts/stale_task_sweep.py](#scriptsstale_task_sweeppy)
- [scripts/archive_dump.py](#scriptsarchive_dumppy)
- [scripts/weekly_scan.py](#scriptsweekly_scanpy)
- [scripts/leafmem_mcp_call.py](#scriptsleafmem_mcp_callpy)
- [ops/mirror-sync.js](#opsmirror-syncjs)
- [ops/observation.py](#opsobservationpy)
- [ops/entity-relink.mjs](#opsentity-relinkmjs)
- [ops/consolidation.js（历史·不可运行）](#opsconsolidationjs历史不可运行)

## scripts/stale_task_sweep.py

🔴 残留任务闭环清扫扫描器（2026-10-02 新增，只读、零 LLM 依赖）。

- **用法**：`python3 scripts/stale_task_sweep.py [--hours 24] [--json]`
- **输出**：超龄（默认 ≥24h，`--hours` 可调）未闭环任务 + 末条 entry 摘要 + 非法状态值检测（合法枚举 `active/paused/completed/archived`）。
- **退出码**：`0`=无残留 ｜ `2`=有残留需闭环 ｜ `1`=错误。
- **闭环动作不走本脚本**，由宿主判读后经 `leafmem-cli task-append` 执行。

## scripts/archive_dump.py

🔴 全量存档导出器（2026-10-05 新增，**步骤 3 强制检查点的标准实现**，只读 sqlite 绝不写入）。

- **用法**：`python3 scripts/archive_dump.py [输出路径]`
- **默认落点**：`~/WorkBuddy/backups/02mem/leafmem-archive/leafmem-archive-YYYYMMDD.json`
- **行为**：以 `file:...?mode=ro` 只读打开 `~/.leafmem/memory.sqlite`，导出 `scope=agent:workbuddy` 全量 `memory_items`（tags_json / metadata_json 两列自动解回为 tags / metadata 对象）并**回读校验**条数。
- **输出五项**：`ITEMS / ALL / FTS / SIZE / VERIFY`。**`VERIFY=OK` 才算存档可用。**

## scripts/weekly_scan.py

🔴 周维护量化扫描器（2026-09-21 新增，只读、零 LLM 依赖）。一次输出五类信号：

| 类别 | 内容 |
|---|---|
| ① 真重复 | 全文规范化 SHA256（技能 NEVER 规则禁用前缀聚类） |
| ② 碎片簇候选 | + **簇内 3-gram 凝聚度 maxJac**（仅 ≥0.55 判真碎片簇） |
| ③ 跨日近重复 | 3-gram 倒排索引，1800+ 条秒级（朴素 O(n^2) 全量集合交集会跑不动） |
| ④ 超长/畸形条目 | `content > 4000` 字符（`content == summary` 记号畸形体） |
| ⑤ 蒸馏候选 | 近 30 天 lesson 按 tag 聚类 ≥3 + 现有 principle 覆盖清单 + **supports 断链检查** |

- **用法**：`python3 scripts/weekly_scan.py [--json] [--days 30]`

## scripts/leafmem_mcp_call.py

🔴 MCP stdio 通道调用器（2026-09-14 新增）：用于调用 HTTP 面未暴露的 MCP 动作（`active_distill` / `organize` 类）。

- **用法**：`python3 scripts/leafmem_mcp_call.py <tool> '<args JSON>'`
- **例**：`python3 scripts/leafmem_mcp_call.py memory_organize '{"action":"decay","dryRun":false}'`
- 详细机制与鉴权见 `mcp-channels.md`。

## ops/mirror-sync.js

镜像同步脚本（步骤 9 标准实现）。

- **用法**：`node ~/projects/leafmem/ops/mirror-sync.js`（默认写 `~/.leafmem/mirror`，可 `--mirror-dir` 覆盖）。
- 🔴 **安装目录口径 = `~/projects/leafmem`**；旧文所记 `npm root -g/@xdragonjia/leafmem` 下**无 ops/ 与任何脚本**（2026-10-11 实测，按旧路径执行会报「脚本缺失」）。
- 🔴 2026-10-11 实测：该镜像**未被任何周期性任务覆盖**，本轮前已 6 天未刷新（2,069 vs 库内 2,171，差 102 条）—— 降级兜底会失真，需评估并入周维护常态化触发。

## ops/observation.py

周度观察采集脚本（零 LLM 依赖，约 20 项治理指标 + ALERT/WARN/INFO 判定）。

- **用法**：`python3 ~/projects/leafmem/ops/observation.py --mode weekly`
- **日志**：`~/.leafmem/observation/leafmem-observation-log.jsonl`（自动追加）
- **scope**：自动探测主 scope，环境变量 `LEAFMEM_SCOPE` 可覆盖。

🔴 **`profile_sections` 是子串计数口径，会比真值多算**（2026-10-05 实测：脚本报 28、治理接口解析真值 27）。根因＝`observation.py` 用 `content.count("## ")` 数分节，正文里任何 `## ` 字面示例（如「晶体来源文档规范」节内）都被计成额外一节。

> **引用画像分节数以治理接口 `/v1/governance?scope=agent:workbuddy` 解析出的 sections 数组长度为准**，脚本值只作环比趋势用；二者差 1–2 不算异常（差值突然变大才需查正文是否新插入了标题字面量）。

## ops/entity-relink.mjs

存量记忆补链（步骤 11 用）。

- **用法**：`node ~/projects/leafmem/ops/entity-relink.mjs --dry` 预估后再正式跑。
- 纯增量幂等三接口，**只加不删**；🔴 **跑前备份 `memory.sqlite`**。

## ops/consolidation.js（历史·不可运行）

⚠️ **历史脚本**，硬依赖已移除的 `DEEPSEEK_API_KEY`，**不可运行**；仅作存档参考。去重职责已由本技能步骤 4 承担。
## 短 id 反查完整 UUID（步骤 6 MUST 配套）

🔴 `supports` 必须存【完整 36 位 UUID】，禁 8 位短前缀——观察脚本按完整 id 校验，短 id 全部失配 → `principle_supports_missing` 报 ALERT（2026-09-07 实测：3 条 principle 写短 id 致 12 个 supports 指向不存在）。

反查方式（任选）：

```bash
# ① 从存档 JSON 取
python3 -c "import json;d=json.load(open('$HOME/WorkBuddy/backups/02mem/leafmem-archive/leafmem-archive-YYYYMMDD.json'));[print(x['id']) for x in d['items'] if x['id'].startswith('<8位>')]"

# ② 直接查库
sqlite3 ~/.leafmem/memory.sqlite "SELECT id FROM memory_items WHERE id LIKE '<8位>%'"
```

🔴 `get` / `update` / `delete` 只认完整 UUID，传短 id 报 `Memory not found`——**勿误判为条目已删**。

🔴 修 supports 时须用**全量 metadata**（PATCH 是替换语义，只传 supports 会丢掉 `reflectedAt`/`reflectTag`/`lastRefreshedAt`/`projectId`）。改完复验 `supports_missing=0`。

## 🔴 FTS 一致性判据必须用业务 id，禁用 rowid（2026-11-23 实测）

`memory_items_fts` 是**独立 FTS5 虚拟表**（`CREATE VIRTUAL TABLE ... USING fts5(id UNINDEXED, kind, content, summary, tags, scope)`），其 rowid 自成一套（实测 mi rowid 102–12147、fts rowid 109–42222，交集仅 390）。

错误判据（会产出假警报）：`SELECT COUNT(*) FROM memory_items_fts WHERE rowid NOT IN (SELECT rowid FROM memory_items)` → 实测 **7800**，纯属判据形态错。

正确判据：

```sql
SELECT COUNT(*) FROM memory_items_fts WHERE id NOT IN (SELECT id FROM memory_items);   -- FTS 孤儿，须 0
SELECT COUNT(*) FROM memory_items WHERE id NOT IN (SELECT id FROM memory_items_fts);   -- 主表缺 FTS 索引，须 0
SELECT (SELECT COUNT(*) FROM memory_items) = (SELECT COUNT(*) FROM memory_items_fts);  -- 行数相等
```

2026-11-23 周检按 id 口径复算：`fts_orphan_by_id=0`、`mi_missing_in_fts=0`、两侧 8190 一致。


## ops/ 维护活体（2026-12-19 B291 归位，原 leafmem-productization/scripts/）

🔴 以下工具属产品 ops/ 层（跨项目活体，周检 DB prompt＋0400 编排消费），非本技能 scripts/；用法摘要在此，完整判据在脚本内。

| 工具 | 职责 | 消费方 |
|---|---|---|
| `ops/collect_canary_data.py` | 周检一次性采集（环境+库统计+FTS+observation+hygiene 合一，1 次调用防 80 次阈值） | leafmem-canary-weekly 步骤1 |
| `ops/memory_hygiene_check.py` | 存放卫生守卫（superseded 累计/悬空指针/FTS 孤儿/归档缺失/quick_check），结果落 `ops/runs/hygiene-check.json`；exit 0 静默/1 推送 | 周检卫生守卫段＋collect_canary 内置 |
| `ops/archive_and_purge.py` | 删除前强制归档（JSON.gz 全字段+sha256）＋三道前置门禁；结果落 `ops/runs/e5-purge-result.json`；删除须小龙确认 | 周检/step4bc 删除通道 |
| `ops/restore_archive.py` | 归档回滚通道（`<archive.json.gz> [--apply]`，默认清失效标记） | archive_and_purge 配套 |
| `ops/persona_convergence_gate.py` | 人格容量闸（growth≤40/belief 证据链/tentative 停滞>7天告警） | automation-0400 Phase4.8 ① |
| `ops/memory_exam.py`（＋`memory_exam_v1.json` fixture 同目录） | 记忆考纲基线（DQA 8 题＋SMR 3 题，recall vs 朴素对照） | automation-0400 Phase4.8 ② |
| `ops/belief_evidence_relay.py` | R3 信念递送（真实任务回执递给待验证判断，读 mission checkpoints/BACKLOG） | automation-0400 Phase4.8 ⑤ |
| `ops/persona_cluster_map_v2.json` | R2 收敛聚类映射现势版（v1 已归 runs/legacy-scripts-20261022/） | 人工收敛回路参照 |
| `ops/phase13-screen.mjs` | Phase13 候选筛选器（golden 沉淀版＝ops/phase13-golden.mjs） | 存量简洁改造复跑 |
