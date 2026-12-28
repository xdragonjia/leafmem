# LeafMem × DeepSeek Harness 安装引导

> 面向 **DeepSeek Harness 官方桌面版**（macOS，0.2.2-rc.5+）。
> DSH 无 mcp.json——LeafMem 通过**官方插件机制**接入（dsh-leafmem 插件＝MCP 等价物）。
> 前提：DSH 已安装（/Applications/DeepSeek Harness.app）＋LeafMem 服务运行中（leafmem-agent service status）。

## 一、安装步骤（WorkBuddy/小虾执行）

1. **宿主配置**：`leafmem-agent install dsh`（写 `~/.dsh/leafmem.json`，scope 随当前记忆拓扑——共用→agent:workbuddy，分拆→agent:dsh）。
2. **插件挂载**：dsh-leafmem 插件源码在 `ops/dsh-plugin/`（依赖自包含）。在 `~/.dsh/profiles/desktop/cordis.patch.yml` 的 `- insert:` 下追加（🔴 4 空格缩进）：
   ```yaml
       - id: leafmem
         name: '@local/dsh-leafmem'
         config:
           leafmemApiKeyEnv: DSH_LEAFMEM_API_KEY
           leafmemMaxChars: 4500
           leafmemTimeoutMs: 20000
           capture: true
   ```
   `package.json` 加 `"@local/dsh-leafmem": "file:<leafmem仓库>/ops/dsh-plugin"`＋建 node_modules 链接。
3. **凭据**：`~/.dsh/.credentials.yaml` 加 `DSH_LEAFMEM_API_KEY`（官方 credentials-local 通道）。
4. **净环境重启 DSH**（🔴 WorkBuddy shell 的 ELECTRON_RUN_AS_NODE=1 会污染，须 env -i）：
   `python3 ~/.workbuddy/skills/workbuddy-dsh-bridge/scripts/dsh_ctl.py restart --debug-port 9233`

## 二、验证（真实会话铁证，禁 mock 宣称完成）

1. 发一条测试消息（ui_send.mjs 或手动）。
2. 读会话日志：`python3 ~/.workbuddy/skills/workbuddy-dsh-bridge/scripts/session_read.py --proof leafmem`——应见 `user/message source.kind=leafmem` 注入块。
3. console 宿主接入页（http://127.0.0.1:3377/console）应显示 **DeepSeek Harness** 卡（就绪）。

## 三、职责边界

- **dsh-leafmem**：记忆 recall 注入＋turn/end capture＋memory_recall 工具。
- **dsh-leafbrain**（独立插件）：语义层/WeKnora/实体/cypher 知识服务。
- 旧 workbuddy-shared 已彻底退役移除（2026-12-28：依赖/insert/安装副本全清），禁再装回（防双注入）。

## 四、每日日志回流

DSH 会话→每日摘要：`ops/dsh-session-digest.py`（多帧 zstd 安全）→`~/.dsh/memory-daily/`；
LeafMem 哨兵（05:30）自动 ingest（--source dsh）。DSH 工作不会落下。
