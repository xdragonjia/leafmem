### 步骤 12：报告与留痕

每周固定推送周报（含观察结论）；无整理动作且观察全绿时可简化为仅日志

- **分支**：
  - 若有删除/整合/蒸馏动作，或周度观察出现需关注/需行动项 → 通过宿主可用的消息渠道发送周报：规模变化/真重复删除数/碎片整合数/新 principle 数/画像 section 数/decay 降权数 + 本周观察结论与关键环比（memories/principle/recall/profile/一致性）
  - 否则 → 仅写宿主当日记忆日志，不推送

- **产物落点**：🔴 写 `outputs/` 前必读 `~/WorkBuddy/outputs/CLASSIFICATION_RULES.md`；周报落 `outputs/报告/leafmem-weekly-report-{YYYYMMDD}.md`（禁 outputs 根目录与 leafmem-productization/runs/observation/）。全绿且无动作→不落盘。

**备注**：推送渠道由宿主环境决定；无配置渠道时退化为仅日志，不报错

## `<constraints>` 纪律

**NEVER**：

- NEVER 直写 ~/.leafmem/memory.sqlite — 因为 sqlite 直写会写坏 id/created_at 导致前端不可见；替代做法是全部走 MCP memory_write/memory_govern
- NEVER 删除前不存档 — 因为误删无回滚锚点；替代做法是步骤 3 强制全量导出
- NEVER 用前缀聚类判重复 — 因为同头部不同内容会误删；替代做法是全文规范化 SHA256
- NEVER 删 preference/含路径/触发词类记忆的核心内容 — 因为这三类是用户画像与检索入口的基石（三不碰）
- NEVER 让 LLM 做算术或推导 — 因为蒸馏只忠实转录，数字合并会产生幻觉（NO COMPUTATION 铁律）
- NEVER 在有疑虑时删除 — 因为宁可保守不可误删；替代做法是保留并在报告中标注待人工复核

**MUST**：

- MUST 先 recall 历史维护教训再动手
- MUST 删除走 MCP 且写入成功后才删原条
- MUST 整合产物用标准模板：# 一句话结论 + 场景/内容/动作/来源
- MUST scope 铁律：默认 agent:workbuddy，write 不传 scopeType/scopeId
- MUST 🔴 **维护动作四阈值**：recall 降噪（同主题先 update）／**同一坑 ≥2 次即升 importance**／`commit` 返 `maintenanceRequest` **立即** apply／**单回合 tool calls ≥8 写当日日志**。节奏与降级（周一 04:00 整理／MCP 超时 5s／BGE-M3→hash／console Sync 不覆盖身份文件／写记忆模板）→ `references/cli-write-channel.md` §4c

**SHOULD**：

- SHOULD 整合遵守九规则：UPDATE 优先于 CREATE、一条一侧面、按实体匹配、状态变更带日期、CASCADE 级联、解析模糊指代、PRESERVE HISTORY、NO COMPUTATION、异题分离

## 示例（examples）

**📖 按需读** `references/examples.md` —— 碎片整合正例、前缀聚类误删反例。执行只需记一句：**先存档 → 写入成功 → 再删原条**。

## `<error_handling>` 异常处理

**failure_criteria 失败判据**：

- MCP 连续不可用（recall/write 均失败）
- 存档文件行数与库内条数不一致
- 整合验证 recall score < 0.6

**fallback_strategy 降级策略**：

- **MCP 不可用**（🔴 先按 `references/cli-write-channel.md` §4b 分类错误，`must be array`/ToolSearch 查不到**不算不可用**）：① **等 60s 重试，共 3 次**；② 仍失败先走 CLI-first 降级链（CLI → `launchctl list` → `conversation_search`／`~/.leafmem/mirror/`），只执行只读步骤（健康检查/检测报告），删除/整合全部跳过并在报告标注；③ 记当日日志，🔴 **服务恢复后必须补写降级期间产生的 durable**（不补写＝永久丢失）
- **存档不一致**：① 重新导出一次；② 仍不一致则中止全部删除类步骤，只留健康检查报告
- **超时（>10 分钟）**：① 把剩余碎片簇截断到前 10 簇，其余留到下周

## `<output_format>` 输出格式

- **类型**：message
- **路径**：飞书小虾群（有动作时）+ ~/.workbuddy/memory/ 当日日志（总是）
- **格式**：规模变化/真重复删除数/碎片整合数/新 principle 数/画像 section 数/decay 降权数

## 检查点（checkpoints）

- **启用**：true
- **备注**：步骤 3 存档为强制检查点（🔴 STOP）；中断恢复时从最近完成的步骤续跑，删除类步骤前重新确认存档新鲜

## console 设计（2026-11-15）

改 console 界面前必读 `references/console-design-notes.md`。

## 参考文件（references）

**📖 按需读** `references/scripts-usage.md` —— 各脚本的**完整参数、输出字段、退出码、判读陷阱**（正文只留「何时用」）：

| 文件 | 职责（细节读文件） | 步骤 |
|---|---|---|
| `references/cli-write-channel.md` | 写入通道／CLI 降级链／recall 契约／remember 覆盖事故 | 1 |
| `references/step5b-long-entry-split.md` | 长条目拆分执行序列＋判定表＋基线 | 5b |
| `references/step10b-dreaming.md` | dreaming 裁决细则＋边界＋首跑实证 | 10b |
| `references/mcp-channels.md` | 自动化 MCP 通道／鉴权／scope 空快照 | 7、8 |
| `references/examples.md` | 整合正例／前缀聚类反例 | 5 |
| `references/step4bc-dedup-and-kind-gates.md` | 4b/4c 根因链＋执行器对照＋门禁命令＋负例 5 例 | 4b、4c |
| `references/scripts-usage.md` | 脚本参数、输出字段、退出码、判读陷阱 | 2b、3、4、5、9、10、11 |
| `scripts/stale_task_sweep.py` | 残留任务扫描（只读；exit 2＝有超龄/非法状态） | 2b |
| `scripts/archive_dump.py` | 全量存档导出（步骤 3 检查点实现） | 3 |
| `scripts/weekly_scan.py` | 周维护量化扫描（六类信号，含 1b 双执行器同文，只读） | 4、5、5b |
| `scripts/dreaming_check.py` | dreaming 漂移候选生成（只读抽样+路径核对，--self-test 4例） | 10b |
| `scripts/leafmem_mcp_call.py` | MCP stdio 调用（HTTP 面未暴露的动作） | 7、8 |
| `ops/mirror-sync.js` | 镜像同步（🔴 安装目录 `~/projects/leafmem`） | 9 |
| `ops/observation.py` | 周度观察采集（约 20 指标，零 LLM） | 10 |
| `ops/entity-relink.mjs` | 实体补链（只加不删，跑前备份） | 11 |
| `ops/backfill-event-anchors.mjs` | 事件锚回补（零 LLM 缝合分片经历） | 11 |
| `ops/event-relation-batch.mjs` | 事件型语义升华 L2（论元/事件族边） | 11 |
| `ops/daily-event-digest.mjs` | 事件摘要 L1（多片簇滚动摘要） | 11 |
| `ops/eval-event-layer.mjs` | 事件层效果 A/B（送达/可达/噪声） | 11 |
| `ops/llm-relation-batch.mjs` | 关系语义层离线 LLM 批处理（断点/锁/质量闸/gap 登记） | 11 |
| `ops/backfill-entity-links.mjs` | L1 索引覆盖回填（孤岛记忆补实体链接） | 11 |
| `ops/consolidation.js` | ⚠️ 历史脚本（缺 DEEPSEEK_API_KEY 不可运行；去重已归步骤 4） | — |

> 📜 版本演进记录已外置 → **CHANGELOG.md 末尾**。
