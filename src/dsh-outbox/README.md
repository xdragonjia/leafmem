# 小虾回执（Outbox）

> 🧠 **小虾三层脑＋回执，四个插件是一家人**：本插件与「小虾记忆（LeafMem）」「小虾灵魂（Soul）」「小虾回执（Outbox）」同属小虾能力族——记忆（海马体）/知识（皮层）/灵魂（前额叶）三层分工＋跨宿主回执。四个各自独立启停（设置页每个插件可单独停用），互不拖累。族谱总览见任一插件概述页。


> **跨宿主完成回执**。DSH 副脑每干完一轮活，无条件告诉 WorkBuddy 主脑——不靠 prompt 约定，系统机制保证。

## 为什么需要它

2026-12-12 两起事故：①检查点终验全过但 prompt 忘写回投 → 主脑空转 1 小时；②忙时 UI 注入 sent:true 却静默丢弃。小龙裁定：「副脑应该在完成工作后无条件的主动告知主脑；通讯机制仅依靠对话框写入太脆弱」。

## 自动行为

监听官方 `agent/status`（running→idle＝一轮完成）：
1. **无条件**追加回执到 `~/.dsh/outbox/completions.jsonl`（append-only，含会话 id/标题/时刻/末条回复摘要指针）——**文件是权威通道**。
2. **尽力**唤醒 WorkBuddy（wb_wake，detached 不阻塞）；忙/失败写 `pending-notify.jsonl` 队列，独立进程 30 分钟内退避重试。UI 通知失败**不丢回执**。
3. 同会话 60 秒防抖（debounceMs）。

## 提供的工具

| 工具 | 用途 |
|---|---|
| `outbox_status` | 查回执通道状态与文件路径（只读） |

## 主脑侧怎么消费

WorkBuddy 侧 `outbox_consume.py`（列未读/--ack）；被唤醒后/收尾前必跑。foreign 回执禁接续禁 ack。

## 配置（profile cordis.patch.yml `id: outbox`）

| 键 | 当前值 | 说明 |
|---|---|---|
| `notify` | true | 尽力 UI 通知；false 只写文件 |
| `debounceMs` | 60000 | 同会话防抖窗口 |
| `outboxFile` | ~/.dsh/outbox/completions.jsonl | 权威回执文件 |

## 排查

- **主脑没收到？** 先看文件有没有新行（权威）；再看 `~/.dsh/outbox/notify.log`（UI 通道尽力而为）。
- 源码：`~/projects/leafmem/src/dsh-outbox/`。
