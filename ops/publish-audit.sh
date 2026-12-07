#!/bin/zsh
# LeafMem 发布卫生审计 (publish-audit.sh)
# 触发：npm prepublishOnly / 手动 zsh ops/publish-audit.sh / CI
#
# 把三起真实事故固化为检测规则：
#   ① 2026-08-08 node_modules 软链误入 git（暴露 marvmem 路径）
#   ② 2026-08-10 plist 明文 SiliconFlow API Key 险随模板入库
#   ③ 2026-08-10 marvmem 残留引用
# 原则：发现任何"不该进仓库/不该发布的东西"立即 exit 1 阻断发布。
set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
FAIL=0
RED=$'\033[31m'; GRN=$'\033[32m'; NC=$'\033[0m'
bad() { echo "${RED}❌ $1${NC}"; FAIL=1; }
ok()  { echo "${GRN}✅ $1${NC}"; }

echo "═══ LeafMem 发布卫生审计 ═══"

# ---- 0. 判定域过滤：只审「会进仓库或会发布」的内容 ----
# 2026-11-23 修复：原各项直接 grep 磁盘全量，会把 .gitignore 排除的运行产物
# （如 ops/skills/*/runs/*.json）当成品牌残留而阻断推送（实测 runs 跟踪数=0，
# 属判据假阳性）。审计对象应为「git 跟踪的文件 ∪ dist/ 构建产物」。
# 非常规输出行（如 "Binary file ... matches"，取不到真实路径）一律保留，宁误报不漏报。
shippable_only() {
  local line f
  while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    f="${line%%:*}"
    if [[ ! -e "$f" ]]; then echo "$line"; continue; fi
    # git 跟踪源码∪公开 ops 域∪dist；未跟踪运行记录仍由 npm/zip 内容域审计。
    # 🔴 2026-12-07 修：ops/* 白名单须排除 gitignore 的运行产物（runs/ 等）——
    #    11-23 修复意图即「运行产物不算发布面」，但 ops/* 整目录放行把
    #    ops/skills/*/runs/*.json（已 ignore、跟踪数 0）重新放进判定域，
    #    今晨巡检新生成的 runs 文件即触发假阳性阻断 push（实证 pattern_compliance_20261207.json）。
    if [[ "$f" == dist/* ]]; then echo "$line"; continue; fi
    if [[ "$f" == ops/* ]] && ! git check-ignore -q -- "$f" 2>/dev/null; then echo "$line"; continue; fi
    git ls-files --error-unmatch -- "$f" >/dev/null 2>&1 && echo "$line"
  done
}

path_hits() {
  # Python 完整消费上游，避免 grep -q + pipefail 的 SIGPIPE 假绿；自身检测词行除外。
  grep -rn "/Users/dragon/\|/Users/[^/]*/WorkBuddy/\|~/.leafmem/memory.sqlite" \
    src/ ops/ docs/ README.md 2>/dev/null | grep -v "publish-audit.sh" \
    | python3 -c 'import re,sys
for line in sys.stdin:
 if not line.strip() or line.startswith("ops/publish-audit.sh:"): continue
 if "/Users/" in line: print(line.rstrip())
 elif "~/.leafmem/memory.sqlite" in line:
  # 标准运行位置的公开用户文档/运维说明可保留；实际私有库文件由 DATA/包清单拦截。
  if line.startswith(("README.md:","docs/","ops/")): continue
  print(line.rstrip())'
}

# ---- 1. 密钥/凭据（真实 SiliconFlow key + 常见 key 形态）----
KEYS=$(grep -rn "sk-[a-zA-Z0-9]\{25,\}" dist/ src/ ops/ docs/ README.md package.json 2>/dev/null \
  | grep -v "mermaid" | grep -v "node_modules" | shippable_only)
if [[ -n "$KEYS" ]]; then bad "源码/产物中发现疑似 API Key:\n$KEYS"; else ok "无明文 API Key"; fi
NPM_TOKEN=$(grep -rn "npm_[a-zA-Z0-9]\{30,\}" dist/ src/ ops/ package.json 2>/dev/null | shippable_only)
if [[ -n "$NPM_TOKEN" ]]; then bad "发现 npm token"; else ok "无 npm token"; fi

# ---- 2. 个人数据（姓名/真实邮箱/工作内容）----
PRIV=$(grep -rn "贾小龙\|xdragonjia@hotmail\|巡察\|昆仑数智\|党委\|玉门" \
  dist/ src/ ops/ docs/ design/ README.md package.json 2>/dev/null | grep -v "node_modules" | grep -v "publish-audit.sh" | shippable_only)
if [[ -n "$PRIV" ]]; then bad "发现个人/工作敏感信息:\n$PRIV"; else ok "无个人敏感信息"; fi

# ---- 3. 数据文件（记忆库/镜像不该被打包发布）----
# 精确枚举 SQLite 附属文件后缀（-wal/-shm/-journal），避免 *.sqlite-* 通配
# 误伤含 "sqlite-backup" 字样的模板/脚本（2026-08-10 举一反三审计修复）。
DATA=$(find . -name "*.sqlite" -o -name "*.sqlite-wal" -o -name "*.sqlite-shm" \
       -o -name "*.sqlite-journal" -o -name "full-dump*" \
  | grep -v node_modules | grep -v "\.git/")
if [[ -n "$DATA" ]]; then bad "发现数据文件:\n$DATA"; else ok "无记忆数据文件"; fi

# ---- 4. git 索引中不应有的条目（软链/目录误入）----
BAD_GIT=$(git ls-files -s | awk '$1==120000{print $4}')  # 120000=symlink
if [[ -n "$BAD_GIT" ]]; then bad "git 索引中存在软链条目:\n$BAD_GIT"; else ok "git 索引无软链"; fi
if git ls-files | grep -q "^node_modules"; then bad "node_modules 被 git 追踪"; else ok "node_modules 未入库"; fi

# ---- 5. marvmem 品牌残留（产品化完整性）----
# ops/ 也在检测范围内（0.2.0 审查 M2），但排除审计脚本自身，
# 否则会命中本规则自己的检测正则。
# 2026-11-23：加 shippable_only 过滤，运行产物（gitignore）不计入品牌残留。
MARV=$(grep -rn "marvmem" dist/ src/ ops/ docs/ README.md package.json 2>/dev/null \
  | grep -v "mermaid" | grep -v node_modules | grep -v "publish-audit.sh" | shippable_only)
if [[ -n "$MARV" ]]; then bad "发现 marvmem 品牌残留:\n$MARV"; else ok "无 marvmem 残留"; fi

# ---- 5.5 目录边界（设计/私有项目档案不进入发布面）----
# 2026-12-02：原审计不含 design/，人格私有设计因此进入本机提交。
# 私有项目档案在 outputs/项目/leafmem-productization；源码仓只允许公开用户文档。
if git ls-files | grep -q '^design/'; then
  bad "git 索引存在 design/ 项目档案（应迁 outputs 项目，不进入发布面）"
else ok "无 design/ 项目档案入库"; fi
if [[ -d design ]]; then
  bad "工作树存在 design/（即使未跟踪也须迁移/清理，防误提交）"
fi
PATH_HITS=$(path_hits | shippable_only)
# 禁止尾接 grep -q：pipefail 下首行早退会 SIGPIPE 上游，有命中也会假绿。
if [[ -n "$PATH_HITS" ]]; then
  bad "公开源码/文档含本机绝对路径或真实运行库路径:\n$PATH_HITS"
else ok "公开面无本机绝对路径/真实运行库引用"; fi

# ---- 6. dist 是否存在且为最新构建 ----
if [[ ! -d dist ]]; then bad "dist/ 不存在，先 npm run build"; else ok "dist/ 存在"; fi

# ---- 6.5 npm 打包产物审计（最可靠：实际生成 tgz 再检查清单）----
if command -v npm >/dev/null 2>&1; then
  PACK_TMP=$(mktemp -d)
  TGZ=$(npm pack --pack-destination "$PACK_TMP" --silent 2>/dev/null | tail -1)
  if [[ -n "$TGZ" && -f "$PACK_TMP/$TGZ" ]]; then
    PACK_LIST=$(tar -tzf "$PACK_TMP/$TGZ" 2>/dev/null)
    # BAD_PACK 累加而非覆盖（0.2.0 审查 m3b）：否则多条命中只报最后一条原因。
    BAD_PACK=""
    pack_bad() { BAD_PACK="${BAD_PACK}${BAD_PACK:+；}$1"; }
    [[ -n $(printf '%s\n' "$PACK_LIST" | grep -iE "\.sqlite|full-dump|agent-service\.json|(^|/)\.env$") ]] && pack_bad "数据/密钥文件"
    [[ -n $(printf '%s\n' "$PACK_LIST" | grep -E "package/node_modules") ]] && pack_bad "node_modules"
    # 工作树 runs/ 不是可分发实现；pyc 属构建垃圾。打包器必须剔除而非靠审计记忆。
    [[ -n $(printf '%s\n' "$PACK_LIST" | grep -E "(^|/)(runs|__pycache__)/|\.py[co]$") ]] && pack_bad "运行产物/构建垃圾"
    [[ -n $(printf '%s\n' "$PACK_LIST" | grep -iE "\.plist" | grep -ivE "\.plist\.template") ]] && pack_bad "部署 plist（可能含密钥）"
    [[ -n $(printf '%s\n' "$PACK_LIST" | grep -iE "marvmem") ]] && pack_bad "marvmem 残留"
    [[ -n $(printf '%s\n' "$PACK_LIST" | grep -E "package/(design|projects|memory|backups|tmp|logs)/") ]] && pack_bad "项目/运行私有目录"
    [[ -n $(printf '%s\n' "$PACK_LIST" | grep -E "package/(agent-service\.json|memory\.sqlite|capture-state\.json)$") ]] && pack_bad "运行数据/凭据"
    [[ -n $(printf '%s\n' "$PACK_LIST" | grep -E "package/design/") ]] && pack_bad "设计档案"
    PACK_CONTENT=$(tar -xOf "$PACK_TMP/$TGZ" $(printf '%s\n' "$PACK_LIST" | grep -E '\.(md|js|mjs|ts|py|json|sh|xml|template)$') 2>/dev/null | grep -E "贾小龙|xdragonjia@hotmail|巡察|昆仑数智|党委|玉门|/Users/dragon/[^/]+/")
    [[ -n "$PACK_CONTENT" ]] && pack_bad "包内私有工作信息/本机路径"
    if [[ -n "$BAD_PACK" ]]; then
      bad "npm 打包产物不干净：$BAD_PACK"
    else
      ok "npm 打包产物干净（$(echo "$PACK_LIST" | grep -c '^package/' | tr -d ' ') 个文件）"
    fi
    rm -rf "$PACK_TMP"
  else
    rm -rf "$PACK_TMP"
    echo "⚠️  npm pack 失败，跳过打包产物审计"
  fi
else
  echo "⚠️  npm 不可用，跳过打包产物审计"
fi

# ---- 6.8 CHANGELOG 正文↔版本索引一致性（2026-12-05 立）----
# 事故同型两次：11-28 根 CHANGELOG 索引漏 3 行、12-05 leafmem-maintenance 索引漏 9 行。
# 模式「正文与索引双写不同步」：收尾 git status 发现不了，须在此汇聚点机械拦截。
# 判据/自检：python3 ops/check-changelog-index.py [--self-test]（9 项含事故同型负例）。
if command -v python3 >/dev/null 2>&1; then
  if CL_OUT=$(python3 ops/check-changelog-index.py 2>&1); then
    ok "CHANGELOG 正文↔索引一致"
  else
    bad "CHANGELOG 索引不一致:\n$CL_OUT"
  fi
else
  echo "⚠️  python3 不可用，跳过 CHANGELOG 索引审计"
fi

# ---- 7. package.json 版本与 tag 一致性提示 ----
VER=$(/usr/bin/python3 -c "import json;print(json.load(open('package.json'))['version'])")
if git tag -l | grep -q "v$VER"; then ok "git tag v$VER 已存在"; else echo "⚠️  git tag v$VER 尚未创建（发布后建议补打）"; fi

echo "═══════════════════════════"
if [[ $FAIL -ne 0 ]]; then
  echo "${RED}发布卫生审计未通过，已阻断发布。${NC}"
  exit 1
fi
echo "${GRN}发布卫生审计全部通过。${NC}"
exit 0
