# 小虾记忆（LeafMem）

> 🧠 **小虾三层脑＋回执，四个插件是一家人**：本插件与「小虾记忆（LeafMem）」「小虾灵魂（Soul）」「小虾回执（Outbox）」同属小虾能力族——记忆（海马体）/知识（皮层）/灵魂（前额叶）三层分工＋跨宿主回执。四个各自独立启停（设置页每个插件可单独停用），互不拖累。族谱总览见任一插件概述页。


> 小虾的**长期记忆·海马体**。让 DSH 里的小虾记住跨会话的事实、教训、偏好——每轮自动召回，回合结束自动沉淀。

## 这是什么

DSH 宿主本身没有跨会话记忆。本插件把本机 **LeafMem 记忆服务**（`http://127.0.0.1:3377`）接入 DSH，与 WorkBuddy 侧共享同一份记忆库（scope 随拓扑读 `~/.dsh/leafmem.json`，当前 `agent:workbuddy`）。

三层脑分工（2026-11-29 裁定，禁合并）：
| 插件 | 角色 | 管什么 |
|---|---|---|
| **本插件 dsh-leafmem** | 海马体 | 记忆事实的存与取 |
| dsh-leafbrain | 知识皮层 | 语义/制度/晶体等知识 |
| dsh-soul | 前额叶 | 我是谁、我想做什么 |

## 自动行为（无需你操作）

1. **每轮开始**：拿你的消息去 LeafMem 召回相关记忆，以 `source.kind=leafmem` 注入上下文（上限 4500 字符，45 秒同文缓存防重复付费）。
2. **每轮结束**（正常完成时）：把本轮值得沉淀的内容自动写回记忆库（capture）。
3. 服务不可达时**静默降级**（fail-open）：不注入、不报错、不阻塞对话。

## 提供的工具（模型可主动调）

| 工具 | 用途 | 注意 |
|---|---|---|
| `leafmem_memory_recall` | 按自然语言召回记忆 | 只读 |
| `leafmem_memory_remember` | 写入一条持久记忆 | ⚠️ 可能**合并覆盖**相似旧记录（响应报 merged=true）；同主题更新优先用 update |
| `leafmem_memory_update` | 按 id 修正/扩展既有记录 | 先 recall 拿 id，避免破坏性合并 |

## 配置（profile cordis.patch.yml `id: leafmem`）

| 键 | 当前值 | 说明 |
|---|---|---|
| `leafmemMaxChars` | 4500 | 每轮注入预算 |
| `leafmemTimeoutMs` | 20000 | 服务超时 |
| `capture` | true | 回合结束自动沉淀 |
| `recallCacheTtlMs` | 45000（默认） | 同文召回缓存；0 关闭 |
| `leafmemApiKeyEnv` | DSH_LEAFMEM_API_KEY | 凭据经官方 credentials 接缝 |

## 依赖与排查

- **依赖**：LeafMem 服务在本机 3377 端口运行（`launchctl list | grep leafmem`）。
- **没注入？** ①服务是否在跑 ②凭据是否配置 ③会话日志查 `source.kind=leafmem`（`session_read.py --proof leafmem`）。
- 源码：`~/projects/leafmem/ops/dsh-plugin/`；测试：同目录 `tests/`。
