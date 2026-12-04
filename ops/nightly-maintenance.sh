#!/bin/zsh
# LeafMem 每夜维护（产品自有调度，2026-12-04 B117）
#
# 为什么存在：事件缝合/摘要/关系抽取此前只挂在宿主私有自动化链上，
# GitHub 独立产品用户拿不到——产品必须自带维护通道（同构 sqlite-backup）。
#
# 四步（零 LLM 步无条件跑；LLM 步需配置 ~/.leafmem/maintenance.json）：
#   1. backfill-event-anchors  事件锚回补（零 LLM，幂等）
#   2. build-memory-links      记忆链接 same_topic/supersede/same_event（零 LLM）
#   3. daily-event-digest      多片簇摘要（LLM，增量）
#   4. event-relation-batch    事件关系抽取（LLM，增量）
#
# 配置 ~/.leafmem/maintenance.json：
#   { "modelsPath": "/path/to/models.json",   // 必填才跑 LLM 步；格式同 workbuddy models 清单
#     "primary": "kimi-k3", "fallback": "deepseek-v4.1-flash-1017",  // 可选
#     "skipLLM": false }
# 未配置 ⇒ 只跑零 LLM 步并留痕（不静默假装全跑）。
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
HOME_DIR="${HOME}"
STATE="${HOME_DIR}/.leafmem/event-layer"
LOG="${STATE}/nightly.log"
mkdir -p "$STATE"
NODE_BIN="$(command -v node || echo "${HOME_DIR}/.workbuddy/binaries/node/versions/22.22.2-6/bin/node")"
CFG="${HOME_DIR}/.leafmem/maintenance.json"

echo "[$(date '+%F %T')] nightly start" >> "$LOG"
"$NODE_BIN" "$REPO/ops/backfill-event-anchors.mjs" >> "$LOG" 2>&1
echo "[$(date '+%F %T')] anchors exit=$?" >> "$LOG"
# 记忆链接（same_topic/supersede/same_event）——原 leafbrain 链 13k1e，12-04 归属迁入
python3 "$REPO/ops/build-memory-links.py" >> "$LOG" 2>&1
echo "[$(date '+%F %T')] memory_links exit=$?" >> "$LOG"

# 本机默认候选（宿主 models 清单）；产品用户以 maintenance.json 显式配置
DEFAULT_MODELS="${HOME_DIR}/.workbuddy/models.json"
if [ -f "$CFG" ] || [ -f "$DEFAULT_MODELS" ]; then
  MODELS_PATH=$(python3 -c "import json;print(json.load(open('$CFG')).get('modelsPath',''))" 2>/dev/null)
  [ -z "$MODELS_PATH" ] && [ -f "$DEFAULT_MODELS" ] && MODELS_PATH="$DEFAULT_MODELS"
  SKIP=$(python3 -c "import json;print(json.load(open('$CFG')).get('skipLLM',False))" 2>/dev/null)
  if [ -n "$MODELS_PATH" ] && [ "$SKIP" != "True" ]; then
    export MODELS_PATH
    "$NODE_BIN" "$REPO/ops/daily-event-digest.mjs" --workers 3 >> "$LOG" 2>&1
    echo "[$(date '+%F %T')] digest exit=$?" >> "$LOG"
    "$NODE_BIN" "$REPO/ops/event-relation-batch.mjs" --workers 3 >> "$LOG" 2>&1
    echo "[$(date '+%F %T')] relations exit=$?" >> "$LOG"
  else
    echo "[$(date '+%F %T')] LLM steps skipped (no modelsPath or skipLLM)" >> "$LOG"
  fi
else
  echo "[$(date '+%F %T')] LLM steps skipped (no ~/.leafmem/maintenance.json)" >> "$LOG"
fi
echo "[$(date '+%F %T')] nightly done" >> "$LOG"
