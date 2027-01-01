# 🍃 LeafMem

> 面向 AI Agent 的分层长期记忆引擎 —— 让 Agent 写得下、理得清、召得回，最终用记忆高效完成任务。

<p align="center">
  <img alt="tests" src="https://img.shields.io/badge/tests-445%20passing-16a34a">
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D22.13-5b6675">
  <img alt="license" src="https://img.shields.io/badge/license-Proprietary-d97706">
</p>

很多记忆方案最终退化成"全部聊天记录"或"一份滚动摘要"，两者都会在规模上来后失真。LeafMem 选择不同的路：按**用途**分层——长期知识、当前工作状态、任务推进过程、实体关系各自独立存储，再由召回引擎按需拼装成一段可注入提示的上下文。整套系统服务于一个闭环：

> **Agent 写记忆 → Agent 整理记忆 → 人 + Agent 共同管理 → 召回记忆指导任务**

各层不是堆在一起，而是各司其职：长期记忆负责"记住"，active 负责"此刻在做什么"，任务上下文负责"这件事推进到哪了"，实体图谱负责"谁和什么有关系"，**事件层负责"那件事的来龙去脉"**，**动机层负责"此刻该做什么"**。

---

## 📖 目录

1. [系统介绍](#-一系统介绍) —— 整体架构（六层）/ 四大 MCP 工具 / 分层记忆与 scope / 召回引擎（7 通道）/ 周期性维护 / 纪律文件与 Hook / 自动化 CLI 通道 / **动机层（人格·驱动·惦记·目标）** / **主动思考（副脑 tick 选题流＋执行窗）**
2. [安装与升级](#-二安装与升级) —— Agent 引导安装升级 / 命令行 / 控制台与服务 / API Key / 环境变量总表
3. [使用说明](#-三使用说明) —— 用户怎么用 / Agent 怎么用 / 纪律约定 / 实体词表与 annotate / 记忆链接与取代 / **关系语义边与离线批处理** / **事件层** / 日志回流 / 状态页
4. [基准测试](#-四基准测试) —— LongMemEval / LoCoMo 三档配置实测
5. [附录 A · 文档索引](#-附录-a-文档索引)
6. [附录 B · 包入口](#-附录-b-包入口sdk-编程接入)
7. [附录 C · 能力边界](#-附录-c-能力边界)
8. [附录 D · 许可](#-附录-d-许可)

---

## 🧭 一、系统介绍

### 1.1 整体架构

```mermaid
%%{init: {'theme':'base', 'themeVariables': {
  'primaryColor':'#ffffff', 'primaryBorderColor':'#94a3b8', 'primaryTextColor':'#1e293b',
  'lineColor':'#94a3b8', 'fontSize':'15px', 'fontFamily':'PingFang SC, Microsoft YaHei, sans-serif',
  'clusterBkg':'#f8fafc', 'clusterBorder':'#cbd5e1'
}}}%%
flowchart TB
    accTitle: LeafMem 整体架构
    accDescr: 三宿主经 Hook 与 MCP 四工具读写六层记忆，召回引擎七通道拼装注入，治理闭环与动机层反哺行为；主动思考（DSH 副脑）现已从惦记池与学习问题/缺口取材投递，图中标「规划」的边（分层取材/领域认识/高层认识/思考手账沉淀）为 12-15 起实施的目标态。

    HOSTS["🖥️ 三宿主<br/>WorkBuddy · 昆仑小智 · DeepSeek Harness"]:::host
    HOOKS["⚡ 生命周期 Hook<br/>UserPromptSubmit 召回注入 · Stop 捕获"]:::hook
    MCP["🔌 接入通道（MCP 与 CLI 同作用）<br/>交互会话：MCP 四工具 write/recall/organize/govern<br/>自动化会话：leafmem-cli · HTTP 直连同一引擎"]:::mcp

    subgraph STORE["🗂️ 六层记忆（SQLite · WAL · FTS5）"]
        direction LR
        subgraph FACT["事实层"]
            direction TB
            LT["Long-term 长期记忆<br/>我知道什么"]:::fact
            ACT["Active 工作状态<br/>此刻在做什么"]:::fact
            TSK["Task 任务上下文<br/>这件事推进到哪"]:::fact
        end
        subgraph IDX["派生索引层"]
            direction TB
            ENT["Entity 实体图谱<br/>谁和什么有关系"]:::index
            EVT["Event 事件层<br/>那件事的来龙去脉"]:::index
        end
        PUR["Purpose 动机层<br/>此刻该做什么<br/>人格·判断·驱动·惦记·目标<br/>判断/惦记 → 注入 Hook"]:::purpose
    end

    RET["🔎 召回引擎（七注入通道）<br/>词法+向量+图谱加权 · BGE-M3 · 重排<br/>graph / linked / event 卡只送索引<br/>产出 → 注入宿主上下文"]:::ret
    OPS["🤖 治理闭环<br/>decay 衰减 · reflect 蒸馏 · profile 画像<br/>每夜维护：锚缝合→建链→摘要→事件关系"]:::ops
    THINK["💡 主动思考（DSH 副脑 tick）<br/>每 30min 一轮：选题（零模型）→本地模型接地短思考（B320）→投递<br/>反原地打转 · 想≠打扰 · 深度认识生产在晨间/晚间窗"]:::think
    KB["📚 知识系统（LeafBrain）<br/>学习手账→领域当前认识/待研究问题<br/>知识地图 · 晶体 · 需求总线"]:::kb
    UI["🖱️ 记忆控制台（十一页）<br/>仪表盘·浏览·洞察·图谱·事件日志<br/>召回检查·任务·动机层·主动思考·宿主接入·帮助"]:::ui

    HOSTS --> HOOKS --> MCP
    HOSTS --> MCP
    MCP -->|写| FACT
    MCP -->|写时自动抽实体/缝事件| IDX
    MCP -->|召| RET
    MCP -->|organize 驱动| OPS
    RET -->|按需拼装| STORE
    OPS -->|蒸馏/衰减| FACT
    OPS -->|派生维护| IDX
    LT -.->|经历反哺| PUR
    STORE --> UI
    PUR -->|目标建议| UI
    PUR -.->|驱动/惦记| THINK
    STORE -.->|分层取材（规划）| THINK
    KB -.->|领域认识/问题（规划）| THINK
    THINK -.->|高层认识（规划）| PUR
    THINK -.->|思考手账沉淀（规划）| KB
    THINK -->|选题流可见| UI

    classDef host fill:#eff6ff,stroke:#3b82f6,color:#1e3a8a
    classDef hook fill:#fefce8,stroke:#ca8a04,color:#713f12
    classDef mcp fill:#f0fdf4,stroke:#16a34a,color:#14532d
    classDef fact fill:#ffffff,stroke:#64748b,color:#1e293b
    classDef index fill:#faf5ff,stroke:#9333ea,color:#581c87
    classDef purpose fill:#fff7ed,stroke:#ea580c,color:#7c2d12
    classDef think fill:#eef2ff,stroke:#6366f1,color:#3730a3
    classDef kb fill:#ecfdf5,stroke:#059669,color:#064e3b
    classDef ret fill:#ecfeff,stroke:#0891b2,color:#164e63
    classDef ops fill:#f8fafc,stroke:#64748b,color:#334155
    classDef ui fill:#f1f5f9,stroke:#475569,color:#0f172a
```

**这套分层带来三个实际收益**：

- **写入有边界**：每条记忆带着 scope（对谁可见）、kind（是什么类型）、来源与标签落库，不会把一次性的聊天内容混进长期知识；
- **召回能讲清楚**：每条命中都能解释"为什么被选出来"（词法/向量/图谱/时效各打多少分），也都能点开看原文与来源；
- **共享不失真**：WorkBuddy、昆仑小智和 DeepSeek Harness 可以共用同一个记忆池，但每条记忆仍保留它最初是谁、在哪个场景写下的标记。

### 1.2 四大 MCP 工具（闭环）

LeafMem 把记忆操作收敛为**四个面向闭环环节**的工具，每个工具内部再按 `action` 细分：

| 工具 | 环节 | action | 说明 |
|------|------|--------|------|
| `memory_write` | ✍️ 写记忆 | `remember` / `commit` / `task_append` / `active_distill` | 写入记录、提交会话沉淀、追加任务条目、蒸馏 active |
| `memory_recall` | 🔎 召回 | `recall` / `search` / `get` / `list` / `task_window` / `active_get` / `event` | 组装召回上下文、检索、读单条/列表、任务窗口、读 active、**取事件全簇片段** |
| `memory_organize` | 🧹 整理 | `prepare` / `apply` / `reflect` / `profile` / `decay` / `calibrate` / `rebuild` | 维护、蒸馏原则、刷新画像、衰减、experience 校准重建 |
| `memory_govern` | 👥 管理 | `update` / `delete` / `attribute` / `pin` | 更新/删除记录、归因召回价值、固定防衰减 |

> 💡 这四个工具就是 Agent 与 LeafMem 交互的全部入口。安装器会把使用纪律注入宿主的指令文件，Agent 读到后就知道何时调用。

**工具背后的子组件**（每个工具由它们协同完成）：

| 子组件 | 作用 | 参与的工具 |
|--------|------|-----------|
| Proposal Extractor | 从对话/会话蒸馏出"值得记住"的提案 | write（commit） |
| Entity Extractor + Entity Store | 抽取实体（人/项目/技术/工具/组织）、建实体间关系与实体-记忆链接，构成知识图谱 | write（remember/commit 时自动建链）、recall（图谱加权） |
| Active Memory Manager | 维护 context / experience / **profile（用户画像）** 三类压缩文档；**profile 会注入每次召回** | recall（active 层）、organize（profile/distill） |
| Task Context Manager | 任务 transcript、rolling summary、决策窗口 | write（task_append）、recall（task_window） |
| Maintenance Manager | reflect（蒸馏原则）、calibrate/rebuild（experience）、attribute（归因） | organize、govern |
| Inspect Event Store | 写/改/删/召回的持久化审计事件 | 全部（自动） |

### 1.3 分层记忆模型

六层不是并列的六个抽屉，而是沿**两条轴**各司其职：

- **时间尺度轴**（内容活多久）：Task（一件事的进行时）→ Active（此刻的工作态）→ Long-term（跨会话的持久知识）；
- **组织视角轴**（同一批事实换个角度看）：Entity 图谱把记忆里的「谁/什么」抽成关系网，Event 层把分片的「哪件事」缝成完整事件——两者都是 Long-term 的**派生索引**，不是第二份事实。

Purpose 动机层独立于两轴之外：它存的不是「发生过什么」而是「此刻该做什么」（人格/判断/驱动/惦记/目标），是状态池不是记忆，与记忆去重隔离。

| 层 | 回答的问题 | 内容 | 与其他层的关系 |
|----|-----------|------|---------------|
| **Long-term** 长期记忆 | 「我知道什么」 | 持久记录，带 `scope`/`kind`/`source`/`tags`/`confidence`/`importance`/`metadata` | 事实真源；Entity/Event 由它派生 |
| **Active** 工作状态 | 「此刻在做什么」 | `context` / `experience` / `profile`（用户画像） | 由 Long-term 蒸馏压缩而来，随治理更新；画像注入每次召回 |
| **Task** 任务上下文 | 「这件事推进到哪了」 | transcript 条目、rolling summary、决策 | 按 taskId 聚合；闭环时 commit 沉淀进 Long-term |
| **Entity** 实体图谱 | 「谁和什么有关系」 | `entities` / `entity_relations` / `entity_links` | 写入时从 Long-term 抽取；召回时反向加权 |
| **Event** 事件层 | 「那件事的来龙去脉」 | `memory_events` / `memory_event_fragments` / `event_relations` | 写入时按正文锚把 Long-term 分片缝成簇；召回出事件卡（3.5c） |
| **Purpose** 动机层 | 「此刻该做什么」 | persona / beliefs / drives / thoughts / goals | 经历（Long-term）反哺人格判断；判断/惦记注入行为（1.8） |

**一条数据的完整旅程**：任务推进写 Task → 会话收尾 commit 沉淀进 Long-term → 写入时自动抽 Entity、缝 Event → 治理把 Long-term 蒸馏成 Active 画像与 principle → 经历反哺 Purpose 判断 → 下次召回时六层按需拼装成注入上下文。

**Scope 体系**（一条记忆"对谁可见"的标记，写入时自动带上）：

**日常使用只有一个正确 scope 类型：`agent:<宿主>`（具体是哪个宿主 scope，取决于安装配置）。**

- **共用拓扑**（多宿主都装了时推荐）：统一落**主 scope**。主 scope 按固定优先级解析——WorkBuddy 已配置时为 `agent:workbuddy`（WorkBuddy 优先），否则取已配置宿主中的优先者（昆仑小智 `agent:kunlunxiaozhi`；DSH 共用时随主 scope，分拆时 `agent:dsh`）。各宿主共用一个记忆池，互相可见可写——这是"共用一套记忆"的实现方式，而不是写 `user:` scope；
- **分拆拓扑**：各落各的（`agent:workbuddy` / `agent:kunlunxiaozhi` / `agent:dsh`），互不可见；
- **单宿主安装**：只装哪个宿主就只有那个 scope，天然单一记忆池，无共用/分拆问题。

其余六种（`user` / `task` / `session` / `document` / `project` / `repo`）都是**面向 SDK 编程接入的预留维度**（多用户 SaaS、按任务/仓库隔离等场景），宿主日常使用**不应出现**：

- 任务工作态数据存在专门的「任务上下文」层（task_context 表），不是 `task:` scope 的记忆——任务页里的任务 scope 全部是 `agent:<宿主>`；
- 用户画像存在 Active 层（profile 文档），不是 `user:` scope 的记忆。

> 控制台「范围」选择器是动态的：默认「全部记忆」（不过滤），并列出实际有内容的 scope。正常运行时这里应该**只有你已安装宿主的 agent scope**（单宿主 1 个；多宿主共用 1 个主 scope；多宿主分拆每宿主 1 个）。如果出现 `user:` / `task:` 等其他类型，说明有历史错误记录需要修复（运维哨兵会检查并告警）。

### 1.4 召回引擎

`memory_recall(action=recall)` 组装的是**分层注入通道**（`layers`，跨后端保留；主命中之外另有三张「卡」不占 hits 配额）：

| 通道 | 内容 |
|------|------|
| **active** | 用户画像 + 当前 context + experience（画像必注入，保证蒸馏知识真正参与） |
| **task** | 任务窗口（如有 taskId） |
| **palace / retrieval** | 加权检索主命中（内置 / 远程向量两后端各走其一） |
| **navigation** | 命中记忆的导航索引（id + 摘要，供 `action=get` 精读） |
| **graph** | 实体图谱上下文（命中实体的关系邻域） |
| **linked** | 🔗 关联记忆卡：命中记忆的显式链接邻居（same_topic/supersede 等，A-MEM 式） |
| **event** | 🧩 事件缝合卡：命中片段所属完整事件（摘要＋结果＋事件关系＋兄弟 id 索引；见 3.5c） |

三张卡都**只送索引不塞全文**（注入预算有限，全文按 id 用 `action=get` / `action=event` 取），且带相关性闸——无关查询不产卡。

加权信号：**词法重叠 + hash 向量 + 实体图谱加权 + FTS5 BM25 + recency + importance + principle 加成**，过期记录自动降权。**BGE-M3 向量化 + bge-reranker-v2-m3 重排为默认配置**：安装引导默认帮你配好（硅基流动免费额度即可，无需付费），开启后 LongMemEval R@10 从 93.4%（内置）提升到 98.2%（见[基准测试](#-四基准测试)）；不配任何 Key 也能用内置检索运行，只是精度按基准表"内置"一行的水平。

**实体图谱双向激活（2026-12-03/04）**：召回不只从查询出发——第一轮命中的记忆**本身成为新种子**，沿实体关系边与记忆链接走到关联记忆，作为扩展候选并入结果（`expandHitsViaGraph`，生产 retrieval 管线出口同样接通）。关系分两级：

| 关系 | 通道 | 说明 |
|------|------|------|
| `derives_from` / `references` / `caused_by` / `prerequisite_of` | 加权 + 扩展 | 语义边，直接参与排序 |
| `supersedes` | 仅扩展 | 取代链：不进加权，避免把已降权的旧版事实抬回主排序 |
| `same_topic` / `related` | 仅扩展 | 弱信号，走受限通道 |
| `co_occurs` | 不传播 | 共现≠关系，只作统计 |
| `same_event` | 仅扩展 | 同事件分片链式边（事件层确定性产物，非相似度） |

**事件族边**（`event_relations` 表，与实体边分离）：论元族 `involves`/`produced`/`occurred_in`（事件→实体）＋事件族 `followed`/`triggered_by`/`blocked_by`（事件→事件）。🔴 关系按端点类型分族——知识型枚举套经历实测抽 0 边（schema 错位），CHECK 约束在存储层禁混用。见 3.5c。

防噪声三闸：只走语义边、一跳＋0.45 衰减、扩展条目 ≤maxResults/2 且标注来源路径。枚举唯一常量在 `src/entity/types.ts`（`SEMANTIC_RELATIONS` / `BOOST_RELATIONS` / `WEAK_RELATIONS`），新增关系只改这一处。

**语义边从哪来**：写入时规则抽取（覆盖有限）＋**离线 LLM 批处理**（`ops/llm-relation-batch.mjs`，对 lesson/principle/decision 高价值层跑，带原文 evidence 锚定与端点质量闸，见 1.5）。边带 `memory_id`＋`evidence`＋`content_hash`＋`origin`，可溯源可撤销；记忆正文改写后若不再支持该关系，边会被自动剪枝。

**蒸馏与画像默认免费**：reflect 蒸馏原则、profile 画像刷新由 `leafmem-maintenance` 运维技能驱动**宿主模型**完成，不需要任何额外 API Key（见 1.5）。SDK 编程接入场景另可在代码里给 `createLeafMem` 传自定义 inferencer 函数（见 [`docs/USAGE.md`](docs/USAGE.md)）；不配置时蒸馏降级关闭，核心召回不受影响。

### 1.5 周期性维护（leafmem-maintenance 运维技能）

记忆整理**不需要额外付费 API Key**——由宿主模型通过 MCP 完成。LeafMem 提供 `leafmem-maintenance` 运维技能（随仓库 `ops/skills/` 分发），配合每周自动化任务执行完整 SOP：

| 步骤 | 内容 | LLM 依赖 |
|------|------|---------|
| 健康检查 | MCP 状态 / 存储容量 / canary 召回验证 | 无 |
| 全量存档 | 删除前强制导出 JSON 存档 | 无 |
| 真重复合并 | 内容 SHA256 哈希检测（禁止前缀聚类） | 无 |
| 碎片整合 | 同日期+同 context ≥3 条簇 → 整合九规则 | 宿主模型 |
| 原则蒸馏 | 同标签 lesson 聚类 → principle（reflect 宿主版） | 宿主模型 |
| 画像刷新 | preference delta → profile sections 更新（profile 宿主版） | 宿主模型 |
| 精选块重审（7b） | persona-growth 四分类收敛（beliefs/references/archive/retract）＋心路历程合成，与画像刷新同窗（1.23.0） | 宿主模型 |
| 衰减降权 | `memory_organize(action=decay)` | 无 |
| 镜像同步 | ops/mirror-sync.js 导出全量记忆 | 无 |
| 实体词表巡检 + 存量补链 | 新专名入词表 → `ops/entity-relink.mjs`；孤岛记忆 → `ops/backfill-entity-links.mjs` | 无 |
| **关系语义层批处理** | `ops/llm-relation-batch.mjs`：高价值记忆抽因果/派生/取代/前置/引用边，断点续跑＋质量闸＋gap 登记 | **离线 LLM**（模型链读宿主 models.json，夜间/月度跑，不进写入路径） |
| **事件层每夜维护** | `ops/nightly-maintenance.sh` 单入口四步：锚缝合（零 LLM）→ 建链（零 LLM）→ 多片簇摘要 → 事件关系抽取；pid 锁防双跑、断点幂等 | 摘要/关系两步走离线 LLM（读宿主 models.json 或 `~/.leafmem/maintenance.json`） |

**现成的自动化提示词模板**（随仓库/包分发，宿主读取即可创建定时任务；安装引导会把两者都建成，不是可选项）：

| 模板 | 节奏 | 作用 |
|------|------|------|
| `ops/automations/weekly-maintenance.md` | 每周一 04:00 | 深度整理（自动加载本技能）+ 周度观察（`ops/observation.py --mode weekly` 采集治理指标 + 周环比五项判断 + 周报） |
| `ops/automations/daily-sentinel.md` | 每日（模板默认 10:00，可按宿主作息调整；本机 05:30） | 只读健康哨兵（含误删检测 + hook 心跳检查）＋日志回流＋**事件层每夜维护单入口**，异常才提醒 |

两者分工明确：深度整理每周一次（记忆增量 ~20-50 条/周，每日无料可整；语义整理是宿主模型的 LLM 重活，每周节奏成本可控），并随整理做周度趋势观察；哨兵每日只读巡检（不整理、零写入、零成本，仅报异常）。

### 1.6 纪律文件与生命周期 Hook（0.3.0 双保险）

安装器会向宿主写入记忆使用纪律（recall-first、写入规范、scope 铁律等）。对 WorkBuddy 系宿主，纪律块**置顶写入 `SOUL.md`**（H1 标题之后，优先级高于其他行为规则；MEMORY.md 保持纯记忆存储）。同时读取导入用户本地的 SOUL / USER / MEMORY / IDENTITY / AGENTS / SYSTEM.md 全部既有记忆文件，作为初始导入与初版用户画像的原料。

**Hook 架构（本版本核心特点）**：除了纪律规则，安装器还会把生命周期 hook 注册进宿主 `settings.json`：

- **UserPromptSubmit** → 自动调用 LeafMem 召回相关记忆，注入当前上下文（模型无需记得"先 recall"）；
- **Stop** → 回合结束时自动 capture 本轮要点（显式"记住"请求、偏好等），不再依赖模型收尾时自觉 commit。

**记忆的写入与召回由机制保障，不依赖模型自觉**。桥脚本零依赖、失败静默、心跳写 `~/.leafmem/hooks.log`；宿主不触发 hook 时自动降级回 SOUL.md 规则路径，两条路互为保险。DSH 宿主另有**开场令**（B337，2026-12-25）：硬义务块前置注入、预算豁免，确保开场双动作不被长上下文挤掉。pre-step 召回已**并行预取**（leafmem+soul 同时发起，实测 5.5s→2.9s）＋**同 query 45s TTL 结果缓存**（O1/O2，2026-12-28），重复问句不重复召回。

> 🔒 **纪律铁律**：写入时 `importance`/`confidence` 必须是数字而非字符串；`tags` 是扁平数组。违反会被拒收。写入侧另有**指令型内容守卫**（sanitize v10，2026-12-28）：原始回合感知＋一次性问句/编号祈使拦截，防把操作指令误存为偏好/决策。

### 1.7 自动化记忆通道：CLI-first（0.3.21）

自动化/定时会话中宿主 MCP 工具（`mcp__leafmem__*`）**恒不可用（预期行为，非故障）**，因此自动化通道以独立 CLI 为主通道，不依赖宿主工具注册。

**leafmem-cli**：安装/升级时自动部署到 `~/.leafmem/leafmem-cli.sh`，封装 launchd 常驻 agent service（127.0.0.1:3377）的 HTTP API，与宿主 MCP 工具注册完全解耦。字段面对齐 HTTP 路由全集（tags/confidence/source/metadata/kinds/cursor 均支持）：

```bash
~/.leafmem/leafmem-cli.sh health                       # 探活
~/.leafmem/leafmem-cli.sh recall "查询内容" [maxChars] [--task-title t] [--tool-context c]
~/.leafmem/leafmem-cli.sh remember "内容" [summary] [kind] [importance] \
    [--tags "a,b"] [--confidence n] [--source s] [--metadata JSON]
~/.leafmem/leafmem-cli.sh get|delete <id>              # 读 / 删单条
~/.leafmem/leafmem-cli.sh update <id> [--summary s] [--tags "a,b"] [--metadata JSON] ...
~/.leafmem/leafmem-cli.sh list [limit] [kinds] [--tags "a,b"] [--cursor c]
~/.leafmem/leafmem-cli.sh stats | scopes               # 统计 / scope 分布
~/.leafmem/leafmem-cli.sh task-detail <taskId>         # 任务窗口
~/.leafmem/leafmem-cli.sh commit-summary "摘要"        # 会话摘要捕获
~/.leafmem/leafmem-cli.sh inspect-recall "查询"        # 召回调试（分层诊断）
~/.leafmem/leafmem-cli.sh thought "想法" [--motivation m] [--next-opening o] [--ttl-days n]
~/.leafmem/leafmem-cli.sh thoughts                    # 读惦记池（动机层，见 1.8）
```

**自动化 CLI-first 纪律**（已写入 SOUL 模板，新安装/升级自动获得）：自动化会话读写 LeafMem **首选 leafmem-cli**；`mcp__leafmem__*` 恰在函数表时可顺带直调，但其缺席是**预期行为**而非故障，不得静默重试或判异常；CLI 不可达时先查 launchd 服务与 `~/.leafmem/agent-service.json`，最后才降级宿主会话搜索（只读）。

> 写/删默认落 `agent:<scopeId>` scope（URL `?scope=` 参数）；`task_append` 无直接 HTTP 路由，用 `remember` + metadata.taskId 近似；tags 逗号分隔，metadata 传 JSON 对象字符串。

### 1.8 动机层（purpose）

记忆解决「知道什么」，动机层解决「此刻该做什么」。**人格不是一张标签卡，动机也不是几组百分比的展示。** 一次经历先成为「惦记」或可修正的「判断」，在真实任务里被采用/反驳后才可能沉淀；下一次行为携带与处境有关的状态，再由反馈修正。

**用一句话看懂**：我上次发现「读过≠验证过」，于是记下「人格判断须经两次独立真实任务验证才固化；有效反例要撤回」。以后考虑把经验写入人格时，这条判断会进入当前提示，要求我保留证据与边界；它不是口头禅，也不等于我可以擅自执行高风险操作。

| 状态 | 怎么来的 | 怎样影响行为 | 不是什么 |
|---|---|---|---|
| **人格核心** persona-core | 稳定身份与价值取向；跨经历一致才沉淀 | 进入 WorkBuddy/DSH 的人格上下文；词表映射为七维倾向的温和下限（含 audit 审计存量，B129 向内怀疑优先） | 不是读一篇文章就重写自我 |
| **人格判断链** beliefs | 经历后的**自身反思**：立场＋适用处境＋反例＋不确定性＋证据 | 有效判断连同处境/反例进入 WorkBuddy 活页与 DSH 每轮人格提示；模型据此选择当下回应 | 不是外部视频/评论的命令；撤回后不注入 |
| **驱动** drives | 人格文本偏置＋近期素材＋时间衰减 | 影响「哪类目标候选得分更高、何时主动建议」 | **不是情绪或人格强度**；不直接决定每句话 |
| **惦记** thoughts | 尚未成型的想法，经完整性/性质/时效三闸 | 作为晨间目标素材；DSH 在预算内携带少量惦记与后续接法 | 不是自动执行的待办 |
| **目标池** goals | 惦记/BACKLOG/GOALS 形成目标假设并评选 | 生成晨间建议卡片；你的采纳/拒绝与实施证据更新置信与状态 | 建议不是执行，高风险只问不做 |

**一条真实闭环**：
1. **经历**：你的纠正或真实任务结果产生材料；
2. **判断**：`/persona/belief` 写入立场、处境、反例与证据；外部材料原句/命令会被拒绝；
3. **进入行为**：WorkBuddy 经 `SOUL daily` 活页注入当前判断，DSH 经 `dsh-soul` 在 `agent/pre-step` 注入身份、有效判断与惦记；
4. **主动性**：人格核心映射为七维 `bias` 地板（learn/fix/improve/verify/share/create/**audit**；audit 基线最高，audit 来源目标评分 ×1.5＞learning ×1.35——存量不出问题＞新功能），叠加近期素材形成 drives，影响目标候选的评分与轮换；
5. **修正**：两次**不同真实任务**的证据才把判断从暂定固化为 consolidated；有效反例追加撤回版本，撤回后不再进入提示。修订必须带前版指纹（`expectedPreviousHash`），篡改旧版使 `/persona/verify` 变红。

**哪些已实际进入行为，哪些只是观察**：人格核心/有效判断/惦记→WorkBuddy 活页与 DSH 人格提示；drives→目标选择；目标→**建议卡片**而非自动行动。DSH 的主动 tick 默认观察模式只记日志。Console 展示不是行为证据，消费端注入与后续回执才是。

**API**（读支持 GET/POST，写 POST；完整字段与校验规则见 [`docs/API.md`](docs/API.md) §HTTP Purpose Routes）：
```
GET  /v1/purpose/persona | /goals | /thoughts     # 人格（core/bias/drives/beliefs）/ 目标池 / 惦记
POST /v1/purpose/select | /thought | /outcome     # 目标评选 / 写惦记 / 回执结算
POST /v1/purpose/persona/core | /growth | /belief | /verify   # 人格写入与修订链校验
```

**消费方**：console「🧭 动机层」页（人格核心＋**人格判断链卡**＋驱动＋目标池＋惦记）· WorkBuddy 晨间主动回合 · DSH `dsh-soul` 插件（前额叶块）· 日终复盘人格反哺 · SOUL daily 活页（当前判断＋反例）。

🔴 **与记忆去重隔离**：`goal`/`thought` 是状态池（按 goalId/thoughtId 主键，dedupe:false），
同文不同 ID **不是重复**（thought→goal 晋升保留同文属设计）；周维护禁归并禁删，白名单十种 kind。

**与「主动思考」页的分工**：动机层页展示**静态状态**（人格/判断/驱动/目标池/惦记——「它是什么样」）；主动思考页展示**动态过程**（副脑每 30 分钟一轮的取材→评选→换向/续选深化→投递——「它在选什么题」；真思考在晨间/晚间执行窗）。两者数据源不同（动机层＝purpose API；主动思考＝soul-tick/delivery 文件），更新频率不同（按需 vs 30min/轮）。

### 1.9 主动思考（thinking）

记忆与知识解决「知道什么」，动机层解决「此刻该做什么」，**主动思考解决「没人问时也在想」**——它是整个体系的**自主性中枢**：没有指令时，把存量记忆与知识加工成新判断、把能自己做的事直接做掉、让人格随经历演化、只在真需要判断时打扰用户并把回执收回来变成验证。

**结构＝一个选题引擎＋一个 tick 思考步＋两个执行窗口**：副脑（DSH `dsh-soul` 插件）每 30 分钟跑一轮 tick——**选题步零模型调用**（取材/评选/反原地打转〔连续同问题 ≥3 轮换向〕/续选深化〔同问题第 2-3 轮续选并备好「下次开口」线索，深化本身在执行窗进行〕/投递）；**选题后追加本地模型接地短思考**（B320，2026-12-22 起：本地 Qwen4 读已检索素材产 unverified 草稿，过质量闸才入候选池，连续 3 轮失败自动停思考步、选题不受影响）。深度认识生产与自主执行在**晨间主动回合 09:10**（主窗）与**晚间主动回合 20:00**（补窗，零外发只做认识生产与自主执行，不发卡不做质检）。

**四项职责（价值判据各不相同，队列长度/选题轮次/insight 条数都不是价值）**：
| # | 职责 | 做什么 | 价值判据 |
|---|---|---|---|
| ① | **认识生产** | 反思产 insight（判断修订＋证据锚＋对照现认识）→ 域页「来自主动思考」段 → 周裁定 confirmed → 成熟进工作手册 | **有多少知识领域从「没有我的判断」变成「有」；判断是否被手册真实调用** |
| ② | **自主执行** | 低风险非对外/付费/不可逆候选**当场做完**带真实证据 → 绿色执行汇报卡，不等批准 | 自主完成件数×真实证据 |
| ③ | **人格与动机演化** | drives 演化写 bias 地板；渲染 SOUL daily「此刻倾向＋心里惦记」 | 倾向变化由真实经历驱动而非空转 |
| ④ | **精准打扰与回执闭环** | 高风险/需判断走对抗质检 → 建议卡 → 四态回执 → settle | 打扰精准度；**adopted 是认识 confirmed 的唯一合法外部回执**（防自证） |
| 横切 | **审计自消** | audit 三源素材自动结算已解决项 | 问题自产自消，处理不了才推送 |

🔴 **覆盖优先（B314，2026-12-21）**：目标域＝**全部知识领域（当前 23 个，含公司域；以 reflect-materials whitelist 现算为准）**，「每个知识领域都该主动思考」。此前白名单排除 company/G4 冲突域＝自设伪限制，已废除；G4 守卫粒度修正为**只拦主段摄入**（thinking_notes 是独立段落不碰主段）。数量口径：**全局条数闸与域级 ≤2 条/日均已撤销**（B321，2026-12-22 实测域闸成新瓶颈：晚间 7 条因域满滞留）——防灌水靠质量闸＋B282 结真题＋rq_mismatch 闸＋域日 >4 观察 WARNING，总量由素材与质量闸自然决定；质量闸不变（结论句非问句／≥1 真实证据锚／delta 对照／missing／宁缺毋滥 0 条须逐条拒因）。零认识域用其现成认识＋手册主段判断作碰撞素材（coverage_gap 类排素材包最前）。覆盖度量＝`thinking_coverage_probe.py`（有判断的域数/总域数）。

**控制台「主动思考」页看什么**：
| 区块 | 内容 | 数据源 |
|---|---|---|
| 指标行 | 今日选题轮次 / **本周认识产出（价值主指标）** / 换向·深化 / 排队待用（过程量） | selection-index＋thinking 手账活读 |
| 本轮选题流 | 取材席数 → 评选候选 → 换向/续选深化 → 投递（时间线） | 末轮 trace |
| 选题节奏 | 近 24h 按 2h 聚合柱图（换向 amber/续选深化 teal/**跑了未产出灰**/真缺轮淡灰） | selection-index 全量＋trace 第三态双源 |
| 认识产出 | insight 结论句＋验证状态（待验证/已确认/已证伪）＋去向＋素材供给并列 | thinking 手账＋sidecar＋reflect-materials.json |
| 投递队列 | 想法 ID/内容/域/时间/状态（排队中/已取用/**已回答**＝反思结案/已否决） | soul-delivery.jsonl |

**关键纪律**：
- **想 ≠ 打扰**：思考产出只落投递文件攒着，到用户面前须过晨间回合质检（白话检查＋子 agent 扮用户审）＋每日 ≤2 张＋夜间安静。
- **反原地打转**：连续同想法 ≥3 轮仍居首＝饱和，强制换评分次优方向（KD-17 同族：每步看似合理，回看序列才见打转，须机械检测）；卫冕 1-2 轮注入「下次开口」深化素材（越想越深入）。**全排除时诚实跳过**（B326，2026-12-24）：候选全被在途/已结案排除时本轮 no_candidate 不回落——回落选在途 goal 换域重思曾致同题 21 轮空转，已推翻。
- **诚实空态**：副脑离线（末轮 >40min）显示「副脑离线」而非假数据；数字全部活源禁写死。
- **反哺**（已实施）：insight 经周运营裁定（confirmed 须 ≥1 外部回执防自证）→ 成熟认识进手册（每手册周 ≤1 条）；高层认识经人格判断链（belief，两次独立真实任务验证才固化）；知识缺口进需求总线——思考反哺记忆与知识系统。

**API**：`GET /v1/thinking/flow`（读 selection-index/soul-tick/delivery/thinking 手账/reflect-materials 装配指标/选题流/双源节奏/认识产出/供给/投递队列，只读活源）。

**消费方**：console「💡 主动思考」页 · WorkBuddy 晨间主动回合（第七源消费投递）· DSH `dsh-soul` 插件（tick 产 trace）。

---

## 🚀 二、安装与升级

LeafMem 的安装/升级**优先由你的 Agent 引导完成**——你只需要对 Agent 说一句话，它会引导你配置 API Key、完成 MCP 接入。

**分发方式：GitHub Releases 附件包（解压即用）**。dist 零运行时依赖（仅 Node 内置模块），下载解压后由 Agent 按引导文件执行安装，**全程不需要 npm**（国内访问 npm 慢，故不走 npm 安装路径；npm 上的同名包仅作归档）。

### 2.1 通过 Agent 安装（推荐）

1. 从 [GitHub Releases](https://github.com/xdragonjia/leafmem/releases) 下载最新 `leafmem-<version>.zip`，解压到任意目录。
2. 把解压目录连同下面对应的引导语发给你的 Agent：

#### 2.1.1 给昆仑小智用户的引导语（macOS / Windows）

> 请帮我安装并配置 LeafMem 记忆引擎。安装引导文件就在本 releases 包解压目录内的
> `INSTALL-KUNLUNXIAOZHI.md`。请完整读取该文件，严格按其中「昆仑小智执行步骤」
> 逐条执行；需要我手动操作的（安装 Node.js、提供硅基流动 API Key、点击 MCP 信任）
> 请明确提示我。安装完成后按文件末尾的自检清单逐项验证，并把结果告诉我。

昆仑小智会读取引导文件自动完成安装器运行、向量化配置、MCP 信任引导、服务自启、维护技能与自动化、初始导入、初版用户画像与生命周期 hook 注册；用户全程只需装 Node.js、给一枚硅基流动 Key、点一次 MCP 信任、最后重启一次宿主。

#### 2.1.2 给 WorkBuddy 用户的引导语（macOS / Windows）

> 请帮我安装并配置 LeafMem 记忆引擎。安装引导文件就在本 releases 包解压目录内的
> `INSTALL-WORKBUDDY.md`。请完整读取该文件，严格按其中「WorkBuddy 执行步骤」
>
> 逐条执行；需要我手动操作的（安装 Node.js、提供硅基流动 API Key、点击 MCP 信任）
> 请明确提示我。安装完成后按文件末尾的自检清单逐项验证，并把结果告诉我。

WorkBuddy 同上：引导文件驱动全流程，含初始导入（读本地 SOUL/USER/MEMORY/IDENTITY/AGENTS/SYSTEM.md 入记忆库）与初版用户画像生成。

#### 2.1.3 给 DeepSeek Harness 用户的引导语（macOS）

> 请帮我安装并配置 LeafMem 记忆引擎。安装引导文件就在本 releases 包解压目录内的
> `INSTALL-DSH.md`。请完整读取该文件，严格按其中步骤逐条执行；需要我手动操作的
> 请明确提示我。安装完成后按文件末尾的验证清单逐项验证（真实会话铁证），并把结果告诉我。

DSH 与 WorkBuddy 系不同：**无 mcp.json，走官方插件机制**（`dsh-leafmem` 插件＝MCP 等价物）。前提：DSH 官方桌面版已安装＋LeafMem 服务运行中。安装器 `install dsh` 写宿主配置（scope 随记忆拓扑），插件挂载/凭据/净环境重启按 `INSTALL-DSH.md` 执行；验证须读真实会话日志见注入块，禁 mock 宣称完成。

### 2.2 命令行安装（手动）

```bash
# 单宿主（在解压目录内执行）
node dist/bin/leafmem-agent.js install workbuddy
node dist/bin/leafmem-agent.js install kunlunxiaozhi
node dist/bin/leafmem-agent.js install dsh          # DSH 宿主配置（插件挂载另见 INSTALL-DSH.md）

# 全部宿主 + 指定记忆拓扑
node dist/bin/leafmem-agent.js install all --memory shared   # 多宿主共用一池
node dist/bin/leafmem-agent.js install all --memory isolated # 各自独立 scope
```

一条 `install` 命令完成五件事：写 MCP 配置（合并保留已有 env）、**初始导入本地记忆文件**、纪律块置顶写入 SOUL.md、注册生命周期 hook、（all 时）安装控制台服务。

支持的宿主：

```text
workbuddy | kunlunxiaozhi | dsh | all
```

所有宿主默认指向同一个 SQLite：`~/.leafmem/memory.sqlite`

### 2.3 通过 Agent 升级（推荐）

下载新版 release 包解压后，对 Agent 说：

> **“帮我用这个新包升级 LeafMem 到最新版本。”**

Agent 会在新解压目录内运行 `update`，幂等地刷新各宿主的 MCP 配置、纪律注入、生命周期 hook 与服务自启，无需 git/npm。若工具接口变更，Agent 会提醒你**重新到 MCP 管理页点信任**。记忆库（SQLite）不受影响、不会被删除。

### 2.4 命令行升级

```bash
# 在新解压目录内执行（release 安装无 git，自动跳过代码刷新，直接幂等重装）
node dist/bin/leafmem-agent.js update all
node dist/bin/leafmem-agent.js update workbuddy
```

### 2.5 控制台与本地服务

```bash
# 启动浏览器控制台
node dist/bin/leafmem-agent.js ui

# 管理常驻服务
node dist/bin/leafmem-agent.js service install
node dist/bin/leafmem-agent.js service status
node dist/bin/leafmem-agent.js service url

# 终端版
node dist/bin/leafmem-agent.js tui
```

### 2.6 API Key 快速上手

LeafMem 开箱即用（不配任何 Key 时用内置检索工作）。在此基础上，安装引导会自动帮你配好完整的检索栈：

- **向量化 + 重排**：硅基流动 BGE-M3（embedding）+ bge-reranker-v2-m3（rerank），免费额度即可，显著提升召回精度
- **蒸馏/画像**：由运维技能用宿主模型完成，免费，无需任何额外配置

配置细节见 [`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md)。

---

### 2.7 环境变量总表

所有配置项都以 `LEAFMEM_` 前缀，读取一律走 `leafmemEnv()`（见 `src/system/env-compat.ts`）。

#### 路径与作用域

| 变量 | 默认 | 作用 |
|---|---|---|
| `LEAFMEM_HOME` | `~/.leafmem` | 数据目录（`memory.sqlite` / `agent-service.json` / `hooks.log` 都在这里） |
| `LEAFMEM_STORAGE_PATH` | `$LEAFMEM_HOME/memory.sqlite` | 库文件路径 |
| `LEAFMEM_SCOPE_TYPE` / `LEAFMEM_SCOPE_ID` | `agent` / 宿主名 | 默认写入作用域 |
| `LEAFMEM_ENTITY_VOCAB` | 内置 | 实体受控词表路径（热加载，改文件不用重启） |
| `LEAFMEM_WORKBUDDY_HOME` / `LEAFMEM_AGENT_HOME` / `LEAFMEM_HERMES_HOME` / `LEAFMEM_OPENCLAW_HOME` | — | 宿主目录覆盖（多宿主安装用） |

#### 检索后端

| 变量 | 默认 | 作用 |
|---|---|---|
| `LEAFMEM_RETRIEVAL_BACKEND` | `builtin` | `builtin`（内置打分 + 可选远程向量/重排）或 `qmd` |
| `LEAFMEM_QMD_COMMAND` | — | `qmd` 后端的可执行命令 |
| `LEAFMEM_EMBEDDINGS_PROVIDER` / `MODEL` / `BASE_URL` / `API_KEY` | 无 | 远程 embedding（默认建议 BGE-M3 / 硅基流动） |
| `LEAFMEM_RERANK_URL` / `MODEL` / `API_KEY` / `TIMEOUT_MS` | 无 / — / 3000 | 交叉编码器重排（建议 bge-reranker-v2-m3） |

#### 打分调优（v0.3.24 起）

| 变量 | 默认 | 作用与依据 |
|---|---|---|
| `LEAFMEM_LEXICAL_LEN_NORM` | **`sqrt`** | 词法长度归一方式；`off` 恢复旧行为（查询覆盖率） |
| `LEAFMEM_PRINCIPLE_BOOST_MODE` | **`tiebreak`** | principle 加成：`flat`=无条件 +0.1 / `off`=不加 / `tiebreak`=分差 ≤0.01 时才优先 |
| `LEAFMEM_SECTION_BOOST` | **`0.2`** | section/aliases 的 3-gram 短语命中加成；`0` 关闭 |
| `LEAFMEM_RERANK_TOP_K` | **`20`** | 每次送入重排的候选数 |
| `LEAFMEM_RERANK_DOC_CHARS` | **`4000`** | 送入重排的每篇文档截断长度（字符） |
| `LEAFMEM_STATUS_PAGE_MAX` | **`0`（关）** | 状态页目录注入上限。`0`＝不注入；设 `12` 开启（见 §3.7） |

> **升级注意**：前 5 项默认值自 0.3.24 起调整，检索排序会变化。恢复 0.3.23 行为：前三项分别设 `off` / `flat` / `0`。

#### 诊断

| 变量 | 默认 | 作用 |
|---|---|---|
| `LEAFMEM_TIMING` | 关 | `1` 时每次 recall 输出一行分阶段耗时：`palaceRecall / retrievalRecall / activeBlocks / taskWindow / navigation / statusPages / assemble` |
| `LEAFMEM_INFERENCER` | 无 | 写入时的 LLM 推断器（去重评估/摘要），不配则走阈值去重 |

---

## 📚 三、使用说明

LeafMem 的使用分两类场景：**用户日常触发** 与 **Agent 自主使用**。

### 3.1 用户怎么用

你不需要记命令，只需在对话里用自然语言触发：

| 你想做什么 | 对 Agent 说 | Agent 实际调用 |
|-----------|------------|---------------|
| 让它记住一件事 | “记住：以后先给结论再给证据” | `memory_write(action=remember)` |
| 回忆之前的决定 | “我们之前是怎么定 X 方案的？” | `memory_recall(action=recall)` |
| 改一条记忆 | “把那条偏好改成简洁英文回复” | `memory_govern(action=update)` |
| 删一条记忆 | “删掉那条过时的记录” | `memory_govern(action=delete)` |
| 保护重要记忆 | “把这条原则固定住，别被衰减” | `memory_govern(action=pin)` |
| 主动整理 | “整理一下最近的记忆” | 加载 `leafmem-maintenance` 技能执行整理 SOP（宿主模型驱动，免费）；`memory_organize(action=decay)` 可直接用 |
| 看任务工作态 | “这个任务之前做到哪了？” | `memory_recall(action=task_window)` 或控制台任务页 |

#### 记忆控制台

打开 `http://127.0.0.1:3377/console`（或 `leafmem-agent ui`）。

**主题**：侧边栏底部三态开关 ☀浅 / ☾深 / ◐系统（默认跟随系统偏好，选择持久化到 localStorage，刷新无闪烁）。深色模式下知识图谱页自动切换为 3D 记忆星系渲染；帮助文档 mermaid 图随主题重渲染。

功能：

| 页面 | 作用 |
|------|------|
| 📊 仪表盘 | 记忆总数、蒸馏原则、召回次数、类型/来源分布、最近活动 |
| 📖 记忆浏览 | 检索、筛选（类型/来源/标签）、查看、删除记录 |
| 💡 洞察 | 蒸馏原则列表、用户画像 |
| 🕸️ 知识图谱 | 浅色＝实体关系力导向图；**深色＝记忆星系**（WebGL：实体恒星＋记忆星尘＋共现星链）。紫线＝LLM 确证的语义关系（引用/派生/取代/因果/前置，选中态保持紫色）；右侧详情面板点关系行 **×N 展开出处记忆列表**（含关系说明与证据，点记忆卡看全文）；星系态**星尘可 hover 看摘要、点击直达记忆全文**；图例过滤，滚轮向光标缩放，右键/Shift/⌘+拖拽平移 |
| ⏱️ 事件日志 | 写/改/删/召回的审计流水 |
| 🔎 召回检查 | 模拟 Agent 检索，看实际召回了什么 |
| 📋 任务上下文 | Agent 工作态（transcript + rolling summary），分页浏览、点开看详情；与记忆是两套数据 |
| 🧭 动机层 | 人格核心＋人格判断链卡＋驱动倾向＋目标池＋惦记（主动性方向盘，见 1.8）；展示不是行为证据，消费端注入才是 |
| 🔌 宿主接入 | 三宿主（WorkBuddy / 昆仑小智 / DeepSeek Harness）状态卡片：已配置→「修复」（重检测修复 MCP/指令漂移），未配置→「配置」；共用记忆开关（分层共享说明） |
| ❓ 帮助文档 | 本文档，支持目录跳转与全文搜索（mermaid 图实时渲染） |

### 3.2 Agent 怎么用

安装器已把纪律注入宿主，Agent 按以下闭环自主运行：

#### ① 写记忆（`memory_write`）

- **recall-first**：回答前先 `memory_recall(action=recall)`，除非请求完全自包含
- **remember**：用户表达持久偏好/工作规则 → `memory_write(action=remember)`，可省略 scope（默认落当前宿主）
- **commit**：重要工作完成或会话收尾 → 宿主先用自己的模型蒸馏 `rollingSummary`，再 `memory_write(action=commit)`，并附带 `activeContext`/`activeExperience`

#### ② 整理记忆（`memory_organize`）

| action | 作用 |
|--------|------|
| `reflect` | 同标签 lesson/decision 聚类蒸馏为 `principle`（节流，内部判断到期） |
| `profile` | 基于 preference/identity delta 更新用户画像（只改 LLM 输出的 section） |
| `decay` | 陈旧未召回的低重要性记忆降权（pinned 豁免，不删除） |
| `prepare` / `apply` | 宿主中介式 active 维护：prepare 生成请求，apply 落库 |
| `calibrate` / `rebuild` | experience 校准 / 重建 |

#### ③ 管理记忆（`memory_govern`）

- `update` / `delete`：用户要求修正或删除时（需显式 scope）
- `attribute`：某条被召回的记忆**真的指导了工作**后，归因加权
- `pin`：固定重要记忆防衰减

#### ④ 召回（`memory_recall`）

- 组装分层注入通道（active/task/palace/navigation/graph/linked/event，见 1.4；active 层含用户画像）
- `search` / `get` / `list` 返回完整记录；`recall` 返回 prompt-ready 文本（record 内容已并入 injectedContext）；`event` 取某记忆所属事件的全簇片段（事件卡里承诺的取全入口）

#### ⑤ 实体图谱与审计（自动，无需手动调用）

- 每次 `remember`/`commit` 自动抽取实体并建链，召回时图谱参与加权；控制台"知识图谱"页可视化
- 每次写/改/删/召回自动写审计事件，控制台"事件日志"页可查

### 3.3 纪律文件使用约定

- **scope 铁律**：默认 scope 由 mcp.json 注入（如 `agent:workbuddy`），写入时不传 scope；必须指定时用当前宿主 scope
- **召回省略 scope**：跨 Agent 召回共享记忆时不传 scope，让 LeafMem 搜共享池
- **参数类型**：`importance`/`confidence` 是数字；`tags` 是扁平数组（XML 逐项）

### 3.4 实体抽取与受控词表（v0.3.23 起）

写入记忆时引擎自动抽取实体建知识图谱（控制台"知识图谱"页可见）。抽取判据（宁缺毋滥，实体错误比缺失更有害）：

| 通道 | 判据 | 说明 |
|------|------|------|
| ① 受控词表（最高优先） | `~/.leafmem/entity-vocab.json` 命中即建 | 词表由宿主维护；**≤2 字中文名只在 @mention 形态命中**（防"国王健康椅"误抽"王健"类子串误命中），≥3 字名裸文本即命中 |
| ② @mention | 三重拦截后建 person | 噪声词表（字段名/标签词）+ 形态正则（时长/编号）+ 通用停用词；person 似然判据=中文 2-4 字 / 首大写英文 / 小写单词 |
| ③ 包名/命名空间形态 | 下划线多段小写 → kind=`namespace` | 如 npm scope、平台账号 ID，不冒充 person |
| ④ 域名形态 | → kind=`org` | 如 qq.com |
| ⑤ 引号串/PascalCase | → project / tech | 仅默认模式（非 strict） |
| ⑥ **annotate 候选**（strict 之上） | 词表外强形态工作资产（脚本/文件名）→ 落 `unverified`＋`metadata.provisional` | 不阻断保留进复核队列，继承既有 TTL/approve/黑名单治理；**不新增 kind**。开关 `annotate:true` 或 `LEAFMEM_ENTITY_ANNOTATE=1` |

**type-family 互斥守卫**：person/org（actor 族）永不与 tool/asset/tech（artifact 族）同名合并——错误合并是实体治理唯一不可回滚故障；unverified 过渡态可与任何族合并（approve 时定族）。

**外部权威源增强（宿主集成模式）**：词表文件是 LeafMem 预留的增强接口——宿主可把自己的权威实体库（如知识图谱中来自结构化登记的人员/组织）导出为词表条目（`source: graph_authoritative`），使记忆抽取直接被权威源校准，而不是只靠文本启发式。词表按 mtime **热加载**：更新文件后下一条记忆写入即生效，无需重启服务（见 3.5b）。同名冲突时宿主应保证权威源覆盖启发式条目。

### 3.5 记忆链接、召回保温与取代（v0.3.24 起）

三个存储-演化特性（借鉴 A-MEM / Zep 等开源记忆系统）：

| 特性 | 机制 | 用户/Agent 视角 |
|------|------|----------------|
| **记忆间链接** | `memory_links` 表（区别于 entity_links 的记忆-实体链接）：同主题 same_topic / 取代 supersede 等关系 | 召回命中记忆时，其链接邻居以「🔗 关联记忆」块自动附在注入上下文尾部（不占 hits 配额） |
| **召回保温** | recency 评分取 updatedAt 与 lastRecalledAt 的较新者 | 常被召回使用的记忆自然保温，不再只按写入时间衰减（人类记忆特性，零成本） |
| **supersede** | `memory_govern(action=supersede, id=旧, supersededBy=新)`：旧条链新条+降权，**不删除**（invalidate-don't-delete，历史可查） | 记忆被新裁定取代时用此动作，召回旧条会标注已被取代并指向新条 |

**建链策略（成本纪律）**：引擎不在写入时调 LLM 建链。宿主按自己的节奏建链：规则建链（如共享标签≥2→same_topic）每日跑，LLM 判断建链/记忆演化每周低频跑。链接表由引擎在 recall 时消费，旧库无表时静默降级（fail-open）。

### 3.5b 实体关系语义边与离线批处理（2026-12-04 起）

`memory_links` 是记忆↔记忆，`entity_relations` 是实体↔实体。后者原先几乎只有 `co_occurs`（共现），图上没有"派生/取代/因果"可走，多跳传播无意义。现在补齐语义边生产通道：

```bash
node ops/llm-relation-batch.mjs --dry-run --limit 20   # 样本试跑（独立 progress，不写库）
node ops/llm-relation-batch.mjs --limit 20             # 样本正式跑
node ops/llm-relation-batch.mjs                        # 全量（断点续跑，已处理且正文未变者跳过）
```

- **范围**：lesson / principle / decision（**知识型**关系）。
  🔴 **2026-12-04 更正**：原文写「日志类 note/experience 关系价值低，不跑」——**该判断错误**。
  experience 占全库 65.8%（6,137 条）是「回忆经历过的事」的主力数据；实测用知识型枚举抽 0 边、
  换事件型枚举立刻出边 ⇒ 问题是**关系类型不匹配**不是数据没价值。经历层见 3.5c。
- **模型**：读宿主 `models.json`，模型链集中在脚本顶部一处（换模型只改这里）；429/5xx 退避重试后换链。
- **质量闸**（禁放宽）：端点必须是该记忆已链接的实体（禁造新节点）；端点 kind 不得为 topic/unverified/archived，名字不得是泛词；evidence 必须是原文连续子串**且含两端点名**；confidence 按关系类型封顶；每记忆 ≤6 边。
- **可溯源可撤销**：每条边带 `memory_id` + `evidence` + `content_hash` + `origin`。正文改写后不再支持该关系的边会被自动剪枝；批处理重跑先清本通道旧边再写新边。
- **运维**：状态在 `~/.leafmem/relation-batch/`（progress / relation_gap / report / run.lock）。`relation_gap.json` 登记被闸拒绝的记忆，须复核是否误杀——禁让误杀被断点永久固化。
- **判据**：报告 `edgesInserted>0`（过闸边数≠新增数＝幂等假 ok，脚本 exit 2）、`coveredMemories` 上升。

**为什么离线而非写入时**：每条记忆 k 次在线 LLM 调用是 A-MEM 类方案被点名的成本陷阱；离线批＋断点＋只跑高价值层，成本可控且不拖慢写入。

**受控词表热加载**：`entity-vocab.json` 按 mtime 检测变化，更新词表**无需重启服务**，下一条记忆写入即生效（见 3.4 词表增强通道）。

---

### 3.5c 事件层：把分片的经历缝回「同一件事」（2026-12-04 起）

**问题**：一次工作被分片写成多条记忆（实测最大 38 片），此前没有任何机制把它们串回去——
问「上次那批怎么处理的」只能想起其中一片。而 `memory_links` 对 experience 覆盖仅 4.8%。

**机制**（零 LLM）：98.6% 的日志正文自带 `[YYYY-MM-DD·标题]` 锚，写入时解析即建事件簇。

```bash
node ops/backfill-event-anchors.mjs --dry-run   # 试跑
node ops/backfill-event-anchors.mjs             # 存量回补（幂等）
node ops/eval-event-layer.mjs                   # 效果 A/B（必跑）
```

- **归一化铁律**：先剥 `·1/2`、`·续2` 分片后缀再取 key，否则同事件被拆散（实测损失 40% 缝合率）。
- **召回**：命中任一片 → 注入层出现「🧩 事件缝合」卡（摘要＋兄弟 id 索引），
  **不塞全文**（38 片合计 47,223 字符，注入预算仅 4,000）；取全簇用 `memory_recall(action=event, id=…)`。
- **噪声闸**：无关查询不产卡（标题词面 ≥2 重叠，过滤「怎么/什么」类停用 2-gram）。
- **自动化**：每日哨兵（日志回流后）跑 `ops/nightly-maintenance.sh` 单入口四步——锚缝合 → 建链（含 `same_event` 链式边）→ 多片簇摘要 → 事件关系抽取。独立产品用户可用 `ops/launchd/com.leafmem.nightly.plist.template` 部署每夜 launchd。

**实测（2026-12-04 存量全量回补终态）**：4,012 事件／723 多片簇**全部有摘要**；324 个 ≥3 片簇抽得 952 条事件边（悬空 0/幽灵 0）；experience 链接覆盖 4.8%→41.1%；效果 A/B 可达视野 64→193（全簇可达），噪声 0/3。

**事件关系语义闸**（`ops/event-relation-batch.mjs`）：`produced` 只认**新产出**（修改/封装既有文件不算）；`involves` 只认**事件参与者**（文档内容里提到的人名不算）；`followed` 的 evidence 须是时序陈述句（机械闸，非仅 prompt 要求）。调优纪律：先 `--eval` 固定评测集人工核 → 裁定 → 才放量。

### 3.6 每日日志回流（ops/ingest-daily-logs.py）

把工作日志（`YYYY-MM-DD.md`）增量回流进记忆库，供 recall / 图谱 / 周维整复用：

```bash
python3 ops/ingest-daily-logs.py --dry-run                      # 先看会入什么
python3 ops/ingest-daily-logs.py --source work=~/notes/daily    # 指定源目录
python3 ops/ingest-daily-logs.py --selftest                     # 只跑分块无损自检
python3 ops/ingest-daily-logs.py --rebuild-state                # state 丢失后从库内自愈
```

- 按 `## ` 节切分，只收日期命名文件
- **结构分块**：段落 / 列表 / 表格 / 代码块为天然边界（表格与代码块原子不切），超长再按句边界细分；目标 900 字、下限 350、硬上限 5200。不做 embedding 语义分块
- **面包屑标题前缀写进正文**：`[2026-10-21·节标题·2/7]`，向量与词法两路检索都能命中标题词，零 LLM 成本
- **父块锚点**：metadata 带 `source_file / section / chunk{seq,span,chars,continued}`，命中小块可回读整节或原文区间
- **无损不变量**：所有块正文按序拼接（去空白）必须与原文逐字符相等，`--selftest` 对全部源文件断言；不通过则该节跳过写库并报错
- **增量按字符偏移续写**：节尾追加只入新增区间，块尾天然落在结构/句边界；块指纹（`state.seen`）吸收回退重叠
- **写入传 `dedupe:false`**：分块摄入按块精确幂等；服务端模糊合并会把同节相邻块误并为一条，必须关闭
- 状态文件默认 `~/.leafmem/daily-ingest-state.json`，只在写入成功后才记账（失败下轮重试）；**state 缺失时脚本拒绝运行**（防整批重导），可先 `--rebuild-state` 从库内 metadata 反推

### 3.7 状态页（memory status pages，v0.3.24 引入，当前**默认关闭**）

> **当前默认关闭**（不随周检自动生成）。实测对检索指标无增益，价值在「低频状态查询」的预生成缓存（约 7.9 倍压缩）。**适合「经常问某件事现在怎么样了」的场景**，确认后再按下面方式手动启用。机制论证与实测数据见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

状态页把流水记忆压成**可检索的状态答案**（进展/状态/跑到第几批这类问题，问句与记录的谓词常不同词，纯检索易失准）。它是普通记忆（`kind=experience`），复用现有检索链，不是独立存储层。

**形态**

| 字段 | 值 |
|---|---|
| `kind` | `experience` |
| `metadata.kindOfSnapshot` | `weekly-status`（用于识别与目录注入） |
| `metadata.section` | **问题式标题**（如「备份有没有成功」；问题式显著优于陈述式） |
| `metadata.aliases` | 3 个不同**措辞粒度**的问法（正式 / 口语 / 领域词；须换词，换语序无效） |
| `metadata.supports` | 支撑本结论的源记忆 id 列表（禁编造，写入前机械校验） |
| `metadata.source_refs` | 溯源引用 `[{doc_id,title,modified_at,anchor}]`，供跨系统消费 |
| 正文 | 结论先行（正常/已完成/进行中/阻塞…）+ 关键数字 + 要不要处理 |

**检索如何吃到它**：`section` 与 `aliases` 一起参与 3-gram 短语匹配（`LEAFMEM_SECTION_BOOST`）。

**目录注入默认关闭**：可将 active 状态页标题作为短目录注入 `stableContext`（最多 12 条、60s 缓存，约 640 字）。`LEAFMEM_STATUS_PAGE_MAX` 默认 `0`（不注入）；需要时设 `12` 打开。

**演化（不重写旧内容）**：同一主题出新一期 → 旧一期标 `status=superseded` + `supersededBy`，正文一字不改。同主题判定优先用显式 `supersedes`（支持 8 位以上唯一前缀），否则回落到问题式标题的 3-gram 覆盖率 ≥0.6。

**增量模式（默认开启）**：`--since N` 为滚动窗口。生成时把上一期 active 清单喂进 prompt，并对 `supports` 里没有「上期生成之后新记忆」的重写做机械拦截（回落沿用、不写库），防止同批主题每期重写。

**写入纪律**：走 HTTP API + `dedupe:false`（状态页必须独立成条，不能被 0.85 相似度合并）；
更新元数据带 `preserveUpdatedAt:true`（否则 recency 被抬高）。

生成器：`ops/status_page_gen.py`（随仓分发）。常用用法：

```bash
python3 ops/status_page_gen.py --since 7                 # dry-run，只看会生成什么
python3 ops/status_page_gen.py --since 7 --apply         # 写入 + 自动演化旧期（增量模式）
python3 ops/status_page_gen.py --since 7 --no-incremental # 关闭增量基线（全量重生成，慎用）
python3 ops/status_page_gen.py --evolve-only             # 只做同主题清理（不调 LLM）
python3 ops/status_page_gen.py --backfill-refs           # 给已有状态页补 source_refs
python3 ops/status_page_gen.py --backfill-superseded-by  # 给早期缺指针的旧页补 supersededBy
```


---


## 📈 四、基准测试

三个检索配置层级的实测结果（测量时间与口径见文末注记）：

- **内置（零配置）**：不配任何 embedding / rerank 模型与 API Key，仅内置 hash 向量 + 五维加权评分；
- **+ BGE-M3 embedding（未含重排）**：在内置评分上叠加 BGE-M3 向量相似度（0.65/0.35 融合），走硅基流动免费 API；
- **默认配置 = BGE-M3 embedding + bge-reranker-v2-m3 交叉编码器重排**：安装引导配出的形态（重排对 top-40 候选与检索分 60/40 融合，fail-safe）。

完整方法与复现见 [`benchmarks/BENCHMARKS.md`](benchmarks/BENCHMARKS.md)。

| Benchmark | 检索配置 | R@5 | R@10 | NDCG@10 | 需 API Key |
|-----------|---------|-----|------|---------|-----------|
| LongMemEval (500q) | 内置（零配置） | **89.0%** | **93.4%** | **0.825** | 否 |
| LongMemEval (500q) | + BGE-M3 embedding（未含重排） | **95.8%** | **97.0%** | **0.899** | 是（硅基流动免费） |
| LongMemEval (500q) | 默认配置（+ 重排） | **97.0%** | **98.2%** | **0.926** | 是（硅基流动免费） |
| LoCoMo (1986q) | 内置（零配置） | **84.2%** | **92.0%** | **0.734** | 否 |
| LoCoMo (1986q) | + BGE-M3 embedding（未含重排） | **88.3%** | **94.7%** | **0.787** | 是（硅基流动免费） |
| LoCoMo (1986q) | 默认配置（+ 重排） | **90.4%** | **95.5%** | **0.814** | 是（硅基流动免费） |

> **口径注记**：全表为 **2026-12-04 六跑同批重测**（11-29 S1 渐进衰减等评分改动后口径复核）。与 10-22 相比：builtin 两档持平（S1 对基准均匀 importance 数据无影响）；hybrid 档 ±0.6pt 内波动属 embedding 服务批次差异，**无实质回归**。LongMemEval 自 2026-09-11 起受单条 6,000 字写入上限约束按上限切块入库，**不可与 2026-08 旧数字直接比较**。
> 🔴 **测量面边界**：基准走 `memory.search`（非 `recall`），且入库数据无 `[日期·标题]` 锚不建事件簇 ⇒ **事件层缝合、图扩展、事件卡等 recall 侧能力不在本表测量面内**——「基准没涨」不等于这些能力无效（其效果见 3.5c 事件层 A/B：可达视野 64→193）。完整方法、重测论证与逐类目分解见 [`benchmarks/BENCHMARKS.md`](benchmarks/BENCHMARKS.md)。

---

## 📂 附录 A · 文档索引

| 文档 | 内容 |
|------|------|
| [`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md) | API Key 配置、多宿主数据策略 |
| [`docs/USAGE.md`](docs/USAGE.md) | MCP、宿主接入、UI/TUI、导入、存储 |
| [`docs/WORKBUDDY.md`](docs/WORKBUDDY.md) | WorkBuddy 最短接入路径 |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 分层设计、召回流、SQLite schema |
| [`docs/API.md`](docs/API.md) | 核心 API、4 工具、HTTP 路由 |
| [`benchmarks/BENCHMARKS.md`](benchmarks/BENCHMARKS.md) | 基准方法与完整结果 |
| [`INSTALL-KUNLUNXIAOZHI.md`](INSTALL-KUNLUNXIAOZHI.md) | 昆仑小智分步安装引导（macOS/Windows，agent 驱动，含初始导入+画像+hook） |
| [`INSTALL-WORKBUDDY.md`](INSTALL-WORKBUDDY.md) | WorkBuddy 分步安装引导（macOS/Windows，agent 驱动，含初始导入+画像+hook） |
| [`ops/hooks/leafmem-hooks.mjs`](ops/hooks/leafmem-hooks.mjs) | 生命周期 hook 桥脚本（UserPromptSubmit 召回注入 / Stop 自动 capture） |
| [`ops/build-release.sh`](ops/build-release.sh) | release 包打包脚本（解压即用 zip，绕开 npm） |

---

## 📦 附录 B · 包入口（SDK 编程接入）

```text
@xdragonjia/leafmem            # 主入口
@xdragonjia/leafmem/core       # 分层记忆核心
@xdragonjia/leafmem/mcp        # 4 工具 + stdio MCP server
@xdragonjia/leafmem/active     # Active 记忆（context/experience/profile）
@xdragonjia/leafmem/task       # 任务上下文
@xdragonjia/leafmem/entity     # 实体图谱
@xdragonjia/leafmem/retrieval  # 检索（内置/向量/QMD）
@xdragonjia/leafmem/maintenance# 治理（decay/reflect/profile）
@xdragonjia/leafmem/runtime    # 召回上下文组装
@xdragonjia/leafmem/http       # 控制台 HTTP
@xdragonjia/leafmem/adapters   # Hermes/OpenClaw 兼容
```

---

## ⚠️ 附录 C · 能力边界

- **零外部依赖即可运行**：不配任何 API Key 也能召回（内置检索），精度按基准表「内置」一行；配上默认的硅基流动向量化+重排（免费额度）即达「默认配置」一行的水平
- **蒸馏类能力**：默认且唯一的产品路径是 `leafmem-maintenance` 运维技能由宿主模型蒸馏（免费）。SDK 编程接入可另传自定义 inferencer 函数（见 docs/USAGE.md）；未配置时蒸馏降级关闭，不影响基础记忆与召回
- **超大存储**：数万条以上依赖向量重排或检索后端扩展（默认配置已含向量化+重排），内置加权检索在千级规模表现最佳
- **Markdown 宿主桥接为单向**：首次导入后以 SQLite 为准，markdown 仅作展示镜像
- **平台**：支持 macOS / Windows。核心（MCP/记忆/控制台）与开机自启双平台对齐——macOS 用 launchd、Windows 用任务计划程序，安装程序自动选择，体验一致（开机自启 + 崩溃自恢复）

---

## 🔒 附录 D · 许可

专有许可（Proprietary）。LeafMem 当前以私有许可分发，详见 [`LICENSE`](./LICENSE)。

<p align="center"><sub>🍃 LeafMem · Layered long-term memory for AI agents</sub></p>
