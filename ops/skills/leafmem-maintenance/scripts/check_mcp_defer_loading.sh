#!/bin/zsh
# check_mcp_defer_loading.sh — 检查 WorkBuddy/昆仑小智 的 MCP defer_loading 配置
# 背景：WorkBuddy/昆仑小智 ≥5.5.1 把未显式声明 defer_loading 的自定义 MCP 默认改为 true
#       （app.asar buildDesiredConfigs 源码证实，与官方文档"默认 false"矛盾，属升级回归），
#       导致工具需 ToolSearch 检索激活、自动化会话易误判"MCP 不可用"。
#       修复：mcp.json 中显式写 defer_loading:false（宿主源码证实显式 boolean 被尊重）；
#       leafmem 安装器 v0.3.20+ 自动写入。
# 用法：直接运行（无需先启动会话）。输出两段：
#       ① 配置事实源——两宿主 ~/.workbuddy/mcp.json 与 ~/.kunlunxiaozhi/mcp.json 直读
#       ② 运行时观测——Electron 会话进程命令行 --mcp-config 实际注入值（若存在）
#       ⚠️ 命令行段可能只含部分 server（如 connector-proxy），以①为准；②仅作对照。

echo "========== ① 配置事实源（mcp.json 直读，以此为准） =========="
python3 << 'PYEOF'
import json, os

for label, path in [
    ("WorkBuddy", os.path.expanduser("~/.workbuddy/mcp.json")),
    ("昆仑小智", os.path.expanduser("~/.kunlunxiaozhi/mcp.json")),
]:
    print(f"\n--- [{label}] {path} ---")
    if not os.path.exists(path):
        print("  ❌ 文件不存在")
        continue
    try:
        with open(path) as f:
            cfg = json.load(f)
    except Exception as e:
        print(f"  ❌ 解析失败: {e}")
        continue
    servers = cfg.get("mcpServers", {})
    print(f"  server 数: {len(servers)}")
    lm = servers.get("leafmem")
    if lm is None:
        print("  ⚠️ 未配置 leafmem")
    else:
        dl = lm.get("defer_loading")
        if dl is False:
            print("  ✅ leafmem defer_loading=false —— 修复生效，工具直连注册")
        elif dl is True:
            print("  ❌ leafmem defer_loading=true —— 工具被转 deferred（改回 false 并重启宿主）")
        else:
            print("  ⚠️ leafmem 无 defer_loading 字段 —— ≥5.5.1 宿主将默认注入 true 转 deferred（须补 false）")
PYEOF

echo ""
echo "========== ② 运行时观测（Electron 会话进程注入值，仅对照） =========="
python3 << 'PYEOF'
import subprocess, json

out = subprocess.run(['ps', '-eo', 'command'], capture_output=True, text=True).stdout
procs = [l for l in out.splitlines() if '--mcp-config' in l and 'Electron' in l and 'grep' not in l]

if not procs:
    print("（未找到带 --mcp-config 的会话进程——宿主未启动或未开过对话，跳过）")
else:
    for raw in procs:
        app = 'WorkBuddy' if 'WorkBuddy.app' in raw else ('昆仑小智' if '昆仑小智' in raw else '?')
        i = raw.find('--mcp-config')
        j = raw.find('{', i)
        try:
            cfg, _ = json.JSONDecoder().raw_decode(raw[j:])
        except Exception as e:
            print(f"[{app}] 配置解析失败: {e}")
            continue
        servers = cfg.get('mcpServers', {})
        print(f"\n=== [{app}] 注入 MCP server 数: {len(servers)} ===")
        print(f"{'server':<26} {'type':<7} defer_loading")
        print('-' * 50)
        for name, s in sorted(servers.items()):
            print(f"{name:<26} {s.get('type','?'):<7} {s.get('defer_loading','(未写)')}")
        lm = servers.get('leafmem', {})
        dl = lm.get('defer_loading')
        if 'leafmem' in servers:
            if dl is False:
                print("✅ leafmem defer_loading=false —— 修复生效，工具直接加载")
            elif dl is True:
                print("❌ leafmem defer_loading=true —— 修复未生效（检查 mcp.json 或宿主强制覆盖）")
            else:
                print("⚠️ leafmem 无 defer_loading 字段 —— 默认已改为 deferred")
PYEOF
