# Changelog — leafmem-maintenance

## 版本索引

| 版本 | 日期 | 主题 |
|---|---|---|
| [1.23.1](#1231) | 2026-12-31 | P1 体积治理：步骤 7b 全文外移 |
| [1.23.0](#1230) | 2026-12-30 | 步骤 7b 精选块重审：persona-growth 四分类收敛（beliefs/references/archive/retract）周维护固定步，learn-5392aec3 OQ1 落地 |
| [1.22.0](#1220) | 2026-12-25 | 画像价值重构：每字符买行为正确率；尾注/指针全废；重叠删（矩阵落盘）＋DSH 独有红线升；独立评审 2 fatal 修后实施 |
| [1.21.0](#1210) | 2026-12-25 | 规则 4：画像内容归属判据（跨技能/未加载前须知才留）＋双向同步＋过时扫描＋preamble 引擎通道；小龙系统梳理画像后立 |
| [1.20.0](#1200) | 2026-12-23 | §6 退役＋准入哨兵：画像禁放项目进度快照/治理叙事（episodic），周维护禁重建 §6 |
| [1.19.0](#1190) | 2026-12-21 | B310 步骤0：中断恢复＋中间产物持久路径＋工具参数防退化（12-21 周检会话中断实证） |
| [1.18.0](#1180) | 2026-12-20 | B306 教训回流：画像节标题全等陷阱＋注入预算第二截断面（三处成对） |
| [1.17.1](#1171) | 2026-12-19 | get 返回结构口径补全：第三次读通道同族事故 |
| [1.17.0](#1170) | 2026-12-06 | B127-W2 画像写入治理告警接线＋体积治理（步骤11/12外置） |
| [1.16.2](#1162) | 2026-12-04 | 归属纠正二轮：全量对账 5 项改动面 |
| [1.16.1](#1161) | 2026-12-04 | 调度归属纠正：LeafMem 工作挂自己的自动化 |
| [1.16.0](#1160) | 2026-12-04 | 事件型语义升华 L2，B117 P5 |
| [1.15.0](#1150) | 2026-12-04 | 事件摘要 L1，B117 P4 |
| [1.14.0](#1140) | 2026-12-04 | 事件层：缝合分片经历，B117 |
| [1.13.2](#1132) | 2026-12-04 | 效果验收：过程指标≠效果 |
| [1.13.1](#1131) | 2026-12-04 | 调优纪律：禁全量重跑看效果 |
| [1.13.0](#1130) | 2026-12-04 | 关系语义层离线批处理接线＋保边纪律 |
| [1.12.3](#1123) | 2026-12-02 | 运行产物与公开分发隔离 |
| [1.12.1](#1121) | 2026-11-26 | 复验轮：dreaming 判据三缺陷修复＋全量 11 条裁决闭环 |
| [1.12.0](#1120) | 2026-11-26 | B98-R1：dreaming 记忆校验通道，吸收 Anthropic Dreaming 机制 |
| [1.11.0](#1110) | 2026-11-25 | remember 覆盖第4例：--no-dedupe「必须新建」开关 + 纪律(e) |
| [1.10.0](#1100) | 2026-11-25 | 承接 SOUL 分流：§4b 运行期不可用判定三类分流 + 维护动作与节奏；修重试次数口径/死指针/时间过期 |
| [1.9.2](#192) | 2026-11-23 | 两处静默失效判据固化：画像分节前缀 / FTS 关联口径 |
| [1.9.1](#191) | 2026-11-20 | update metadata 引擎层根治后的纪律改写 |
| [1.9.0](#190) | 2026-11-19 | 模式三件套：从「记忆存储」到「可联想的记忆」——小龙指出记忆系统层缺陷后新增 |
| [1.8.8](#188) | 2026-11-16 | 覆盖走样门禁 4d + 碎片簇读数字口径 |
| [1.8.7](#187) | 2026-11-15 | console 设计优化经验节+碎片实证外置 |
| [1.8.6](#186---2026-11-14) | 2026-11-14 | remember 写后自动核对 `createdAt`（CLI 通道级防线，第三次重犯后根治）；细节外移 `references/cli-write-channel.md` §6 |
| [1.8.5](#185---2026-11-09) | 2026-11-09 | 4b 判据加固：修「同节同文被 section 命名变异漏判」（`_sec_key()` 归一＋`_bare()` 去尾 `---`），跨节同文不删 |
| [1.8.4](#184) | 2026-11-03 | 新增步骤 4b「双执行器同文重复」与 4c「非标准 kind 门禁」（事故驱动：2026-11-03 哨兵转交遗留项处置）。 |
| [1.8.3](#183---2026-10-20) | 2026-10-20 | 体积余量专项：9,959→9,429 token（余量 41→571），示例外移＋索引表压缩 |
| [1.8.2](#182---2026-10-20) | 2026-10-20 | 步骤 5b 补「该不该拆」判据（长≠该拆／过时 runbook 不拆），基线 7 条入 reference |
| [1.8.1](#181---2026-10-19) | 2026-10-19 | 步骤 6 修正 `get` 只认完整 UUID 的反查说明（短 id 报 Memory not found） |
| [1.8.0](#180) | 2026-10-12 | P1 体积越线专项修复：渐进式披露重构（承接 1.7.1 登记的未修项）。… |
| [1.7.1](#171) | 2026-10-12 | 步骤 12 新增「产物落点」段（来源＝2026-10-12 小龙当场纠正的一次真实违规）。… |
| [1.7.0](#170---2026-10-11) | 2026-10-11 | 新增步骤 5b 长谱系条目拆分 SOP；修正 LeafMem 安装目录口径 |
| [1.6.2](#162---2026-10-05) | 2026-10-05 | 脚本归一：新增 scripts/archive_dump.py（步骤 3 标准实现） |
| [1.6.1](#161---2026-10-05) | 2026-10-05 | 补录治理接口 scope 参数形态 + 画像分节计数口径 |
| [1.6.0](#160---2026-10-03) | 2026-10-03 | XML 外壳退役：正文重写为纯 Markdown |
| [1.5.1](#151---2026-10-03) | 2026-10-03 | 渐进式披露：`<notes>` 外置 |

---

## [1.23.1] - 2026-12-31（P1 体积治理：步骤 7b 全文外移）
- 全库体积门禁抓基线外新增（cl100k 10,083 ≥10,000，12-30 步骤 7b 增段所致）。步骤 7b 全文逐字外移 `references/step7b-persona-review.md`，正文留触发线＋四分类关键判据＋台账/daily 消费侧判据（外置只搬叙事不搬纪律）。备份 backups/01skills/p1-trim-20261231/。

## [1.23.0] - 2026-12-30（步骤 7b 精选块重审：persona-growth 四分类收敛周维护固定步）
- **learn-5392aec3 OQ1 落地**：「精选块重审做成周维护一步」从开放问题→技能固定步骤。融合既有步骤 7 画像刷新节奏（非新建机制），触发＝周维护同窗＋growth>30 条必做。四分类（beliefs/references/archive/retract）＋心路历程合成＋台账落盘＋消费侧 render_soul_daily 刷新。纪律：信念版本链只观察不动手（1a2 同口径）、beliefs 晋升≥3 次经历佐证（dr Step 5b 同判据）、retract 不删旧 revision。
- **取证**：persona-growth 现量 89 条 identity 含 personaRole（leafmem-cli list 实测）；neat-freak/leafmem-maintenance 原无精选块重审承载（grep 0 命中）＝真缺口非冗余。

## [1.22.0] - 2026-12-25（画像价值重构——小龙三问升维）

- **起因**：小龙「从画像的价值和目标出发重新分析：尾注是不是废话/指针有什么意义/该放的反而没放？架构级走全链」。首轮 1.21.0 只做归属迁移未答「画像为什么存在」——同机制连续 2 轮＝系统性信号升 full。
- **价值定位（取证）**：画像＝recall 组装层唯一硬保留块（runtime.ts:85）＋每轮注入＋DSH 兜底（DSH 无 SOUL/USER 恒注入）。每字符必须买「冷启动行为正确率」。
- **裁定**：①日期/归属尾注全废（维护元数据不改变执行行为；🔴 深度级保留＝冲突优先级判断）；②技能指针全废（技能清单＋USER 路由双发现面，迁移完成态＝不留指针；1.21.0 留指针是半截动作）；③七面覆盖矩阵 25 条裁定＝15 删/10 留改（删前逐条指认权威承载）；④DSH 独有红线保留/升位：等价通道/量化投研/新建技能报批/作息反推禁令/周五通勤特例（入 §3 硬保留节）。
- **独立评审**（检查者子 agent）：2 fatal（AGENTS 仅余 32B 禁增行→周五特例仅画像承载；矩阵须落盘＋2 条无承载红线不删反升）＋6 隐患（脱敏不增防双标/测试用 fixture 引擎不动/判据正则扩短日期/governance 改动点纠正/preamble①⑤同步/uMEM 尾部依赖链如实记录）全采纳。
- **实施**：画像 3,478→1,670 字符（注入 1,091/3,800）；V1-V9 全 PASS（含负例分辨力＋真实 /v1/recall 画像段 9/9）；引擎与测试零改动；check_dsh_identity_sync exit 0。
- **governance 同步**：告警表处置「＋日期」改禁写日期；规则 2「八条」改条数现算；规则 4① 升维价值判据＋矩阵落盘；③指针抽查改独有条目时效复核。
- 设计＝`kus/design/画像价值重定义与内容重构-设计-20261225.md`（含评审修订节）；备份 backups/02mem/profile-value-restructure-20261225/。

## [1.21.0] - 2026-12-25（规则 4：归属判据＋双向同步＋过时扫描）

- **起因**：小龙系统梳理画像——「有些内容过时，有些完全可放具体技能加载再读；画像应放跨技能的、或未加载技能前就须知道的」＋「完善画像维护纪律」。
- **profile-governance.md 新增规则 4**：①承载判据（每条问「加载对应技能后还会读到吗」）②双向同步（迁出注「自画像迁入」；技能侧更新反查画像旧副本——12-25 实证 MacPorts 旧口径 ENV 漏改 2 月）③过时扫描（§5 实测核对＋指针存在性抽查）④preamble 更新走引擎 write（mergeProfile 不动 preamble）。
- **SKILL 步骤 7** 接规则 4 触发骨架。
- **首轮执行（同日）**：画像 §2 九条创作细则迁五技能（三条缺承载先补：deck「定稿是标准」/ai-weekly-runbook「深度标杆双篇」/wechat「反馈触发全文检查」）；§4 八条单技能流程压指针；§5 ENV MacPorts 旧行订正；npm 顺序纪律迁 ENV 发版节；画像 3,974→3,379 字符，注入 2,728/3,800 五节全收＋§3 八铁律逐条到达 PASS。备份 backups/02mem/profile-restructure-20261225/（12 件）。
- **连带**：会话内等待纪律上移 SOUL 2.5（跨技能通用），long-task-governance 留事故档案＋承载归属注；SOUL/MEMORY「30min 级」旧口径同步改「按实测 ETA 收口点」（B196 对齐）。

## [1.20.0] - 2026-12-23（§6 退役＋准入哨兵）

- **实证**：小龙从控制台洞察页指出画像 §6「剪枝日志」行属项目过程信息不该占画像。取证＝§6 整节（活跃项目快照＋治理叙事）违反画像头部维护纪律①「episodic 一律不进画像」；且节内「B305 墓碑待清理」实际 12-21 已闭环仍挂着＝平行台账必然过时的实证。引擎注入面本就排除 §6（B125），危害面＝全文消费面（洞察页/active_get）＋第二份快照腐烂。
- **处置**：§6 整节删除（690 字符，4664→3974），五个活跃项目权威承载逐一核实（BACKLOG 台账索引＋各项目 PROJECT.md＋kus/design 矩阵）；剪枝史迁 2026-12-23.md（先写后删）；写通道＝ActiveMemoryManager.write（B305 先例），消费侧八断言全 PASS（§1-§5 到达/§3 八条逐条/§6 不在/≤3800）；备份 backups/02mem/profile-s6-cleanup-20261223/。
- **固化三处成对**：profile-governance.md 新增「§6 退役与准入违例判据」节（规则3＋反例＋哨兵语义：section6_stale 触发＝复发信号删节非剪枝）＋告警表两行改写；SKILL 步骤7 挂准入哨兵触发骨架。
- **连带**：IDENTITY.md 模板残留清理（"Fill this in"/"Who Am I"引导语/"Save this file"注释，双宿主软链单源一次生效）。

## [1.19.0] - 2026-12-21（B310 步骤0：中断恢复＋中间产物持久路径＋工具参数防退化）

- **实证**：12-21 04:18 周检会话在采集＋存档完成后异常终止（模型输出退化产出乱码 heredoc／非法工具参数，会话仅输出 "grow." 即结束；daemon.log 无 cancelReason＝非产品取消）。用户换模型重启后：/tmp 中间扫描件已被清（被迫重跑 weekly_scan），存档幸落持久路径可复用。
- **修法（步骤0，三条）**：①中间产物一律落 `automation-workspace/runs/leafmem-weekly/`，禁 /tmp；②断点续跑＝读任务 memory.md 尾部＋核当日存档 VERIFY=OK 复用＋核 runs/ 当日中间件，禁重跑已完成写入（remember/update 非幂等）；③同一命令连续 2 次语法/参数错＝停手写脚本文件，禁第 3 次盲试。
- **验证**：本轮按新纪律续跑完成全部维护步骤；三源 DB=FTS=Mirror=11,985。

## [1.18.0] - 2026-12-20（B306 教训回流：画像节标题全等陷阱＋注入预算第二截断面）

### Added
- references/profile-governance.md 新增「画像瘦身与节标题陷阱」节（规则＋反例＋排错表三处成对，skill-maintainer Step5 判据）：①mergeProfile 节标题全等替换——改标题一字＝新建节非替换，旧节变墓碑（12-20 §2 加后缀产生 61 字符墓碑实证，B305）；②画像注入预算 3,800 是第二截断面——文件变小≠注入变全，瘦身后必跑 formatProfileForInjection 消费侧断言（12-20 §5 被跳靠六断言发现实证）。
- SKILL.md 步骤 7「分节合并语义」补触发骨架：同名＝节标题全等＋改节标题/瘦身前必读指针（防鸡生蛋：规则只在 references 无加载触发词）。

### 背景
- B306 新会话验证 B1 项审计发现：第九轮三教训中①（渠道盘点）已落 neat-freak K五查⑤、③部分落 NOTES，但②（标题全等陷阱）与③（第二截断面消费侧断言）在 leafmem-maintenance 技能面零命中——只落 CHANGELOG/NOTES＝「下次执行时不一定被读到」，违反 USER 第⑩步固化判据。本轮回流补齐。教训①归属 neat-freak 不重复承载（跨渠道去重原则）。

## [1.17.1] - 2026-12-19（get 返回结构口径补全：第三次读通道同族事故）

### Fixed
- references/cli-write-channel.md §5 补「读通道口径按 action 分辨」：recall＝hits[].record，**get＝顶层直接就是 record（无 record 包装键）**。12-19 实证：对 get 结果写 `.get('record',{})` 静默取空⇒追加型 update old=''⇒以新增段覆盖全文（d4fc9d7a 1161→349，会话内原文手工拼接恢复，10 探针回读零丢失）。新增机械防线：追加型 update 取 old 后必 assert len>0，空原文禁 update；写后回读断言旧文探针仍在。谱系＝recall_return_contract（09-24 误读致 remember 覆盖 / 11-16 max_jac 键名）第三例。

## [1.17.0] - 2026-12-06（B127-W2 画像写入治理告警接线）

### Added
- 步骤 7 增「刷新后必读 mergeProfile warnings[] 并处置」（细则外置 references/profile-governance.md）。来源＝注入面二期 B127。

### Changed
- 体积治理（本轮门禁触发：cl100k 12,575>10,000 基线外新增）：步骤 11/12 长段外置 references/step11-entity-vocab.md、step12-report.md（渐进式披露，执行时必读指针在位）；正文 324→198 行，token 降至 ≈4,938–7,222，P1=0。

## [1.16.2] - 2026-12-04（归属纠正二轮：全量对账 5 项改动面）

### Fixed
- 🔴 一轮只撤 3 新增步，漏了 13k1e 位置移动与 NODE 常量（小龙「到底几步」质询）。全量对账后：**13k1e build_memory_links 也迁 obs-daily**（LeafMem 表的工作），实现收进产品 `ops/build-memory-links.py`（WorkBuddy 旧路径瘦封装保契约）；NODE 常量撤；13k1c 保留（共享 state 瘦封装是 11-03 有意设计）。leafbrain 链 112 步。

## [1.16.1] - 2026-12-04（调度归属纠正：LeafMem 工作挂自己的自动化）

### Fixed
- 🔴 事件层三步（锚/摘要/关系）原误挂 leafbrain 语义层链 13k1f/g/h——LeafMem 有现成的 leafmem-obs-daily（05:30）与 canary-weekly，挂别人的链既越界又让 GitHub 独立产品空缺。已撤出 leafbrain 链（113 步），改挂 obs-daily 经 `ops/nightly-maintenance.sh` 单入口（M9）；launchd nightly 模板留仓库作产品可选通道，本机不部署（防双跑）。

## [1.16.0] - 2026-12-04（事件型语义升华 L2，B117 P5）

### Added
- `event-relation-batch.mjs`（日链 13k1h）：论元族＋事件族边，首尾片段包输入（防 thinking 吃光预算），evidence 子串闸＋端点黑名单＋CHECK 约束禁知识型枚举。
- 事件卡消费关系行（涉及/产出/承接）。

### Verified
- 评测集两轮：首轮 20 边 WRONG 1（封装当产出）→ prompt 收紧 produced/involves 语义 → 二轮 17 边 **WRONG 0**；正式样本 12 簇 42 边零悬空；444/444 测试。

## [1.15.0] - 2026-12-04（事件摘要 L1，B117 P4）

### Added
- 步骤 11 增 `daily-event-digest.mjs`（日链 13k1g）：多片簇滚动摘要＋结果，超限分段 map-reduce。

### Fixed
- 🔴 **thinking 预算**：max_tokens 1024 致 kimi-k3 `finish_reason=length`、content 恒空（reasoning 最少 900+）。改 8192；空 content 半衰重试不静默换链。

### Verified
- 样本 5 簇全成功（27/37/38/25/22 片，分 2–3 段），17 次调用；摘要落库并在事件卡消费侧回读确认。

## [1.14.0] - 2026-12-04（事件层：缝合分片经历，B117）

### Added
- 步骤 11 增事件层动作与效果验收：`backfill-event-anchors.mjs`（日链 13k1f）＋`eval-event-layer.mjs`。
- 判据：多片簇>0／锚碰撞≤1／覆盖率≥95%／**无关查询噪声必须 0**。

### Fixed
- 🔴 撤销「日志类 note/experience 关系价值低」错误判断：experience 占 65.8% 是回忆经历主力；实测知识型枚举抽 0 边、事件型立刻出边＝**类型不匹配非价值低**。

### Verified
- 4,012 事件／723 多片簇覆盖 2,278 条；experience 链接覆盖 4.8%→41.1%；效果 A/B 可达 64→193、噪声 0/3；442/442 测试。

## [1.13.2] - 2026-12-04（效果验收：过程指标≠效果）

### Added
- 步骤 11 批处理增**效果验收**动作：跑完须跑 `ops/eval-association.mjs`（真实库 A/B 对照，关/开 expandGraph），判据＝期望邻居命中提升（基线 23→54，+135%）＋无关查询噪声 0。汇报行加「效果 A/B：期望命中 X→Y」。
- 实证：边数/方向错误率/送达率三项全绿仍属过程指标，未测「改A想起B」；小龙追问后补做对照实验。外部基准 LongMemEval 测不出本机新机制效果。

## [1.13.1] - 2026-12-04（调优纪律：禁全量重跑看效果）

### Added
- 步骤 11 批处理增调优纪律：改 prompt/换模型后先跑 `ops/eval-relation-models.mjs`（固定 16 条分层评测集×多模型，陷阱复发率＋正例召回），裁定后才全量。实证：三轮全量重跑烧 ~5,000 调用两轮可省（小龙纠正）；同构先例＝晶体蒸馏 model_tiers_20261025。

## [1.13.0] - 2026-12-04（关系语义层离线批处理接线＋保边纪律）

### Added
- 步骤 11 新增「关系语义层离线 LLM 批处理」动作：`ops/llm-relation-batch.mjs`（断点按 memory_id＋content_hash＝天然增量；run.lock 禁并发；dry-run 独立 progress；质量闸＝端点 kind 黑名单＋泛词＋evidence 原文子串且含两端点名＋confidence 按类型封顶；invalid 登记 relation_gap.json 供复核）。
- 汇报行（无条件）：「关系批处理：已执行（queue/ok/新增边/覆盖记忆/invalid）」；判据 `edgesInserted>0`（过闸≠新增＝幂等假 ok，脚本 exit 2）。
- 脚本表补 `llm-relation-batch.mjs` 与 `backfill-entity-links.mjs`。

### Fixed
- 语义边保边纪律入正文：update/remember 去重合流只重建 co_occurs，语义边按「两端点仍在重抽后 links 集内 **且** evidence 仍是新正文子串」保留，否则剪枝（`pruneStaleSemanticEdges`）。改写正文删掉因果叙述⇒对应边自动删除，重建靠批处理重跑。

### Verified
- leafmem 侧 tsc 0 err；治理脚本关系完整性回归 11/11（含 R5 负向对照「关闭修复必悬空」、R6 反合并回搬关系边）。
- 设计＝`leafmem-productization/design/关系语义层-离线LLM批处理设计-20261204.md`；独立评审 P0×3＋P1×8 已逐项整改。

## [1.12.3] - 2026-12-02（运行产物与公开分发隔离）

### Fixed
- `dreaming_check` 默认报告落 `~/.leafmem/runs/`（可用 `--out` 指向项目档案）；不再写入公开源码/技能目录。旧运行记录迁至 leafmem-productization 项目档案，B98 证据指针同步重指。
- 文档中的具体个人路径改为 `$HOME`/占位形式；npm `files` 收窄至实际公开脚本、说明和 references，不带运行记录/缓存。

### Verified
- `dreaming_check.py --self-test` 8/8；`checkpoint_lint.py` 全 8 checkpoint 证据可达；发布审计含包内容而非只查文件名。

### Fixed
- 4c「非标准 kind」允许清单原写六种（`lesson/preference/decision/note/experience/principle`），与代码真值脱节：`MemoryKind`（`src/core/types.ts:11-21`）实为 `fact/preference/decision/identity/experience/lesson/note` 七种＋`(string & {})`，`identity` 另由 `profile` 通道消费。
- 后果（11-29 哨兵实测抓出）：`src/runtime/runtime.ts:335` 对「记住…」类显式记忆固定写 `kind:"fact"`、`test/platform-service.test.ts:404` 断言该行为 ⇒ 每写一条显式记忆，周整 4c 就多一条**假阳性**并触发无谓归并。
- 订正：允许清单改为八种；门禁 SQL、§2.4 归并映射（`fact` 不再归并）同步；负例注入验证判据非恒真（临时副本改一条为 `finding` ⇒ 计数 1→0 后归零）。

### 实证
- 现库 `BAD_KIND=0`；唯一历史 `fact` 记录 `64c4e040`（2026-11-28 11:27+08，source=`explicit_remember`）判为**合法产出**，不处置。
- 体积门禁 `--skill leafmem-maintenance`：P0=0／P1=0（P2 两条提示不强制）。

## [1.12.1] - 2026-11-26（复验轮：dreaming 判据三缺陷修复＋全量 11 条裁决闭环）

### Fixed
- dreaming_check 判据三缺陷（全量复验抓出，抽样首跑未暴露）：①已裁决记忆重复报候选→只核订正块「现行＝」指向路径 ②占位/模板路径（{id}/YYYYMMDD/...）误报→过滤 ③中文顿号并列整串当路径→截断。自测 4/4→8/8（新增 4 负例含「豁免过宽」对照）。
- 方法论教训入 reference：抽样首跑绿≠判据正确；「必中旧数据」验证是抓出①的直接手段。

### 实证
- 全量 1,636 条复验：判据修复后真实候选 11 → 逐条证据源核实 → 迁移5/退役2/预期终点4 三类裁决，govern update 顶部订正原文保留，写后核 11/11；复跑候选 11→0。

## [1.12.0] - 2026-11-26（B98-R1：dreaming 记忆校验通道，吸收 Anthropic Dreaming 机制）

### Added
- **步骤 10b dreaming 记忆校验**：每周对高重要性记忆（lesson/principle/decision，importance≥0.85，人群 1,636）确定性抽 20 条，核对正文引用的本机路径存在性；漂移候选由宿主对照证据源裁决后 govern(update) 订正（旧文保留标失效），禁直接删。来源＝Personal Agent 调研 R1（Anthropic 11-6 研究：错记忆可致长任务全败；对照 transcript 校验纠错）。
- `scripts/dreaming_check.py`：只读、seed=ISO周号确定性抽样、人群守卫 <50 exit 2、--self-test 4 例。
- 无条件汇报行「dreaming校验：已执行（抽N/候选M/订正K）」，接入 leafmem-canary-weekly prompt（M10 三段式）。

### Fixed（首版自测抓出，当轮修）
- 路径正则 `~/` 形态被「反引号紧贴+字符类排除反引号」静默吞掉 → 只认 /Users/ 绝对形态（记忆写作纪律本就要求绝对路径）。
- macOS tempfile 落 /var/folders 不匹配 /Users/ 前缀致自测空提取假 FAIL → 负例目录自建在 HOME 下，用后即清。

### 实证
- 首跑抽 20 命中 1 条真实漂移：id=edb2f9ce（lark-cli 5-18 旧 npm 路径，node 22.12.0→22.22.2-6、npm 版→Go 二进制 `$HOME/bin/lark-cli`、mavis 目录已不存在），已 govern update 顶部订正＋旧文保留，recallCount 等 metadata 零漂移。

### Changed（体积治理）
- 正文体积治理：步骤 5b 四门禁/步骤 7 scope 与分节细则/11b 对账解释压缩为一句版＋档案指针（细则档案早已承载，属去双写非删纪律）；cl100k 10,629→9,920，P1 清零。

## [1.11.0] - 2026-11-25（remember 覆盖第4例：--no-dedupe「必须新建」开关 + 纪律(e)）

### Added
- 写入硬纪律 **(e)**：「必须新建」场景（跨日跑次/事故恢复后另立/同主题不同日期）一律 `remember --no-dedupe`；日期锚+tags+措辞差异化降级为预防辅助（11-25 实证三防线在位仍二次命中同条，dedupe 只比 content embedding）。
- `references/cli-write-channel.md` §6 **⑥ 第四次重犯全记录**：当日 3 起覆盖（巡检9点/16点/B89），B89 恢复原文后重写仍合并的实证、CLI 开关双写（本地+上游 ops 模板防升级回滚）、正负例+对照三验证、21 通道 6 个 NO_GUARD 扫描结论（B97 登记）。

### Fixed
- §6 ⑤ 恢复流程「差异化措辞另立」改为「带 --no-dedupe 另立」——差异化措辞已被实证不构成保证。
- 正文「四条写入硬纪律」订正为「五条」（(e) 加入后未同步标题）；删除与 frontmatter/表末行重复的元信息、排除清单明细、CLI 引号陷阱重复指针、4d 进度数字（进度数字禁写正文）。

### Changed
- 正文瘦身以满足渐进式披露体积门禁（`check_skill_size.py`）：27,428 B → 26,865 B，cl100k 10,174 → **9,951 token**（P1 清零，P0 仍 0）。所有删减均为「重复表述／进度数字／已在 reference 或 frontmatter 的同义内容」，判定与判据零删减。

## [1.10.0] - 2026-11-25（承接 SOUL 分流：运行期不可用判定三类分流 + 维护动作与节奏）

### Added
- `references/cli-write-channel.md` **§4b 运行期「不可用」判定**（从 SOUL「LeafMem 本机补充」逐字迁入）：三类错误分流表——`fetch failed/502/timeout/ENETDOWN`＝真不可用（等 60s 重试共 3 次→降级 conversation_search／mirror→记日志→**恢复后必须补写 durable**）／`must be array/Expected object`＝参数序列化问题**不是服务故障**（自查类型禁重试）／ToolSearch 查不到 `mcp__leafmem__*`＝**正常现象**（护栏 check_mcp_defer_loading.sh）。含 CLI 引号陷阱指针。
- SKILL.md `MUST` 增**维护动作与节奏**条（从 SOUL 迁入）：recall 降噪／≥2 次踩坑升 importance／commit 返 maintenanceRequest 立即 apply／tool calls≥8 写日志；周一 04:00 深度整理、MCP 超时 5s 降级、BGE-M3→hash、console Sync 安全导入、写记忆模板指针。

### Fixed
- **降级策略重试次数口径不一致**：`<error_handling>` 原写「等待 60 秒重试一次」，SOUL 与本次迁入判据均为**共 3 次** ⇒ 统一为 3 次并前置「先按 §4b 分类错误」（原写法会把参数错误/ToolSearch absent 误判为服务不可用而无谓降级）。
- **死指针**：SKILL.md「§引号陷阱」在 reference 中无此标题（实际标题被粘连在上一段末尾 `…此处不重复。## CLI 通道：长文本引号陷阱`）⇒ 拆为独立 `## 7.` 标题、补目录行、指针改 §7。
- **时间口径过期**：SOUL 记「每周一 03:55 深度整理」，实际自动化 `leafmem-canary-weekly` rrule = **周一 04:00**（DB 回读 next_run 2026-11-30 04:00）⇒ 迁入时订正为 04:00 并注明以 rrule 为准。

### Changed（为承接迁入内容做的等量压缩，判据零删除）
迁入使正文越 10,000 token 线（10,529），按 skill-maintainer 体积门禁**当轮压回 9,982**（余量 18）。压缩只动**事故案例叙事**，判据/阈值/动作对象全留：
- 读通道口径与写入纪律 (b)：事故编号与字符数移 `cli-write-channel.md` §6（已有全记录），保留「三键不存在→静默落空→驱动破坏性覆盖」因果链与自检动作。
- 步骤 5b 门禁 2/4：`62d1/c6d1` 与孤儿明细（`史/理/硬/路` 等）移 `step5b-long-entry-split.md`（已承载），保留「36 位 UUID 禁短前缀」「全库扫描非索引池」判据。
- 步骤 9 镜像与 identity_note：压缩措辞，`1832→1833`／`DEEPSEEK_API_KEY` 等承重数字与事实保留。
- **协议 A 逐条 grep 复核 6/6 命中**（见下表），零真丢失。

### 动因
SOUL.md 余量仅 144B（99.6%），按 neat-freak「SOUL 专项防丢失协议」做第二轮优化。本节属**领域操作细则**（LeafMem 任务必加载本技能），符合协议 G「可外迁」；协议 A 先 grep 确认三类分流与节奏在技能侧**零命中**，故先写入本技能再从 SOUL 删。

## [1.9.2] - 2026-11-23（两处静默失效判据固化：画像分节前缀 / FTS 关联口径）

### Fixed
- **步骤 7 `active_distill` 的 content 必须以 `## ` 开头**：缺前缀时引擎返回 HTTP 200 + `merged.merged=0` + `sectionsAfter` 不变，但 `updatedAt` 照常刷新 ⇒ 症状酷似「已刷新」，实为静默未写入（本轮实测两次，第一次误判为成功）。判据＝回读 `/v1/governance` 该 section 长度与尾部文本是否变化。→ `references/mcp-channels.md` §2
- **FTS 一致性判据必须用业务 `id`，禁用 `rowid`**：`memory_items_fts` 是独立 FTS5 虚拟表（`id UNINDEXED`），rowid 自成一套（实测主表 102–12147 / FTS 109–42222，交集仅 390）。用 rowid 反连接实测产出 **STALE=7800** 假警报；按 id 口径复算 `fts_orphan_by_id=0`、`mi_missing_in_fts=0`。→ `references/scripts-usage.md` 末节

## [1.9.1] - 2026-11-20（update metadata 引擎层根治后的纪律改写）

### Changed
- 引擎 0.3.27 起 `update()` metadata 默认浅合并（null=删键，`metadataMode:"replace"` 才整包替换），三处「先 get 合并/不传 --metadata/回填全量」纪律改为新语义（SKILL.md 步骤4d/5b/6＋references/pattern-triad.md）；旧引擎(<0.3.27)仍须先 get 合并。
- 事故方法论：「纪律下沉汇聚点」——同型人为失误第二次发生即修工具默认语义，不再加纪律（小龙 11-20 裁定：当前模型靠自觉必复发）。详见 `~/.workbuddy/memory/DETAIL-LEAFMEM-REMEMBER.md`。

## [1.9.0] - 2026-11-19（模式三件套：从「记忆存储」到「可联想的记忆」——小龙指出记忆系统层缺陷后新增）

### Added
- **步骤 4d 模式三件套巡检**：principle/lesson 的「可联想起性」验收——命名模式／`metadata.trigger_context`（功能结构关键词）／`metadata.applicability`（适用边界）；缺项当场补写或列「待提炼」交日终复盘；产物 `runs/pattern_compliance_<date>.json` 含完备率（分母守卫 total=0 标 N/A）。
- **步骤 6 蒸馏产出形态强制**：principle 必须带 `metadata.pattern`＋`trigger_context`＋`applicability`，summary 首句「<模式名>：<规律>」格式——防「蒸馏出大号流水账」。
- **步骤 11b 模式复用观察**：周度统计 `pattern_reuse_count`（新任务显式引用既往命名模式次数）＝提炼有效性**最终证据**；连续两周为 0 ⇒ 改提炼方式非加复盘时长；与日终复盘「模式提炼率」对账（过程 vs 结果）。

### 教训溯源
- 小龙：「既然你已经提到 LeafMem 记忆系统在这方面的缺陷，那就该去完善呀」——此前诊断到存储层缺陷（principle 仅 1.8%）却只在复盘技能补动作，没修存储层。
- 本机实证：8,001 条记忆 principle 147（1.8%）；fail_tracker 建成时未命名「QA 闭环」未标触发情境 ⇒ 11-19 漏复用。**命名模式＋触发情境＝新情境激活锚**，缺之即检索不到。
- 与 10-22「不做独立 L2 信念层」决策的关系：**兼容不推翻**——本步是「M1 条目级最小有效形态」（给既有 principle/lesson 挂模式字段），不是新建 L2 层；三件套与既有 `supports`/`reflectTag` 并存。
- 与 memory_promotion 通道的关系：带 `pattern` 字段的 principle 晋升知识层时**携带触发情境**，使知识层也能按功能结构检索（待晋升消费侧支持，登记非本轮）。

## [1.8.8] - 2026-11-16（覆盖走样门禁 4d + 碎片簇读数字口径）

- 新增步骤 **4d 覆盖走样残留门禁**：判据＝`weekly_scan.py`「1c」段命中数为 0（正文 `[YYYY-MM-DD·` ≠ `doc_date`/文件名日期）。根因＝`remember()` 0.85 模糊合并吞同模板日志节，增量已在 `core/memory.ts` `looksStructuralChunk()` 汇聚点拦截。
- `weekly_scan.py` 新增 `scan_overwrite_residue()` 与 1c 输出段（正例命中/三负例不命中自检）。
- 步骤 5 更正：碎片簇判据字段为 `max_jac`／`is_fragment`，禁用 `maxJac`（缺失键静默取 0，产出权威假阴性，连续四周读数被污染）。
- 实证：82 条存量按正文日期权威修完（1c 归零），76 条 source_file 磁盘核验补正；leafmem 341/341 测试通过 + 负例注入变红。

## [1.8.7] - 2026-11-15（console 设计优化经验节+碎片实证外置）

- 新增「console 设计优化经验」节（后外置 references/console-design-notes.md）：dist 静态同步 md5 纪律/备份提交/布局两铁律（背景空白带=行高差非卡内 gap；卡内空白禁 stretch 硬拉）/空态披露危险操作三判据//v1/stats 裸调用假 0 陷阱/验收三通道。
- 步骤 5 碎片簇实证外置 references/fragment-cluster-evidence.md（正文 token 回预算内）。
- 实证源：11-15 console 五处优化轮（339/339 测试+ego 真实画面）。

## [1.8.6] - 2026-11-14

- 🔴 **(b) 纪律机械化：下沉到 core `remember()`，四写入通道全覆盖**（事故驱动，第三次重犯后根治）。
  - **事故**：raw 自动化任务每晚同模板摘要 `remember`，连续多晚静默覆盖 11-06（`f8ac5aec`）～11-09 条目；11-14 写后 `get` 见 `createdAt` 早于今日才暴露（lesson `77f0f740`）。损害面＝手写摘要层；日级全文由日志回流「文件头」条目独立承载、未丢。
  - **元教训一**：纪律写在文档/SOUL/prompt 里 ≠ 会被执行（(b) 条与 SOUL 6d 早已存在仍连犯三次）。**元教训二（小龙 11-14 追问「MCP 通道会不会漏」后补）**：防线加在哪一层决定它覆盖几条通道——最初只在 CLI 壳层加 `createdAt` 判据，但 **MCP `memory_write` 不经过 CLI**（直连 `dist/bin/leafmem-mcp.js`），CLI 层判据对 MCP 完全失效。「我以为我懂」陷阱：熟悉 CLI 就在 CLI 修，没回到汇聚点。
  - **修法（根治）**：判据下沉到最内层 `src/core/memory.ts` `remember()`——MCP / HTTP（CLI）/ batch / 摄入脚本**四条通道都汇聚于此**（同 §B2 enrichment 放置原则）。四个合并分支（evaluator ignore/update/contradict ＋ legacy threshold-dedupe）写回前统一调 `markMergedOver()`：打 `metadata.mergedOver`（`at`/`mode`/`incomingKind`/`incomingSource`）＋ stderr `OVERWRITE WARNING`。标记随响应返回，任何客户端可机械判「新建 vs 合并」，且能捕获「同日覆盖今日新建条目」这种 `createdAt` 盲区。CLI 壳层保留就近提示（优先读 `mergedOver`、回退 `createdAt`）。四层防线：**L0 core 权威打标＋警告**／L1 CLI 就近提示／L2 prompt 侧 `[leafmem]` 汇报行（M10）／L3 本技能四条纪律。
  - **验收**：`npm run check` exit 0；`npm test` **339/339 全绿**（新增专项用例：合并打 `mergedOver`+stderr 告警、全新创建两者皆无；既有用例断言同步补字段）；`npm run build` exit 0；`launchctl kickstart` 重启服务（防运行进程持旧码）；HTTP 通道 E2E：首次全新写入 `mergedOver=None`、二次同内容写入命中同 id 且 `mergedOver={mode:threshold-dedupe}`；**同日覆盖负例**（`createdAt` 启发式盲区）仍被 `mergedOver` 判据捕获；服务端 `agent-service.err.log` 收到 `OVERWRITE WARNING`；测试条目均已删。备份 `backups/05cli/leafmem-cli.sh.bak-20261114-0855`。细节外移 `references/cli-write-channel.md` §6 ④⑤，正文 (b) 只留判据＋指针（体积 cl100k <10,000）。

## [1.8.5] - 2026-11-09

- 🔴 **4b 判据加固：修「同节同文被 section 命名变异漏判」**（来源＝2026-11-09 周整实测 `executor_dups` 报 0，但库内确有 2 组同文，靠人工归一化验 MD5 才抓到）。
  - **三重成因**，全在归一化层，共同特征是**静默少抓、不报错**：
    ① section 未剥时间前缀——`09:02 外部技能/CLI/模型三线周检（ext-skill-weekly-check）` vs `09:02–09:40 …（… 第 10 次）`；
    ② section 有 `[:40]` 硬截断——两节名前 38 字相同、第 39 字恰为 `）` vs 空格，截断把尾部差异放大成关键差异；
    ③ `_bare` 未去尾部 `---`——v3 写入时本已剔除、legacy 没剔，同段正文差 3 字符（实证 bare 644 / 647）。
  - **修法**：新增 `_sec_key()` 归一到「主标题」（剥时间前缀 → 剥 `（续N）` → 取首个左括号前主干，**不截断**）；`_bare()` 补去尾部 `---`。取主标题而非逐个剥尾部括号，是因为括号内形态太多（编号/耗时/口径），剥不干净会留残括号导致仍不等。
  - 🔴 **section 约束保留，并新增「跨节同文不删」判据**：全库剥壳同文 2 组中，1 组异节（`2209616f`/`9ecb7a23`——`每日知识运营 #61` 与 `今日一览` 各记同一段哨兵结果，`chunk.span` 首尾相接 1370-1730 / 1730-2090）属**源文档合法重复**，删掉会丢失「该段在两节都出现」的结构信息。**去掉 section 约束就会误删它**。
  - **验收**：新增 `scripts/test_executor_dups.py` 固化回归（T1 已知正例／T2 空输入／T3 跨节零误伤／T4 阵容守卫＋可选新旧对照）。实测：新逻辑 2 组、旧逻辑 0 组（**证明改动非 no-op**）、跨节 0 组、空输入不崩，RESULT=PASS；真库复跑 `EXECUTOR_DUPS=0`。
  - **体积**：SKILL.md 仅改判据一行＋指针，细节全落 `references/step4bc-dedup-and-kind-gates.md` §1.3 / 1.3b / 1.3c；cl100k 9,958 → 9,988（<10,000，P1=0）。过程记录：首版改动曾写到 10,024 触发 P1「基线外新增」，压缩判据行与参考段元描述后回到 9,988——**本技能已几无余量，下次加段前必须先算 token**。

## [1.8.4] - 2026-11-03

- 🔴 **新增步骤 4b「双执行器同文重复」与 4c「非标准 kind 门禁」**（事故驱动：2026-11-03 哨兵转交遗留项处置）。
  - **4b 根因**：daily md 被两个执行器回流——语义层日更 13k1c（legacy 无 `chunk.span`）与哨兵 05:30（v3 带 span），两套 state 互不可见。**全文 SHA256 判不出**（面包屑格式不同：`[日期·标题]` vs `[日期·标题·序/总]`），只能剥壳后判。上一版 SKILL 的删除动作只消费「1. 真重复」段，而这类重复落在「3. 跨日近重复」段 ⇒ **报告了却无人处置**，10-02 周整清 90 条、11-03 又长 28 组。修法＝`weekly_scan.py` 新增 `scan_executor_dups` 段（同 `source_file` + 同 `section` + 剥壳正文 md5；**限定 section 以免误伤「不同节引用同一段话」的合法情形**），自动算出 `keep_id`（带 span 的 v3）与 `drop_ids`，SKILL 明确「保留 v3、删 legacy，反向保留会丢溯源能力」。
  - **4b 架构侧**：13k1c 已改为调用 `~/projects/leafmem/ops/ingest-daily-logs.py` 瘦封装、共用 `~/.leafmem/daily-ingest-state.json`。🔴 关键订正：仅加「库内正文指纹兜底」不够——兜底是**先到先得**，先跑的 legacy 劣质版占位会挡住后跑的 v3 优质版（**质量倒挂**）。业界幂等标准是「稳定 content hash + 在写入处约束」，**统一写入口优于兜底拦截**。
  - **4c 判据**：允许清单六种（`lesson/preference/decision/note/experience/principle`），`BAD_KIND` 必须＝0。**不是整洁问题而是通路问题**——`kind` 决定该条走哪条数据通路：`reflect` 只从 `lesson/decision/note` 蒸馏原则（`memory.ts:708`）、`profile` 只读 `preference/identity`（:891）、`principle` 召享有固定加权（:1034）；写错 kind ＝ 永远进不了对应通道 ＝ 内容静默失效。实证：10-30 两条 S9 结论写成 `finding`，连续 3 个周整周期未处置。（清单已于 2026-11-29 订正为八种，见 1.12.2）
  - **验收**：终态 `executor_dups` 28→0、`exact_dups` 15→0、`BAD_KIND` 2→0；负例注入 5 例（同节同文→检出 1；异节同文→0；同节异文→0；非 daily→0；空输入→0）证明判据非恒真。存量 29 条先归档（88KB 定向备份 + 104MB 整库快照，`quick_check=ok`）后删除，验证待删 28 条零含 span。

## [1.8.3] - 2026-10-20

- 🔴 **体积余量专项：正文 cl100k 9,959 → 9,429 token（−530，余量 41 → 571 token）**。1.8.2 交付后该技能距 10,000 预算仅剩 41 token，任何一次正常追加都会撞 P1——属「随时越线」而非「已越线」，本轮按渐进式披露纪律提前腾位。
  - **外移**：`## 示例（examples）` 整节（396 字符）→ 新建 `references/examples.md`（含碎片整合正例、前缀聚类误删反例），正文留一句可执行边界「先存档 → 写入成功 → 再删原条」＋指针。
  - **压缩**：参考文件索引表（12 行描述）与步骤 12 产物落点段，改为一句话式；**判据与禁写路径全部保留**（`find ~/WorkBuddy/outputs -maxdepth 1 -type f` 只应见 `CLASSIFICATION_RULES.md`）。
  - **零丢失核验**：11 条 NEVER/MUST/SHOULD 全部在位；关键锚点全域 grep 命中——`recall_return_contract`、`remember_overwrite_hazard`、`三不碰`、`PRESERVE HISTORY`、`NO COMPUTATION`、`ORPHANS`、`parentId`、`scope 铁律`、`九规则`、`强制检查点` 均为 1–3 个文件命中，无消失项。
  - 门禁：`check_skill_size.py` P0/P1=0（P2 提示保留）；`check_skill_metadata.py --strict-xml --strict-changelog` 通过；已建 `skill_edit_guard` 快照，后续改动可校验锚点丢失。

## [1.8.2] - 2026-10-20

- 🔴 **步骤 5b 补「该不该拆」的判定维度，防每周对同一批合法长文反复分析**（来源＝10-20 每日哨兵报告被用户追问「这 7 条超长是否该处理」）。原文只有「content>4000 触发、≥5,500 高危」的长度口径，没写清「长 ≠ 该拆」，实际后果是每周对固定 7 条（4332–5318 字符）重复说明一遍。
  - 判据三分：`合法长文` 只是长度事实（`⚠️畸形(content==summary)` 才是缺陷）；真需拆＝≥5,500 **或** 一题多族的合并磁石；单主题长文与**过时 runbook 型**（加 `已被替代` 标注后走步骤 8 降权）不拆。
  - **落点分工**（体积纪律）：正文只留一行判据＋指针，完整判据表、2026-10-20 基线 7 条（4332–5318，全 `合法长文`）与已知待降权项外移至 `references/step5b-long-entry-split.md` §1.0。首版直接写进正文曾把 cl100k 推到 10,243（超 P1 预算 243 token），压缩后 **9,959 / 10,000** 通过。
  - 同日另修：`~/.leafmem/backups/backup-stderr.log` 的 2 行 08-12 旧路径报错系陈旧残留（mtime 冻结于 08-12，plist 已改指 ops/sqlite-backup.sh），已归档 `~/WorkBuddy/backups/02mem/` 并清空，哨兵不再每轮解释其来源。

## [1.8.1] - 2026-10-19

- 🔴 **步骤 6 修正一处「文档与实测不符」的反查说明**（来源＝本轮周维护真实踩坑）：原文让用 `leafmem-cli get <短id>` 反查 lesson 完整 UUID，但 **`get` 只认完整 UUID**——传 8 位短 id 返回 `{"error":"Memory not found"}`，症状酷似「条目已被删」，本轮为此多花 2 次调用。改为 `sqlite3 … WHERE id LIKE '<8位>%'` 前缀反查，并在正文标注该症状与误判风险（规则＋反例同处）。属一行级修订，正文体积基本不变（9,873 → 9,859 token 实测仍在 P1 预算内）。

## [1.8.0] - 2026-10-12

- 🔴 **P1 体积越线专项修复：渐进式披露重构**（承接 1.7.1 登记的未修项）。`check_skill_size.py` 报 **cl100k 11,554 token ≥ 预算 10,000**，溯源 10-11 的 v1.7.0 新增整段步骤 5b（1,199 token）。按 `skill-maintainer/references/per-skill-slimming-sop.md` 执行，**先取证后下刀**：
  - **三处引用耦合取证**（SOP 第 2 步，缺一即假阴性）：① 文件系统 `grep -rln` 全库 —— 命中方全是 CHANGELOG／baseline／历史日志，非消费者；② 🔴 `~/.workbuddy/workbuddy.db` 的 `automations` 表 —— 命中 **`canary-weekly` 自动化任务（ACTIVE；任务 ID 前缀沿用旧品牌命名）**，读 prompt 原文确认它是**按 ①–⑦ 顺序整份顺序执行、不按锚点消费**；③ KLXZ 侧 `~/.kunlunxiaozhi/workbuddy.db` —— 无同名任务。据此排除「按锚点消费的段外移＝净负」风险。
  - **模式 B 外移**（非模式 A 路由化：单关注点技能里混入了「少数场景才用」的通道与用法细节）：新建 4 个 reference，正文留「指针 + 何时读 + 不读的后果」——
    | 外移内容 | 去向 | 正文保留 |
    |---|---|---|
    | 步骤 1 CLI 写入通道/task_append/recall 契约/remember 事故全记录 | `references/cli-write-channel.md` | 四条写入硬纪律 + 读通道口径判据 |
    | 步骤 5b 完整执行序列（覆盖度扫描判定表→回写参数→验证收尾） | `references/step5b-long-entry-split.md` | 四条硬门禁（含零丢失 ORPHANS=0） |
    | 步骤 7/8 自动化会话 MCP 通道（active_distill/decay/Bearer 鉴权/scope 空快照） | `references/mcp-channels.md` | scope 形态硬规则 + 分节合并语义 |
    | 4 个只读脚本 + ops 工具的完整用法与输出判读 | `references/scripts-usage.md` | 12 行职责索引表（文件/职责/用在哪一步） |
  - **判据留在正文**（SOP 硬纪律 2）：带日期与事故编号的 `name=recall_return_contract` / `name=remember_overwrite_hazard` 两个 **P0 具名契约**及其判据**全部保留在步骤 1 正文**，只把叙事与通道细节外移；四个步骤的硬门禁逐条留正文。
  - **结果**：正文 **11,554 → 9,709 token（−1,845，−16.0%）**、272 → 277 行（refs=4）、P1 清零。⚠️ 余量仅约 290 token，**下次加段前须先看 `check_skill_size.py --skill leafmem-maintenance`**。
  - **三重验证**：① `check_skill_size.py` exit 0（P0=0/P1=0）＋ 编辑守卫「能力零丢失」通过（锚点 44→51、纪律条数 10→10 无骤降）；② 内容零丢失 diff —— 39 个关键证据串全域（正文+references）保留，改前存在现消失项 **0**，章节标题无丢失；③ 4 个 reference 死链自检全通、>100 行均带 TOC、引用深度 1 级。
  - 🔴 **过程中被编辑守卫抓出的真实丢失**（已修，值得记）：改写步骤 1 时我把两个 P0 契约的 `name=` 具名前缀删掉了，守卫报「锚点丢失 6」。逐项核查发现 4 项是假丢（`routes-memory`/`routes-console`/`tags_json`/`task-detail` 仍在 references，仅因被我加反引号包裹不被裸词形态识别），**2 项是真丢**（契约名消失）—— 已恢复。**判据：外移/改写纪律段时，具名契约 ID 属能力标识，不属可压缩的叙事。**

## [1.7.1] - 2026-10-12

- 🔴 **步骤 12 新增「产物落点」段**（来源＝2026-10-12 小龙当场纠正的一次真实违规）。事故：本轮周维护把周报文件写到了 **`~/WorkBuddy/outputs/` 根目录**（`leafmem-weekly-report-20261012.md`），违反 `outputs/CLASSIFICATION_RULES.md` 的一级目录结构（**根目录只允许 `CLASSIFICATION_RULES.md`**）。根因＝技能与自动化 prompt **均未规定周报产物落点**，宿主临时自拟路径，且**未先读分类规则文件**（该文件明写「每次向 outputs/ 写入任何内容前，必须先读取本文件」）。三处按「规则＋反例＋判据」成对固化：
  (1) **规则**：需落盘周报时，落点固定为 `~/WorkBuddy/outputs/报告/leafmem-weekly-report-{YYYYMMDD}.md`（周报属规则中的「状态报告、日/周报」类；同类先例＝`报告/weknora-health/`）；**写前必读** `outputs/CLASSIFICATION_RULES.md`。
  (2) **反例（含确切症状）**：❌ 写 `outputs/` **根目录** —— 根目录只容忍 `CLASSIFICATION_RULES.md`（及 macOS `.DS_Store`），任何其它文件即违规散落；❌ 写 `outputs/项目/leafmem-productization/runs/observation/` —— 该路径 2026-09 起**已失效**，目录内只剩 `leafmem-observation-log.jsonl.legacy`／`.stale-20260810`／`weekly-judgment.md`（末条 2026-09-03），观测数据已改落 `~/.leafmem/observation/leafmem-observation-log.jsonl`。
  (3) **判据**：写入 `outputs/` 后跑 `find ~/WorkBuddy/outputs -maxdepth 1 -type f`，输出**只应**为 `CLASSIFICATION_RULES.md`（＋`.DS_Store`）；出现其它文件即落点错，当轮纠正。
  - 另：`default` 分支（无整理动作且观察全绿）**不落盘文件**，避免制造无价值产物。
- 处置：违规文件已 `mv` 至 `~/WorkBuddy/outputs/报告/leafmem-weekly-report-20261012.md`，`outputs/` 根目录已复检为干净。
- 🟠 **如实登记既有 P1（非本次引入）**：体积门禁 `check_skill_size.py` 报本技能 **token 11,790 ≥ 预算 10,000**（P1）。**归因取证**：对 1.7.1 编辑前的备份跑同一门禁得 **cl100k 11,284 token**，同样越线 ⇒ 越线**先于本次编辑**存在；溯源 10-05 周检记录为「size 无 P0/P1」，10-11 的 v1.7.0 新增整段**步骤 5b** 后越线，本次编辑再 +506 token。**未在本轮修复**：本条改动为针对性小修，把 280 行 SOP 压回预算需做渐进式披露重构（外移长细则至 `references/`），属独立任务，留待专项。**下轮技能门禁周巡检会复现该项**。

## [1.7.0] - 2026-10-11

- 新增**步骤 5b：长谱系条目拆分**（content 逼近单条 6,000 上限的无损拆分 SOP）。来源＝2026-10-11 每日只读哨兵任务中经小龙授权的一次实操：一次处置 3 条「合并磁石」（`9c2cd747` 5,996 / `5b540c89` 5,905 / `fcdcc15d` 5,857 字符），外置 8 条 kind=lesson 原子条目（`a69af85e`／`22a5e50b`／`80bd1d00`／`76c3a478`／`c22cb288`／`135da296`／`95bd8078`／`40f00c10`），父条目降至 2,294／2,744／1,671 字符；三族零丢失取证 ORPHANS=0、FTS 与镜像三源一致（2,171）。三处按「规则 + 反例 + 判据」成对固化：
  (1) **前置覆盖度扫描**——为每个语义段取特征串做全库 LIKE，命中只含本条 ⇒ 独有须外置；含他人 ⇒ 索引指向既有 id、不复制（避免制造重复）；
  (2) `parentId` 必须取**完整 36 位 UUID**——本轮实证记错一组（写成 `62d1`，真值 `c6d1`），与 1.6.1 前 supports 短 id 事故同源；
  (3) 🔴 **零丢失门禁 ＝ 全库扫描，不是只查索引池**——首版只比对「父+子+兄弟」索引池即宣布完成，4 个特征串实为**真丢失**（`史/理/硬/路`、`歷/處/網`、`is ambiguous`、`29/29` 全库 0 命中），回补进对应子条目后才归零。
- 修正 `<LeafMem 安装目录>` 路径口径：实测安装目录 ＝ **`~/projects/leafmem`**；技能旧文所记 `npm root -g`/@xdragonjia/leafmem 下**无 ops/ 与任何脚本**（按旧路径执行 mirror-sync 会报"脚本缺失"）。步骤 9/10/11 动作与 references 已统一改写。
- 顺带发现（**未修，登记待办**）：`~/.leafmem/mirror` 在本次前已 **6 天未刷新**（2,069 条 vs 库内 2,171，差 102 条）——镜像同步未被任何周期性任务覆盖，降级兜底会失真，需评估是否并入周维护步骤 9 的常态化触发。本次已手动刷新至三源一致。

## [1.6.2] - 2026-10-05

- 脚本归一：新增 `scripts/archive_dump.py`（步骤 3 全量存档的标准实现，只读 sqlite + 回读校验，输出 ITEMS/ALL/FTS/SIZE/VERIFY 五项）。此前每周的存档都是临时内联 Python，无固定实现、无内置回读校验——而步骤 3 是唯一的 🔴 STOP 检查点，理应由确定性脚本承载。步骤 3 动作改写为直接调用脚本，并补「VERIFY 不过 → 中止全部删除类步骤」的显式分支；references 同步登记。

## [1.6.1] - 2026-10-05

- 两处实测细节补录（均来自 2026-10-05 周度维护的走弯路现场，按「规则+反例」成对固化）：
  (1) 步骤 7 补 **scope 参数形态硬规则**：`GET /v1/governance` 必须走 `?scope=agent:workbuddy`；传 `?scopeType=&scopeId=` 或省略 scope 时服务端**不报错**，而是返回**空快照**（`profile.present=false`／`sections=[]`／`principles=0`／`stats.principleCount=0`／`totalRecallCount=0`，唯 `entityCount` 仍是全局值）——症状酷似「画像与原则全丢」，本轮花 2 次调用才定位。判据：`stats.principleCount` 与步骤 2 的 `kind='principle'` 计数不一致时，先怀疑 scope 形态而非数据。
  (2) 步骤 10 补 **画像分节计数口径**：observation.py 的 `profile_sections` 用 `content.count("## ")` 子串计数，会多算正文内的标题字面示例（本轮实测脚本 28 vs 治理接口真值 27）。引用分节数一律以治理接口 sections 数组长度为准，脚本值仅供环比。

## [1.6.0] - 2026-10-03

- XML 外壳退役：正文重写为纯 Markdown（结构规范化，零内容丢失）——删除 `<?xml?>` 声明、`<skill>` 包裹与 `<metadata>` 块（date/type/agent_created 并入正文首行元信息说明），顶层 XML 段转为 `## ` 标题并保留锚点字面量（identity_note / error_handling / failure_criteria / fallback_strategy / output_format），嵌套标签转为 MD 列表/加粗，正文逐字保留，`&lt; &gt; &amp;` 反转义回原始字符。frontmatter 仅 version 1.5.1→1.6.0，description 逐字未动。编辑守卫 verify 通过（锚点 6/规则ID 0/触发词 30/路由 0 四项零丢失）。

## [1.5.1] - 2026-10-03

- 渐进式披露：`<notes>`（2,209 tok）外置。

## 正文 `<notes>` 外置留档（2026-10-03）

<notes>
    <note id="2026-10-02">v1.5.0：新增步骤 2b「残留任务闭环清扫」+ scripts/stale_task_sweep.py。实证：控制台任务上下文滞留 9 条 active + 1 条非法 "done"（均为 09-15~10-02 期间自动化会话收尾未补 status 所致，主流程实际均已完成）。双根因：① 流程性——闭环靠收尾显式 task_append，中断/超时即滞留，本步骤为常态化兜底；② 产品性——handler.ts status 裸类型断言无运行时校验，已修（leafmem commit aba363b：枚举校验 + 回归测试，非法值报 -32602）。当日 10 条已全部闭环，复验 475/475 completed。</note>
    <note id="2026-09-28">v1.4.5：补齐两处实测细节。① 步骤 7 复验通道的**鉴权口径**——`GET /v1/governance` 只认 `Authorization: Bearer &lt;apiKey&gt;`，`X-API-Key` 头会被拒（返回 `Missing or invalid API key`，此前未记录，本周实测 4 次调用才定位，属可复用的操作性缺口；apiKey 在 `~/.leafmem/agent-service.json`）。② 收尾留痕的机械事实——`memory_write action=commit`（agent + sessionId + rollingSummary）会写入**恰好 1 条 session note**（本周实测 1955→1956），故镜像必须排在 commit **之后**，否则留 1 条差（与步骤 9 既有规则互相印证）。另：`scripts/leafmem_mcp_call.py` 是 Python 脚本，**必须用 python3 调起**（误用 bash 会报 `import: command not found`，症状酷似脚本损坏）。</note>
    <note id="2026-09-21">v1.4.3：把步骤 4/5 的判定从「人工抽样目视」升级为**量化判据**——新增 `scripts/weekly_scan.py`（只读，一次输出真重复 / 碎片簇+簇内 3-gram 凝聚度 / 跨日近重复 / 超长畸形 / 蒸馏候选+supports 断链五类信号）。步骤 5 立规：仅 maxJac ≥ 0.55 的候选簇才算真碎片簇（2026-09-21 实证 98 簇中 97 簇 &lt;0.55，唯一 0.610 者经内容审查为版本演进链应按 PRESERVE HISTORY 保留）。此前周维护结论形如「44 簇经人工审查全为独立记忆」，不可复核也无法跨周比较；改为脚本量化后结论可复现、可对账。同类判据纪律：近重复检测用 3-gram 倒排索引（1800+ 条秒级），朴素 O(n^2) 全量集合交集在本机跑不动。步骤 9 同步补执行顺序规则：镜像须在含 commit 在内的全部写入之后跑，否则留 1 条差（本轮实测 1832→1833）。</note>
    <note id="2026-09-14">v1.4.2：打通自动化会话的 MCP stdio 通道（步骤 7 画像刷新 / 步骤 8 decay）——active_distill 与 organize 类动作仅实现在 src/mcp/handler.ts，HTTP 面（routes-memory / routes-console）不暴露，此前周维护只能"跳过"；现以新增的 scripts/leafmem_mcp_call.py 按 mcp.json 配置启动临时 stdio 进程调用（initialize + tools/call），与常驻服务共享同一 sqlite、不冲突。2026-09-14 实测：画像 18→21 分节（merged=3，updatedAt 刷新为当日）、decay scanned=1601 / decayed=0（与 observation 的 decay_candidates=0 互相印证）、用 HTTP /v1/governance 复验通过。同时把「画像 14 天新鲜度」与 observation 的 [WARN] 显式挂钩为步骤 7 的触发信号。</note>
    <note id="2026-09-07">v1.4.1：步骤 6 新增 🔴 must——principle 的 metadata.supports 必须存完整 36 位 UUID（禁止短 id）。2026-09-07 周度维护实测：3 条新 principle 的 supports 误用 8 位短 id，observation.py 报 ALERT「12 个 supports 指向不存在记忆」（supports_missing=12）；CLI update 全量回填完整 UUID 后复验 supports_missing=0。同时记录 PATCH metadata 为替换语义（需连 reflectedAt/reflectTag/lastRefreshedAt/projectId 一并回填）。</note>
    <note id="2026-09-03-v14">v1.4.0：新增步骤 11 实体词表巡检——实测发现 strict 抽取器下实体增长完全依赖词表人工更新（leafmem 本身在 145 条记忆中出现却因不在词表而无实体）；判断清单加 f 项（entity_count 停滞检测），巡检含词表更新与存量增量补链方法（幂等三接口，只加不删，--dry 先行）。</note>
    <note id="2026-09-03">v1.3.0：并入原「周度观察+飞书提醒」开发期任务的持久机制——新增步骤 10 周度观察（observation.py --mode weekly 确定性采集 + 周环比五项判断），报告步骤升为周报口径（有动作/有观察异常才推送）；observation.py 同期通用化（scope 自动探测、随 npm 包分发）。排除场景措辞同步（每日观测采集→每日健康哨兵）。</note>
    <note id="2026-08-24">蒸馏节流补充（实测）：候选主题按 tags 聚类 ≥3 条 lesson 后，还必须与已有 principle 的 tags/content 比对覆盖——即使 principle 的 reflectTag 为空，只要其内容已覆盖候选主题（如 52567dbb 已覆盖飞书卡片 schema 2.0 note/ud_icon 坑，导致 ai-news-pusher 主题跳过），就不重复蒸馏；08-24 从 4 个候选主题（auto_collect/external-skill-updater/ai-news-pusher/公众号）蒸馏 2 条。</note>
    <note id="2026-08-10-v12">v1.2.0：明确 consolidation.js 已被本技能替代（其硬依赖的 DEEPSEEK_API_KEY 已移除，脚本不可运行）；supports 断链清理由 forget() 内置级联覆盖，无需脚本兜底。</note>
    <note id="2026-08-10">v1.0.0 首版：Phase 9 收编每周健康检查的整理职责；宿主模型蒸馏免付费 key；每周节奏。</note>
    <note id="2026-08-10b">v1.1.0：按 skill-creator 标准重构为 XML v2.0（author/三段式 description/10 标准模块/checkpoints/never-因为-替代格式）。</note>
  </notes>