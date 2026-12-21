# 画像写入治理告警（B127-W2，2026-12-06）

mergeProfile 返回 `warnings[]`（结构化 {code,section,detail}），stderr 同步响亮。告警是提醒非闸门，不阻断写入。

| code | 触发 | 处置 |
|---|---|---|
| section_oversize | 单节正文>2000 字符 | 拆分为子节或压缩条目（每条一行结论＋日期） |
| profile_oversize | 画像总长>6000 字符 | 剪枝：完成>30 天项目移出 §6、被取代条目删除注明取代者 |
| section6_stale | §6 行首日期>30 天条目（剪枝日志留档行不算） | 按维护纪律④剪枝；确认留档的注明理由 |
| injection_budget_exceeded | 🔴B311（12-21）：真实 formatProfileForInjection 收放后 §1-§5 有节被挤出（cap 3800，写入侧对消费侧同一预算核；§6 设计内不注入不算） | **当场处置禁留过夜**：把已在技能/ENV 有权威承载的细则压成一行指针（先逐条 grep 承载核实再压，铁律 §3 不动），直到五节全收；压完复跑 formatProfileForInjection＋真实 /v1/recall（context.agentIds 形态）断言五节到达。先例＝12-21 §4 四条压指针 4979→4665，五节全收 3731/3800 |

- 日期作用域：只扫 §6 节 body 行首日期（条目标记）；§1-§5 的制度/裁定日期不触发。
- 消费方：步骤 7 刷新后读 warnings；周维护 observation 不读（写入侧即时告警）。
- 来源：注入面二期 B127（设计＝leafbrain-productization/design/注入面二期-B127四子项-设计-20261206.md）；实现＝leafmem src/core/memory.ts profileGovernanceWarnings。

## 画像瘦身与节标题陷阱（2026-12-20 第九轮教训回流，B306 补）

**规则（两条，改画像前必读）**：
1. 🔴 **mergeProfile 按「节标题全等」替换——改节标题一个字＝新建节非替换**。修订既有节时标题必须逐字保持；确需改标题时须预见旧节变墓碑。🔴 **墓碑当场清，禁排期等待（12-21 小龙纠正「没有现成 CLI ≠ 你没有能力」）**：mergeProfile/buildProfile 均非唯一通道——宿主可直接经引擎正规写接口删节（`ActiveMemoryManager.write`，dist/active/{manager,store}.js，与 MCP active_distill 同一 store.put 汇聚点），流程＝sqlite 导出备份→Python 按节剔除墓碑＋零丢失断言→写前核库内仍等于备份基线（防并发覆写）→write→回读断言墓碑消失＋formatProfileForInjection 消费侧复跑。先例＝B305 12-21 当场闭环（备份 backups/02mem/profile-b305/）。禁把「无 remove_section op／无 DEEPSEEK_API_KEY／HTTP 无写路由」当不可做理由——那是单通道视角，引擎 API 就是正规通道。
2. 🔴 **画像注入预算是第二截断面**（3,800 字符，§3 硬顶 7,600）：文件变小≠注入变全——§3 硬保留，§2/§5 按优先级整节收放；瘦身后必须用真实 `formatProfileForInjection` 跑消费侧断言（§3 八条铁律逐条在注入输出中可见），禁只对磁盘全文对账。§3 到达率指纹（profile_s3）依赖「## §3」标题存在，瘦身禁改节标题（与规则 1 同源）。

**反例（曾怎样错）**：2026-12-20 画像瘦身把 §2 标题加后缀「（…此处只留索引）」，mergeProfile 判为新节追加，旧 §2 变 61 字符墓碑节占注入预算；且 §5 被注入预算跳过——磁盘全文对账全绿但消费侧缺节，靠 formatProfileForInjection 六断言才发现（§5 有 ENV 等效承载判无损，墓碑落 B305）。

**排错表（症状→处置）**：

| 症状 | 根因 | 处置 |
|---|---|---|
| 画像出现两个同名/近似名节 | 节标题改动触发「新建节」 | 保权威节；墓碑节**当场**经引擎写接口删除（规则 1 流程：备份→剔节断言→防并发基线核→write→消费侧复跑），禁排期到周维护 |
| 「删不了/没有接口」结论 | 只查了 CLI/HTTP/MCP 单通道，漏了引擎 API | 我就是引擎维护者：dist/active/manager.js ActiveMemoryManager.write 即正规通道；先备份再写，可回滚即自主执行 |
| 磁盘瘦身达标但会话注入缺节 | 注入预算整节收放（第二截断面） | 跑 formatProfileForInjection 消费侧断言定位被跳节；核该节有无等效承载（技能/ENV），无则提优先级或再瘦身 |
| §3 铁律到达率指纹消失 | 「## §3」标题被改 | 恢复标题逐字原样；指纹判据依赖标题存在 |

**教训①「注入渠道盘点先于单文件瘦身」**（同一判据多通道副本时先枚举全部注入面裁定唯一权威份）归属 neat-freak K 五查⑤通道权威面（`soul-expression-density.md`），本文件不重复承载。
