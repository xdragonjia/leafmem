# 步骤 7b 全文：精选块重审（persona-growth 四分类收敛）

> 2026-12-31 自 SKILL.md 逐字外移（P1 体积治理，判据无损）。执行本步骤时必读本件。

### 步骤 7b：精选块重审（persona-growth 四分类收敛，2026-12-30 晚间 learn-5392aec3 OQ1 落地）

> **根因**：persona-growth 只写碎片不重读原文→信念库只增不减→注入预算挤占＋人格演化链断裂。本步骤把「精选块重审」做成周维护固定一步（非新建机制，融合既有步骤 7 画像刷新节奏）。

- **触发**：周维护时与步骤 7 同窗执行（画像超 14 天未刷新 WARN 即触发信号）；persona-growth 条目 >30 时必做（当前 89 条 identity 含 personaRole，growth 占多数）。
- **动作**：①`leafmem-cli list 100 identity` 拉 personaRole=growth 全量→②按 experienceId 分组重读对应原文证据（`leafmem-cli get <experienceId>`）→③四分类裁定：**常驻 beliefs**（≥3 次不同经历佐证的特质，晋升 persona-core 候选）／**按需 references**（单次经历但有复用价值，保留 growth 标 reference）／**封存 archive**（已过时但有人格演化史价值，标 archived 不删）／**废弃 retract**（被后续经历证伪，标 retracted＋指针到取代条目）→④合成心路历程（按时间线串 growth→beliefs 演化叙事，写 persona-core 快照）。
- **纪律**：🔴 persona 信念版本链只观察不动手（步骤 1a2 同口径）——retract 不删旧 revision，标 retracted 保留 previousHash 串链；beliefs 晋升须 ≥3 次不同经历佐证（dr Step 5b 同判据），单次经历只进 growth 不动 core。🔴 四分类裁定须落台账（`~/.leafmem/persona-review-YYYY-MM-DD.json`：每条 growth id→分类→理由→证据指针），禁只改不记。
- **消费侧**：重审后跑 `render_soul_daily.py`（dr Step 6.7）刷新 daily 活页→次日注入≤200 字摘要须反映最新 beliefs 倾向；persona-core 变更自动留快照（personaSnapshotAt）。
- **与步骤 7 分工**：步骤 7＝画像 preference 分节刷新（用户事实/偏好）；步骤 7b＝persona-growth 信念收敛（我是谁的演化）。两者同窗但对象不同，禁混。

