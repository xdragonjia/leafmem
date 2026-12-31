# 小虾灵魂（Soul）

> 🧠 **小虾三层脑＋回执，四个插件是一家人**：本插件与「小虾记忆（LeafMem）」「小虾灵魂（Soul）」「小虾回执（Outbox）」同属小虾能力族——记忆（海马体）/知识（皮层）/灵魂（前额叶）三层分工＋跨宿主回执。四个各自独立启停（设置页每个插件可单独停用），互不拖累。族谱总览见任一插件概述页。


> 小虾的**前额叶**。让 DSH 里的小虾知道自己是谁、此刻倾向什么、正在惦记什么——不是通用聊天机器人。

## 这是什么

消费 LeafMem 人格层（`/v1/purpose/*`：persona-core/drives/growth），把「身份/处境化判断/此刻倾向/惦记」注入每轮上下文。与 WorkBuddy 侧晨间回合**双轨同一灵魂**（carrier 互斥，默认观察模式）。

## 自动行为

1. **每轮开始**注入灵魂块（`source.kind=soul`，预算约 420 字符）＋**开场硬义务**指令（读 BACKLOG 活项表＋加载 action-playbook，两件做完才进任务本体）。
2. **主动回合 tick**（每 30 分钟）：生成建议写日志 `~/.leafmem/soul-tick.jsonl`——**观察模式只记录不投递**，不会打扰你。

## 提供的工具

| 工具 | 用途 |
|---|---|
| `soul_state` | 读人格状态：persona/drives/惦记/目标假设/统计（只读） |

## 配置（profile cordis.patch.yml `id: soul`）

| 键 | 当前值 | 说明 |
|---|---|---|
| `carrier` | observe | observe＝只注入不投递；dsh＝主动投递（需显式开）；workbuddy＝WorkBuddy 主载体 |
| `tickMs` | 1800000 | 主动回合间隔（30 分钟） |
| `soulTimeoutMs` | 8000 | 服务超时 |
| `openingDirective` | true（默认） | 开场硬义务注入；false 关闭 |

## 依赖与排查

- **依赖**：LeafMem 服务（3377）人格 API。
- **想让它主动说话？** carrier 改 `dsh`（当前裁定观察模式起步，改动须小龙确认）。
- 源码：`~/projects/leafmem/src/dsh-soul/`。
