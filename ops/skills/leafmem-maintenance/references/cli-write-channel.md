# LeafMem 写入通道与 task_append 细则（步骤 1 的执行手册）

> 🔴 **何时读**：需要用 `leafmem-cli` 写入记忆、登记/关闭任务上下文，或 recall/MCP 异常时读本文件。
> **不读的后果**：可能用 `remember` 覆盖既有条目（破坏性），或用错 task 子命令导致任务状态没落库。
> 只做「健康检查 + 只读观测」时不必读。

## 目录
- [1. 主通道与子命令](#1-主通道与子命令)
- [2. task_append：HTTP 面没有的路由](#2-task_appendhttp-面没有的路由)
- [3. 🔴 禁止用 --help 试探子命令](#3-️-禁止用---help-试探子命令)
- [4. CLI-first 降级链（MCP 不可用时）](#4-cli-first-降级链mcp-不可用时)（含 4b 运行期「不可用」判定三类分流 / 4c 维护节奏与降级）
- [5. recall 返回结构契约（P0）](#5-recall-返回结构契约p0)
- [6. remember 覆盖事故全记录（P0）](#6-remember-覆盖事故全记录p0)
- [7. CLI 通道：长文本引号陷阱](#7-cli-通道长文本引号陷阱2026-09-06-实测修复-数据损坏级)

## 1. 主通道与子命令

- **主通道**：`bash ~/.leafmem/leafmem-cli.sh`（HTTP 通道，launchd 守护）
- **子命令**：`remember` / `update` / `delete` / `get` / `list` / `stats` / `scopes` / task-detail / `task-append`
- **缺口关闭说明（2026-09-15 补齐）**：以上即补齐后的完整写入通道。

## 2. task_append：HTTP 面没有的路由

🔴 HTTP 服务**无 task_append 路由** —— 任务登记与关闭必须用子命令：

```bash
bash ~/.leafmem/leafmem-cli.sh task-append <taskId> <content> [rollingSummary] [status] [title] [role]
```

- 底层由 `~/.leafmem/leafmem-mcp-write.mjs` 按 `mcp.json` 的 leafmem 服务配置**原样拉起 MCP 做 stdio 握手**（不复制密钥）。
- **创建即关闭时须同传 rollingSummary**，且写成**闭环版表述**（清除「待办」类措辞；尾项未回写的如实标注「按主流程完成闭环归档」）。
- `task-detail` 已修 URL 编码，**含中文/冒号的 taskId 方可正常回读**。

## 3. 🔴 禁止用 --help 试探子命令

🔴 **本 CLI 无参数自省能力**：`remember --help` 会把 `--help` 当【内容】**真实写库**。

- **实证（2026-09-25）**：误建一条 `content="--help"` 的 note，已 delete。
- **正确做法**：查用法**读脚本 1–50 行注释**。
- 该误写入路径已于 2026-09-25 就地加固：`remember` 的 CONTENT 呈标志形态即拦截 `exit 2`（含空格的短横开头如 Markdown 项目符号不拦），回归四例 + 正向对照已过。

## 4. CLI-first 降级链（MCP 不可用时）

1. 首选 `bash ~/.leafmem/leafmem-cli.sh recall "..."`（HTTP 通道，launchd 守护）。
2. **自动化会话 `mcp__leafmem__*` 恒 absent 属预期**，不是故障信号。
3. CLI 也不可达 → 查 `launchctl list | grep leafmem`。
4. 最后降级 `conversation_search`。
5. **召回失败仍不阻塞后续动作，但删除类动作必须更保守。**

### 4b. 🔴 运行期「不可用」判定（禁跳步；2026-11-25 从 SOUL 迁入，判据逐字保留）

**先分类错误，再决定是不是「服务不可用」**——三类的处置完全不同，混判会导致误降级或无谓重试：

| 错误形态 | 判定 | 处置（禁跳步） |
|---|---|---|
| `fetch failed` / `502` / `timeout` / `ENETDOWN` | **真不可用** | **等 60s 重试，共 3 次** → 仍失败降级 `conversation_search`／`~/.leafmem/mirror/` → 记当日日志 → 🔴 **恢复后必须补写 durable**（降级期间的结论不补写＝永久丢失） |
| `must be array` / `Expected object` | **参数序列化问题，不是服务故障** | 自查参数类型（`tags` 用数组语法、`importance`/`confidence` 传数字）；禁据此判服务down、禁重试 |
| ToolSearch 查不到 `mcp__leafmem__*` | **正常现象**（deferred 索引在自动化会话寻址失效） | 严禁据此判「不可用」；直接走 CLI。护栏脚本 `~/WorkBuddy/scripts/check_mcp_defer_loading.sh` |

- 🔴 **「恢复后补写 durable」是动作对象明确的硬要求**，不是「记一下」——降级期间产生的结论/教训必须在服务恢复后用 `remember`/`update` 落库。
- **CLI 引号陷阱**：`~/.leafmem/leafmem-cli.sh` 的参数转发须为 `${@+"$@"}`，**本地与上游模板两处都改**（升级会被 `installLeafmemCli()` 覆盖）；写完回读校验。

### 4c. 维护节奏与降级（2026-11-25 从 SOUL 迁入，判据逐字保留）

| 项 | 判据/动作 |
|---|---|
| 深度整理节奏 | **每周一 04:00**（自动化 `leafmem-canary-weekly`，**以 rrule 为准**；SOUL 旧记 03:55 已废，DB 回读 next_run 2026-11-30 04:00） |
| MCP 超时 | **5s** 无响应 → 降级 `conversation_search` |
| 向量模型 | **BGE-M3 不可用 → hash 降级**（不阻断召回，但相似度口径变化须在报告标注） |
| console Sync | **＝安全导入，不覆盖 SOUL/USER/MEMORY**（身份文件只能由人/宿主写） |
| 写记忆模板 | `outputs/项目/leafmem-productization/references/hindsight/research/memory-writing-standard.md` |

**四条动作阈值**（SKILL.md MUST 保留一行版，此处为完整版）：① recall 降噪——同主题先 `update` 不新建 ② **同一坑踩 ≥2 次即升 importance**（outcome salience 加权，与时间无关）③ `commit` 返 `maintenanceRequest` **立即** `memory_organize(action=apply)` ④ **单回合 tool calls ≥8 就写当日日志**（防上下文压缩丢过程）。

## 5. recall 返回结构契约（P0）

🔴 **两次踩坑，必须照抄**：返回顶层 keys =
`query / hits / injectedContext / dynamicContext / navigationContext / evidence / layers / stableContext`。

- **记忆条目在 `hits[].record`**（`record` 内含 `id/kind/content/summary/tags/scope/createdAt/importance/confidence`）。
- ❌ **禁用口径**：`d.get('memories') or d.get('results') or d.get('items')` —— 这三个键**都不存在**，会静默落空并打印「命中 0」。
- 🔴 **后果等级 = 破坏性**：2026-09-24 实证，因误读为「无同主题记忆」而执行 `remember`，服务端按同构语义 **UPDATE 覆盖了既有 principle `9c2cd747` 的 4,499 字符六代谱系**（连带覆盖 summary/tags/kind/importance）。**「查过了」不等于「查对了」——读通道口径错会直接驱动一次破坏性写入。**
- ✅ **自检动作**：解析 recall 结果时**先打印 `list(d.keys())` 并断言含 `hits`**；命中数为 0 时按「空结果三查」判定（见 weknora-rag v3.7.2）——**stderr 是否为空 / 判据能否命中已知正例 / key 口径是否与数据一致**，三查未过**不得**判为「无相关记忆」。
- 🔴 **读通道口径按 action 分辨（2026-12-19 第三次同族事故后补）**：`recall`＝`hits[].record`；**`get`＝顶层直接就是 record**（keys=`id/scope/kind/content/...`，**无 `record` 包装键**）。对 get 结果写 `d.get('record',{})` 会静默取空 dict ⇒ 追加型 update 的 old=''⇒ **以新增段覆盖全文**（12-19 实证：d4fc9d7a 1161→349 字符，靠会话内原文手工拼接恢复）。**机械防线：追加型 update 取 old 后必先 `assert len(old)>0`（或＞已知下界），空原文禁 update**；写后回读须断言旧文分段探针仍在，不能只看新段在位。

## 6. remember 覆盖事故全记录（P0）

🔴 `remember` 是**「写入即可能覆盖」的非幂等操作**，危险性与 `rm` / SQL `UPDATE` 同级（2026-09-07 首次实证，09-24 第二次重犯且覆盖范围更广）。

- ① **触发条件**：服务端对**同 kind + 同 tags + 同模板**的高相似内容执行「更新最相似既有条目」语义 —— **逐日/周期性观测类记录（模板高度同构）是高危场景**；**与「我认为主题不同」的主观判断无关**。
- ② **覆盖范围（09-24 实证升级）**：不只 `content`，**`summary` / `tags` / `kind` / `importance` / `confidence` 全部被本次调用的入参覆盖**（tags 为并集，但其余为替换）⇒ 既有条目若原本元数据更精确（如 kind=principle、importance 0.9），会**静默降级**为本次参数值。
- ③ **硬上限**：单条 `content` **6000 字符**，超限报 `memory content too long: N chars (max 6000)`；长谱系条目接近上限时应**拆分为原子条目 + 互相引用 id**，不要继续追加。
- ④ **第三次重犯与 core 层机械化（2026-11-14，lesson `77f0f740`）**：raw 自动化任务每晚同模板摘要 `remember`，连续多晚静默覆盖 11-06（`f8ac5aec`）～11-09 的条目未被发现；直到 11-14 写后 `get` 见 `createdAt` 早于今日才暴露。**元教训一：纪律写在文档/SOUL/prompt 里 ≠ 会被执行**——文档纪律存在已久仍连犯三次。**元教训二：防线加在哪一层，决定了它覆盖几条通道**——最初只在 CLI 壳层（`~/.leafmem/leafmem-cli.sh`）加 `createdAt` 判据，但 **MCP `memory_write` 不经过 CLI**（直连 `dist/bin/leafmem-mcp.js`），CLI 层判据对 MCP 通道完全失效。
  **根治＝下沉到最内层 `src/core/memory.ts` 的 `remember()`**：MCP / HTTP（CLI）/ batch / 摄入脚本**四条写入通道都汇聚到 core remember()**（同 §B2 enrichment 的放置原则，见 memory.ts 内注释）。在四个合并分支（evaluator 的 ignore/update/contradict ＋ legacy threshold-dedupe）写回前统一调 `markMergedOver()`：给被合并记录打 `metadata.mergedOver`（`at`/`mode`/`incomingKind`/`incomingSource`）并向 stderr 打 `OVERWRITE WARNING`。`mergedOver` 随响应返回，**任何客户端（含 MCP）都能机械判定「新建 vs 合并」**；且它能捕获「同一天内覆盖今日新建条目」这种 `createdAt` 启发式的盲区。
- ⑤ **分层防线（三层，缺一不可）**：**L0（权威）core 层 `metadata.mergedOver` + stderr 警告**——最内层、四通道全覆盖、确定性判据，是真正的防线；**L1 CLI 就近提示**——壳层解析响应，优先读 L0 的 `mergedOver`、回退 `createdAt` 早于今日，命中即向 stderr 打 `LEAFMEM_OVERWRITE_WARNING`（客户端就近可见，不改 stdout/退出码）；**L2 自动化 prompt 侧**「摘要必须输出 `[leafmem] id=<前8位> createdAt=<日期>` 行」＝产物侧可 grep 的汇报判据（M10，缺行＝漏核，raw 任务 prompt ①b 已固化）；**L3 本技能五条写入纪律（a-e）**。恢复流程：先从 `~/.workbuddy/memory/<被覆盖日期>.md` 重建原文 `update` 回填（`createdAt` 不变、不重生），再把新内容**带 `--no-dedupe` 另立**（见⑥）。
- ⑥ **第四次重犯与「必须新建」开关（2026-11-25，`77f0f740` 第4例追加）**：当日全库 3 起 threshold-dedupe 覆盖（尾巴巡检 9 点/16 点档＋B89 教训条）。B89 起最重：10-25 公司画像吸收批 4,783 字符被 239 字符顶掉（summary/tags/importance 一并降级）；复盘从 11-24 治理备份恢复原文后**带日期锚＋差异化 tags 重写仍再次命中同条**——实证 **dedupe 相似度只比 content embedding，tags/日期锚/summary 不参与判分**，⑤ 的预防手段对高相似骨架仍会漏。**根治＝CLI `remember --no-dedupe`**（透传 HTTP `dedupe:false`，`routes-memory.ts:133` 单条路径已支持，core `input.dedupe !== false` 分支跳过模糊合并必新建）；本地 `~/.leafmem/leafmem-cli.sh` ＋ 上游 `projects/leafmem/ops/leafmem-cli.sh` **双写**（防 installLeafmemCli 升级回滚，同 §7 纪律）。正例（新建）/负例（同内容重写仍新建）/对照（不带开关命中合并＋警告）三验证过。**适用判据：跨日跑次／事故恢复后另立／同主题不同日期经验＝「必须新建」场景一律带开关，不赌措辞差异化**；写后 get 核 createdAt 仍必做（检测兜底），二者不可互替。另：当日扫描 21 个 remember 自动化通道 6 个 prompt 无写后核纪律（NO_GUARD），检测层有警告≠处置必发生——prompt 侧 L2 补齐登记 BACKLOG（B97）。

> 五条机械纪律（🔴 MUST）见 SKILL.md 步骤 1 正文，此处不重复。

## 7. CLI 通道：长文本引号陷阱（2026-09-06 实测修复，🔴 数据损坏级）

`~/.leafmem/leafmem-cli.sh` 曾有 4 处未加引号的 `${@:-}`（recall/remember/list/update 向 Python 传参），shell 词分割会拆碎 `--content "长文本 含空格"`，Python 只取首词 → **含空格长文本静默截断，无报错**。

- 修法＝`${@+"$@"}`（保引号语义 + 兼容 bash 3.2 + `set -u`）
- 🔴 **两处都要改**：本地 `~/.leafmem/leafmem-cli.sh` ＋ 上游模板 `projects/leafmem/ops/leafmem-cli.sh`——`dist/agents/hooks.js` 的 `installLeafmemCli()` 每次升级会**无条件覆盖本地**，只改本地必被回滚
- CLI 写完**回读校验字段长度**；CLI 出问题可用 MCP 直连兜底（两通道互为备份）
- 🔴 **§7b 调用侧命令替换陷阱（2026-12-17 同日两踩）**：即使 CLI 转发已修，**调用命令行本身**含 `$(…)`/反引号仍会被外层 shell 先执行——①wb_wake 内嵌 py 用 `JSON.stringify` 包参（双引号不 escape `$`）致 `$(ctypes.sizeof(buf))` 被命令替换；②remember 正文含字面 `$(…)` 示例被吃成空＋stderr「command not found」。**根治＝凡向 shell 传含代码/示例的长文本，一律 python subprocess 数组传参（不经 shell 二次解析）或单引号 shq 转义（`'` → `'\''`）**；写后回读须核**关键片段在位**不只长度（本例长度正常但片段被吃）。
