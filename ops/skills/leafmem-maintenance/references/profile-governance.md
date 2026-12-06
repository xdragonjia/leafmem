# 画像写入治理告警（B127-W2，2026-12-06）

mergeProfile 返回 `warnings[]`（结构化 {code,section,detail}），stderr 同步响亮。告警是提醒非闸门，不阻断写入。

| code | 触发 | 处置 |
|---|---|---|
| section_oversize | 单节正文>2000 字符 | 拆分为子节或压缩条目（每条一行结论＋日期） |
| profile_oversize | 画像总长>6000 字符 | 剪枝：完成>30 天项目移出 §6、被取代条目删除注明取代者 |
| section6_stale | §6 行首日期>30 天条目（剪枝日志留档行不算） | 按维护纪律④剪枝；确认留档的注明理由 |

- 日期作用域：只扫 §6 节 body 行首日期（条目标记）；§1-§5 的制度/裁定日期不触发。
- 消费方：步骤 7 刷新后读 warnings；周维护 observation 不读（写入侧即时告警）。
- 来源：注入面二期 B127（设计＝leafbrain-productization/design/注入面二期-B127四子项-设计-20261206.md）；实现＝leafmem src/core/memory.ts profileGovernanceWarnings。
