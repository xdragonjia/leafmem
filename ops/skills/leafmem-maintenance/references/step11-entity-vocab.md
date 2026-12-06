### 步骤 11：实体词表巡检（2026-09-03 新增）

防止实体词表陈旧导致新领域无法实体化（strict 抽取器只认控制词表+内置词典+@提及）

- **触发**：步骤 10.f 发现 entity_count 连续 2 周零增长而记忆在增长；或每月例行一次
- **动作**：扫描近 30 天记忆中高频出现的专名（新项目/新工具/新产品名），与 ~/.leafmem/entity-vocab.json 比对
- **动作**：把确有所指的新词追加进词表（kind: project/tool/person/org），备份原文件后再写；词表对新写入即时生效
- **动作**：存量记忆补链：node ~/projects/leafmem/ops/entity-relink.mjs --dry 预估后再正式跑（纯增量幂等三接口，只加不删；跑前备份 memory.sqlite）
- 🔴 **动作（2026-12-04 新增）：关系语义层离线批处理**——`node ~/projects/leafmem/ops/llm-relation-batch.mjs`（断点续跑：progress 按 memory_id＋content_hash，已处理且正文未变者自动跳过＝天然增量）。
  - **触发**：每月例行，或步骤 10.f 发现语义边（`origin='llm-batch'`）连续 2 周零增长而高价值记忆在增长。
  - **跑前**：备份 memory.sqlite；`--dry-run --limit 20` 先看样本（dry 用独立 progress，不污染正式断点）。
  - 🔴 **调优纪律（2026-12-04 小龙纠正）**：改 prompt/换模型后**禁直接全量重跑看效果**——先跑 `node ~/projects/leafmem/ops/eval-relation-models.mjs`（固定 16 条分层评测集×多模型，陷阱复发率＋正例召回量化对比），裁定后才全量。三轮全量重跑烧 ~5,000 调用两轮可省的实证；同构先例＝晶体蒸馏 model_tiers_20261025。
  - **判据（报告字段）**：`edgesInserted>0`（过闸边数≠新增数＝幂等假 ok，脚本 exit 2）；`coveredMemories` 上升；`invalid` 项须读 `~/.leafmem/relation-batch/relation_gap.json` 复核是否闸误杀（禁让误杀被断点永久固化）。
  - **质量闸**（禁放宽）：端点禁 topic/unverified/archived 与泛词；evidence 必须是原文子串且含两端点名；confidence 按关系类型封顶。
  - **禁并发**：脚本有 run.lock，与手动跑重叠会 exit 2；确认前进程已死再删锁。
  - 🔴 **动作（2026-12-04 B117）：事件层缝合**——`node ~/projects/leafmem/ops/backfill-event-anchors.mjs`（幂等，日链 13k1f 已挂）。
    - **为什么**：experience 占 65.8% 是回忆经历的主力；同一事件分片写入后须缝回（最大簇 38 片曾零链接）。
    - **判据**：`multiFragmentEvents>0`（零多片簇＝归一化失效）／`anchorCollision≤1`／锚覆盖率 ≥95%（低于须查日志格式变化）。
    - **无锚者**：读 `~/.leafmem/event-layer/event_anchor_gap.json`——有 daily-log 标签却无锚＝格式异常须复核；无标签的方法型内容**不建簇**（属 kind 治理）。
    - **效果验收（必跑）**：`node ~/projects/leafmem/ops/eval-event-layer.mjs`——判据＝事件卡送达率、可达视野提升、**无关查询噪声必须 0**。
    - **禁**：把兄弟片全文塞进注入（38 片 47,223 字符 vs 预算 4,000，结构性送不达）；只送摘要＋id 索引，取全用 `action=event`。
  - **动作（B117 P4）：事件摘要** `node ~/projects/leafmem/ops/daily-event-digest.mjs`（每日 05:30 obs-daily 单入口，只摘要当日 touched **多片簇**，实测日均 3.8）。
    - 🔴 **max_tokens 必须 ≥8192**：kimi-k3 的 thinking 最少耗 900+ token，1024 会让 `finish_reason=length` 且 content 恒空（实测）；预算是 reasoning＋content 共享。
    - 空 content 按半衰缩输入重试（不静默换模型）；超限簇走分段 map-reduce（最大簇 53,619 字符），**禁硬截断丢弃**。
    - 判据：`ok>0`／`modelUse` 主力占比／摘要含具体数字非空话。
  - **动作（B117 P5）：事件型语义升华** `node ~/projects/leafmem/ops/event-relation-batch.mjs`（每日 05:30 obs-daily 单入口，≥3片簇增量）。
    - 🔴 **关系分族**：论元族 involves/produced/occurred_in（事件→实体）＋事件族 followed/triggered_by/blocked_by（事件→事件）；**禁知识型枚举**（对经历实测 0 边＝schema 错位）。
    - 语义闸：produced 只认**新产出**（修改/封装既有文件❌）；involves 只认**事件参与者**（文档内容里的人名❌）；followed 的 evidence 须是时序陈述句。
    - 调优纪律同步骤11：先 `--eval`（6簇分层评测集）人工核 → 裁定 → 才放量。首轮 5%→二轮 0% 错误率。
    - 消费侧：事件卡「事件关系：涉及/产出/承接」行；判据＝卡内可见关系且 test/event-store.test.ts P5 组过。
  - 🔴 **效果验收（2026-12-04 小龙「测试效果了吗」后立）**：边数/错误率/送达率都是**过程指标**，跑完必须再跑 `node ~/projects/leafmem/ops/eval-association.mjs`——真实库 A/B 对照（同查询集关/开 expandGraph），判据＝**期望邻居命中数提升**（首轮基线 23→54，+135%）＋无关查询 top5 图扩展涌入=0。禁从过程指标推断效果；外部基准（LongMemEval）测不出本机新机制。
  - **汇报行（无条件）**：「关系批处理：已执行（queue=N/ok=M/新增边=K/覆盖记忆=C/invalid=I）；效果 A/B：期望命中 X→Y」或「未执行＋原因」。

**备注**：🔴 只加确有所指的专名，不加通用词； MCP stdio 进程的词表在进程启动时加载，宿主重启后生效，launchd 后台服务可 launchctl kickstart -k 即时生效
🔴 **语义边保边纪律（2026-12-04）**：update/remember 去重合流走 `syncEntitiesForRecord`，只重建 co_occurs，语义边按「两端点仍在重抽后 links 集内 **且** evidence 仍是新正文子串」保留，不满足即剪枝（`pruneStaleSemanticEdges`）。故**改写记忆正文时若删掉了因果/派生叙述，对应语义边会被自动删除**——这是设计意图，重建靠批处理重跑（content_hash 变→自动重跑）。

