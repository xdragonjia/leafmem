# ops/ — LeafMem 运维脚本（产品化收编，2026-08-10）

此前这些脚本散落在 `~/WorkBuddy/scripts/` 与 `~/WorkBuddy/backups/`，
不在 git 版本控制内。收编后 **本目录是唯一事实源**，部署位置用软链接，
改这里即改全部（自动化/launchd 引用的路径不变）。

| 文件 | 职责 | 调度方 |
|------|------|--------|
| `consolidation.js` | 已退役：语义整理由 `ops/skills/leafmem-maintenance/` 的宿主模型流程承担；归档保留于项目档案，不在公开分发包 | 不再调度；独立镜像备份可手动执行 `mirror-sync.js` |
| `observation.py` | 只读治理指标采集 + 告警（含 supports 断链检测） | 每日观测/周度观察自动化 |
| `mirror-sync.js` | 导出全量记忆到 `~/.leafmem/mirror/`（MCP 降级兜底） | 可手动跑；勿把镜像误放公开分发目录 |
| `sqlite-backup.sh` | SQLite 每日 .backup + 7 天轮转 | launchd 每日 03:15 |
| `launchd/com.leafmem.sqlite-backup.plist.template` | 备份任务的 launchd 模板（__LEAFMEM_HOME__/__LEAFMEM_REPO__ 占位符，部署时替换） | 部署于 ~/Library/LaunchAgents/com.leafmem.sqlite-backup.plist |
| `launchd/com.leafmem.agent.plist.template` | 常驻服务 plist 模板（Key 为占位符，不入库） | install-agent-plist.sh 注入后部署 |
| `launchd/install-agent-plist.sh` | 从模板注入 mcp.json 中的 API Key 并 bootstrap 服务 | 手动执行 |
| `publish-audit.sh` | 发布卫生审计：密钥/个人数据/数据文件/软链/marvmem 残留，发现即阻断 | npm prepublishOnly + CI + 手动 |
| `check-purpose-text-overlap.mjs` | 真实浏览器文字 Range 跨列重叠探针；含非空/长 ID 守卫，重叠或页面失败 exit 2 | 动机层 UI 改动后手动运行；不能用单元格矩形代替 |
| `backfill-entity-links.mjs` | L1 索引覆盖回填：孤岛记忆补实体链接（extractor→tags/标题/路径兜底→gap 登记），人群守卫 | leafmem-maintenance 步骤 11（词表巡检后） |
| `entity-relink.mjs` | 词表更新后存量记忆增量补链（只加不删，三接口幂等） | leafmem-maintenance 步骤 11 |
| `llm-relation-batch.mjs` | **L2 关系语义层离线 LLM 批处理**：高价值记忆抽因果/派生/取代/前置/引用边；断点（memory_id＋content_hash）＋run.lock＋dry 独立 progress＋质量闸（端点 kind 黑名单/泛词/evidence 含两端点名/conf 封顶）＋gap 登记＋写入增量守卫 | leafmem-maintenance 步骤 11（月度或语义边零增长触发）；首批手动 |

### 关系批处理运维要点（2026-12-04）

- 状态目录 `~/.leafmem/relation-batch/`：`progress.json`（正式断点）／`progress-dryrun.json`（试跑，互不污染）／`relation_gap.json`（invalid 登记，须复核防闸误杀固化）／`report-<date>.json`／`run.lock`。
- **判据**：`edgesInserted>0`（过闸边数≠新增数＝幂等假 ok，exit 2）；`coveredMemories` 上升；`edgesInserted ≤ edgesWritten` 对账。
- **禁并发**：手动跑与周任务重叠会 exit 2；确认前进程已死再删锁。
- **重跑语义**：content_hash 变→先 `clearRelationsByOrigin` 清本通道旧边再写新边（防旧文本错边并存）；手工边（origin NULL）与 co_occurs 不动。
- 设计＝`leafmem-productization/design/关系语义层-离线LLM批处理设计-20261204.md`（含独立评审 P0×3＋P1×8 整改）。

## 部署位置（安装产物或软链接，勿在部署位置直接改源码）

```
~/.leafmem/leafmem-cli.sh ← 安装器从 ops/leafmem-cli.sh 复制并校验
~/WorkBuddy/scripts/leafmem_observation.py    → ops/observation.py
~/WorkBuddy/scripts/leafmem_sqlite_backup.sh  → ops/sqlite-backup.sh
```

## 历史教训（2026-08-10 审计发现）

1. **镜像断链**：旧品牌时代的镜像同步脚本仍 import
   旧仓库并读旧品牌的数据库（冻结在 730 条），
   导出的镜像与活库（753+）悄悄分叉，而 SOUL.md 承诺的降级路径
   `backups/leafmem-mirror/` 根本不存在。→ 由 `mirror-sync.js` 修复。
2. **脚本无版本控制**：v8.1 级联清理等改动没有 git 历史可查。→ 收编入仓库。
3. **教训：产品化后任何支撑性脚本/配置都必须入仓库**；部署位置用软链或
   模板，避免"仓库一份、外面一份、互不知道"的漂移。
