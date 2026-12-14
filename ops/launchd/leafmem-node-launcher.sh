#!/bin/bash
# LeafMem agent 启动包装器（产品内置，2026-09-01 收编；2026-12-14 升级双树解析）
# 解决问题：launchd plist 写死受管 node 精确版本路径，WorkBuddy 升级 node
# 后旧版本目录被删，launchd 拉起失败 exit 78（EX_CONFIG），console :3377 不可达。
# 机制：启动时动态解析 WorkBuddy 受管 node。
# 🔴 2026-12-14（WorkBuddy 5.13.1 实证）：宿主把受管 node 迁到
#    binaries/node/platforms/<os>-<arch>/versions/ 新布局，旧树 binaries/node/versions/
#    不再被维护、随时可能被清理。解析顺序升级为四级兜底：
#    platforms/current → platforms glob(sort -V) → 旧树/current → 旧树 glob；
#    均失败再兜底 ~/bin/node-stable（同款双树 wrapper）；全失败 exit 78 报可诊断错误。
# 部署：plist ProgramArguments 首元素指向本脚本（模板占位符 __LEAFMEM_REPO__）。
NODE_BIN=""
for BASE in "$HOME/.workbuddy/binaries/node/platforms/darwin-arm64/versions" \
            "$HOME/.workbuddy/binaries/node/versions"; do
  [ -d "$BASE" ] || continue
  VER="$(tr -d '[:space:]' < "$BASE/current" 2>/dev/null)"
  if [ -n "$VER" ] && [ -x "$BASE/$VER/bin/node" ]; then
    NODE_BIN="$BASE/$VER/bin/node"
    break
  fi
  CAND="$(ls -d "$BASE"/*/bin/node 2>/dev/null | sort -V | tail -1)"
  if [ -n "$CAND" ] && [ -x "$CAND" ]; then
    NODE_BIN="$CAND"
    break
  fi
done

if [ -z "$NODE_BIN" ] && [ -x "$HOME/bin/node-stable" ]; then
  NODE_BIN="$HOME/bin/node-stable"
fi

if [ -z "${NODE_BIN:-}" ] || [ ! -x "$NODE_BIN" ]; then
  echo "[leafmem-node-launcher] FATAL: no usable managed node found (platforms tree, legacy tree, ~/bin/node-stable all failed)" >&2
  exit 78
fi

exec "$NODE_BIN" "$@"
