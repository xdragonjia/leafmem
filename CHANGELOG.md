## [Unreleased] - 2026-12-31（DSH 0.4.0-rc.2 适配验证：三插件零改动兼容）

### Verified
- **rc.2 适配审计（小虾记忆/小虾灵魂/小虾回执三插件）**：rc.1↔rc.2 全量 hash diff（docs+packages 16,500 文件）＝499 变更（448 版本 bump＋43 实质＋3 新增指南）；三插件消费的官方契约（agent/pre-step waterfall／session/event／agent/status／ctx.tools.register／ctx.effect）**所在包零变更**（43 实质全在 client/ui-*＋fs/util/file-operations）。唯一破坏性变更＝官方 writeText 新建文本 0600→0644：三插件**零 ctx.fs 消费**（全 node:fs 直写，默认 mode 不受该变更影响）＝无需迁移。engines `>=0.3.0-rc.4 <0.5.0-0` 覆盖 rc.2。
- **rc.2 真机消费侧铁证**（2026-12-31 10:03 测试轮 session-a709f533）：leafmem 注入 `source.kind=leafmem form=recall scope=agent:workbuddy`✅／soul 注入 `source.kind=soul form=persona-state`（此刻倾向 53%/52% 真值）✅／outbox `agent/status` running→idle 触发 completions.jsonl 新记录（at=02:03:13Z turn-complete digest 含回复「收到」）✅。leafbrain 见其仓 CHANGELOG 同日条目。
- 结论：**三插件零改动兼容 rc.2**，无适配项。

## [Unreleased] - 2026-12-26（哨兵补跑双修：OPENING_DIRECTIVE 去硬编码路径＋B304 测试时钟冻结）

### Fixed
- **OPENING_DIRECTIVE 硬编码 /Users/dragon 被 publish-audit 拦截**：e967994（12-25）提交时未跑审计，pre-push 阻断 4 个积压提交。修＝`join(homedir(),…)` 运行时展开，本机渲染逐字一致（断言验证）；audit＋539 测试全绿后推送。commit 7f967c5。教训：**提交≠可推送，涉公开面改动 push 前必跑 `npm run audit`**（pre-push 是兜底不是首检）。
- **B304 flow 测试墙钟耦合（CI run 51871393673 红）**：seed 用 Date.now()-N 分钟，隐含①与请求同本地日历日②本地时刻≥02:00 两前提，UTC runner 00:3x 全破（1!==3）。修＝测试进程内冻结 Date.now 到本地正午（finally 恢复＋恢复断言），产品代码零改动。验证＝4 时区（本地/UTC/New_York/Kiritimati）8/8 绿＋双向负例（撤冻结必红/注入 todayIdx 缺陷必红）＋全量 539 pass。commit 04ade5b。判据固化→action-playbook coding-minimalism §十一第六条。

## [Unreleased] - 2026-12-25（B337 身份注入面重构产品侧：B338 DSH 适配块覆写根治＋P4b 开场硬义务＋mcp_call 截断修复）

### Fixed
- **B338 installInstructions dsh 分支专属模板（DSH 记忆块覆写根治）**：任何 update/install/repair/topology 刷新经 installInstructions 非 WB 家族分支写通用 instructionBlock（memory_write/task_append/commit 工具名＋agent:dsh scope），对只有 leafmem_memory_{recall,remember,update} 三工具、插件硬绑 agent:workbuddy 的 DSH 双错。修法＝installInstructions 加 dsh 分支走 dshInstructionBlock（DSH 三工具名＋scope 从 ~/.dsh/leafmem.json 读），覆盖全部调用方（installAgent:205 直调＋setMemoryTopology:701＋HTTP /install /repair /topology）；--skip-instructions 只护 CLI 护不住 HTTP 面故不采用。三轮独立评审（6→2→1 fatal 收敛）＋xiaolong 主人卡视角 6 处补修。commit 78e192d。
- **leafmem_mcp_call.py 去 1500 硬截断＋错误 exit 非 0**：active_get 输出 2,003B 被 [:1500] 截断致 profile 块整体丢失（B337 P4 画像取数通道前置）；RPC_ERROR/PARSE_ERR 原只 print 仍 exit 0。修后实跑取到画像全文 1,664 字符＋负例 exit 1×2。

### Added
- **P4b dsh-soul 开场硬义务（OPENING_DIRECTIVE）**：renderSoulBlock 第 5 参 opening（空串=关闭向后兼容），硬义务措辞「非参考，每任务必做」置块首＋预算豁免（先砍惦记/判断不砍开场令）；config.openingDirective 默认开。复用现有 pre-step 链不新建插件（小龙简洁性裁定）。commit e967994。

### Verified
- 全量 npm test：539 tsx pass（+B338 2 例＋P4b 1 例 4 断言）＋8 mjs 套件全绿；tsc/build exit 0。
- B338 负例：测试断言首跑 2 失败＝注释解释词假阳性（剥 HTML 注释后检指令正文），修断言非改产品。
- P4b 消费侧铁证：DSH 真实会话 session-5908c49d 注入在位＋tools.read BACKLOG＋tools.skill action-playbook 真实调用（回复报 B244/B336 活项）；pnpm file: 依赖是拷贝非软链（inode 实证），已同步 desktop+_bootrig 两 profile 副本＋重启。
- 服务重启：launchctl kickstart com.leafmem.agent（PID 1361 health ok）；DSH dsh_ctl restart 带正确端口。
- 关联：WorkBuddy 侧身份文件重构（SOUL 7816/USER 6620/uMEM 2758/AGENTS.dsh 42307B）＋生成器 render_dsh_agents.py＋观察窗 B341，见 outputs/项目/WorkBuddy能力体系/design/身份注入面全体系重构-设计-20261225.md。

## [Unreleased] - 2026-12-20（B300 跨日合并守卫＋台账字段保护：remember 覆盖事故谱系第 8+ 次后引擎层根治）

### Fixed
- **B300-L1 remember 跨日事件守卫（threshold-dedupe 静默覆盖根治）**：同任务跨日跑次记录（同 kind＋同模板）相似度必然过阈，但事件日期不同＝不同事实，legacy threshold-dedupe 整段替换＝静默数据损坏（事故谱系 09-07/09-26×4/11-06/11-14/11-25/12-20 共 8+ 次；纪律层 --no-dedupe/日期锚/tags 差异化全部实证失效）。修法下沉 core 汇聚点（11-20 小龙「纪律下沉汇聚点」裁定同构）：①候选收集阶段跨日候选降权队尾（有同日候选永远轮不到跨日合并；无同日候选时跨日最佳候选进 legacy 分支由守卫拒绝留审计标记）；②legacy 分支整段替换前 crossDayGuard 判定——两侧事件日期（extractEventTime＋metadata.day）规范化 YYYY-MM-DD 后比较，不同→拒合并改新建＋metadata.crossDayGuard＋stderr CROSS-DAY GUARD；任一缺失 fail-open 照常合并（不误伤无日期 preference/lesson 合法更新与 bridge 幂等重导）。③enrich.ts 日期解析两处边界修（评审 F1）：尾部 \b 改 (?!\d)（ISO datetime 头 2026-12-20T11:00 原整串漏配）；firstDate 按文本位置取最早命中（混排文本原按 pattern 数组顺序取到引用日期）。④F6 非等价同日合并保全 previousContent（同日覆盖盲区从不可逆丢失降级为可恢复，与 evaluator-contradict 同构）。
- **B300-L2 update 受保护台账键守卫（E-10 根治）**：11-19 模式三件套回填批整包 replace 抹掉 6/9 promoted_to 回标（11-20 默认浅合并修复后显式 replace/null 路径仍活，eb28e52f 11-30 再丢）。新增 PROTECTED_LEDGER_KEYS（promoted_to/mergedOver/shrinkGuard/crossDayGuard/supports/changelog/previousContent/contradicted/previousHash/hash/revision/verificationKeys/verifications/personaRole）：replace 路径旧保护键自动前滚（除非 patch 显式携带新值）；null-删除保护键拒绝（skip＋stderr LEDGER GUARD）；显式 forceProtected:true 才放行（审计出口）。四通道透传（core types/platform types＋service/http routes/mcp handler schema＋patch）。recallCount/eventTime 等可再生统计不入保护，legacy 非保护键语义逐字保持。

### Verified
- 全量 npm test 532/532 pass（新增 B300-L1 8 例＋B300-L2 6 例；3 个 legacy replace 断言按新语义更新）；负例注入双守卫各自可红（L1 守卫条件置 false→4 例红；L2 force 恒 true→7 例红）；tsc/build exit 0；dist 产物符号核验（crossDayGuard/PROTECTED_LEDGER_KEYS/forceProtected 四通道全在）。
- 真实服务 E2E（launchctl kickstart 重启后，独立 scope agent:guard-e2e）：L1 跨日同模板新建＋guard 标记＋旧记录逐字完整／同日合并＋previousContent 保全／MCP 新起 stdio 进程跨日新建（F5 通道覆盖）；L2 replace 前滚 promoted_to＋supports／null 删拒／forceProtected 放行（HTTP 通道 6/6 断言 True）。测试数据全删回读 0。
- 独立评审（P2 子 agent 0 fatal＋5 Should fix 全纳入；P2.5 内阁芒格/塔勒布；P2.6 直答外部经验对照）；设计＝outputs/项目/leafmem-productization/design/跨日合并守卫-根治设计-20261220.md。
- 编排面同步（Layer0 双保险）：9 个技能编排/SKILL 的跨日跑次 remember 行补 --no-dedupe（sun1100/baseline_snapshot/DB prompt 已由审计 Layer0 闭环，本次补 klzl-jijian-news/0200/0230/0020/0330/0400/ai-weekly/ai-news×2）；全域复扫裸 remember 编排行 0。
- 残余边界（如实披露）：同日覆盖不拦（previousContent 保全兜底）；无日期记录 fail-open；存量 MCP 进程（宿主按会话 spawn）须重启方加载新 dist；显式旧 eventTime 模板复制场景由 previousContent 兜底。

## [Unreleased] - 2026-12-19（UPS 双钩子覆盖根治：安装器不再在聚合器已含 leafmem 时追加独立 UserPromptSubmit 条目）

### Fixed
- **开场注入被静默吞掉（12-19 会话现场取证）**：宿主 `aggregateSettledResults` 对多个 hook 的 `hookSpecificOutput` 做对象展开（`{...acc, ...cur}`），`additionalContext` 同名 key 后者覆盖前者。`~/.workbuddy/settings.json` 自 12-03 起 UserPromptSubmit 同时挂着聚合器 `user_prompt_hooks_agg.py`（开场双动作/资产地图/本体提醒/落地闸/LeafMem recall 五合一）与一条独立 `leafmem-hooks.mjs` 条目（安装器 `mergeHooks` 只剔除 `leafmem-hooks.mjs` 自身条目、不识别聚合器已打包它）→ 后者跑在后、整包覆盖聚合器输出，12-19 会话首轮「开场双动作」注入从未到达模型。
  修复：`src/agents/hooks.ts` `mergeHooks` 改为 async 并新增 `entryBundlesLeafmem()`——遍历既有 UserPromptSubmit 条目引用脚本文件内容，若含 `leafmem-hooks.mjs` 标记（＝聚合器已含）则不再追加独立条目；其余事件（SessionStart/Stop）照常安装。宿主侧已手工移除 settings.json 中重复条目（备份 `backups/00system/ups-dualhook-fix-20261219/settings.json.before`），单条聚合器实跑输出 10,935 字符、开场双动作位于第 0 字符、五路注入齐全。
### Verified
- 安装器回归 `test/agent-install.test.ts` 新增「聚合器已含 leafmem 时不得追加独立 UPS」：回退修复态红（`not ok 8` 聚合器已含 leafmem 时不得再追加独立 UPS 条目）→修复态绿；全量 `npm test` 517 tsx pass（+14/22/24/10 mjs 全绿）；`npm run check`/`build`/`audit` 全 0。

## [Unreleased] - 2026-12-19（控制台「惦记」表排序修正：createdAt 降序，从近到远）

### Fixed
- **小龙截图反馈：动机层「惦记」表顺序乱、未按时间从近到远**。根因：`listThoughts` 按 `hits` 降序（重复提及次数），与页面「时间」列的语义不一致；`hits=9` 的 12-13 旧条目排在 `hits=1` 的 12-19 条目之前。修复：`src/core/purpose-manager.ts` `listThoughts` 改 `createdAt` 降序（从近到远），`hits` 仅同刻 tiebreak——与 B154「热度≠有效性」同口径；`selectRelevantThoughts` / `filterThoughtsForTick` / `morning_purpose._thought_fresh` / `render_soul_daily` 各消费方均按相关度或 createdAt 自行排序，不依赖本顺序（已 grep 全消费方核实）。B264 设计里「hits-desc 排序保留——pre-step 注入语义仍要热度」的前提经实证不成立（pre-step 排序只按 score＋createdAt，不看 hits），一并订正。
### Verified
- 回归测试 `test/s2-purpose-manager.test.ts` 新增「createdAt desc (newest first), hits only breaks ties」：修前红（旧代码 actual: old-high-hits 第一）→修后绿；全量 `npm test` 516 tsx tests pass（含 b258/b264/b282 等 mjs 套件 24/24、10/10）；`npm run check` 0；`npm run build` 0；`launchctl kickstart -k` 重启服务后生产 `GET /v1/purpose/thoughts?scope=agent:workbuddy` 回读 145 条全部 `createdAt` 降序（monotonic desc: True），首条为 12-19 19:44 条目。

## [Unreleased] - 2026-12-18 16:1x（dsh-outbox 通知定向反击修：双重白名单防「召回块历史 dlg」误命中致 UI 被切走）

### Fixed
- **受击修（小龙「下午几次打开 workbuddy 都停在前天会话界面」实证）**：首版 lastDelegationTarget 无来源过滤，把记忆召回注入块（`source.kind=leafbrain-semantic`，【LeafBrain 语义层只读参考】/【记忆层召回】）里**顺带提及的历史委托号** `dlg_0fc632d7…`（12-14 旧契约，workbuddy.conversation_id=cf9a7d5e 旧会话）误当「本会话承接委托」→ 14:04:58 / 14:09:42 会话 0be9a066 的 outbox 通知走 `deeplink workbuddy://chat/cf9a7d5e`（emitted:true, waitError=deeplink_switch_timeout, cardsTried:0）把 WorkBuddy UI 切到前天会话（小龙下午数次打开都是该界面）。根因＝识别模式太宽（任何 dlg_ 字样都算）。修＝**双重白名单**：①来源过滤 `_isRecallInjection`（排除 source.form=recall / kind 含 leafbrain-semantic|leafmem|recall / 文本含【LeafBrain 语义层只读参考】【记忆层召回】【小虾此刻状态】）②形态过滤 `_extractDelegationDlg`（只认 `--delegation <dlg>` / `--contract <dlg>` / 「委托编号：<dlg>」真实命令形态，纯文本提及不算）。
### Verified
- 真实会话事件正反例：反例 0be9a066（召回误命中）→ lastDelegationTarget=null PASS；正例 9ecac8e6（真实任务 `--send --delegation dlg_9c7e…`）→ {dlg, cid:73890b8a} PASS；形态单测 2/2；`node --check` SYNTAX_OK；硬链 inode 65740185 一致。
- DSH 已重启（16:16:04，pid 16989，带 --debug-port=9233 --inspect-port=9231）加载新插件；三端口归属 9229 空（WB 未激活）/9231 by USR1 后 16989/9233 16989。

## [Unreleased] - 2026-12-18（dsh-outbox 通知定向修复：委托会话优先，指标过期不再投错会话）

### Fixed
- **通知投错会话根治（`src/dsh-outbox/index.mjs`，小龙 12:2x 纠正「应该要投递回原发任务的会话呀」）**：原 `apply()` 的通知恒走 `wb_wake --send --active-main`（读 `~/.workbuddy/memory/active-main-session.json` 指针）——指针停留在 12-16 19:55 的旧主脑会话 `f6d44149`，12-18 12:14 DSH 检查点会话 `9ecac8e6` 完成后自动通知按旧指针投到 `f6d44149`（notify.log 实证 `targetId=f6d44149`），本会话（发起方 `73890b8a`，契约 `dlg_9c7e214415c5c181b185b863` 的 `workbuddy.conversation_id` 正确指向它）未收到。
  修法＝新增 `lastDelegationTarget(session)`：从会话事件最后一条 `user/message` / `agent/inbox/spliced` 中提取 `dlg_<24hex>`（任务书/调度提醒必带 `--delegation <id>`），读 `~/.dsh/delegations/contracts/<dlg>.json` 的 `workbuddy.conversation_id` 作 `--target`；**优先级＝`config.wbTarget` 显式配置 ＞ 委托契约目标 ＞ `--active-main` 回落**（非委托会话如 R1 巡检哨仍走指针，零影响）。`notify.log` 增 `route`（`delegation`/`active-main`/`config.wbTarget`）与 `delegation` 字段可审计。
  同时纠偏：`active-main-session.json` 指针已改指向当前主脑会话 `73890b8a`（`supersedes=f6d44149`，备份 backups/02mem/active-main-session.json.bak-20261218-1227）——即使回落分支也投到正确会话。
### Verified
- `node --check src/dsh-outbox/index.mjs` SYNTAX_OK；硬链 inode 65740185 一致（`~/.dsh/profiles/desktop/node_modules/@local/dsh-outbox/index.mjs` 同一 inode，DSH 重启/重载后加载即生效）。
- 待运行态复核：12:29/12:32 DSH 检查点回投后 `notify.log` 新行 `route=delegation`＋`targetId=73890b8a`（若检查点用 `--delegation` 显式回投成功则首投即达；插件通知为同目标双保险）。
## [Unreleased] - 2026-12-17（Phase 13 存量代码简洁改造：净 −2,666 行，行为保持）

### Changed
- **存量简洁（净 −2,666 行，measured：+21/−2,687，17 文件）**：
  ① 删 `src/bin/session-import.ts`（415 行，宿主收敛后遗留孤儿：`AGENTS` 表三宿主均无 `importBin`、无 `package.json#bin` 入口，全仓无引用）；
  ② `src/purpose/engine.js` 2,302→100 行：只保留被 `src/core/purpose-manager.ts` 真实调用的 `analyzePersona`/`textSimilarity`（正向可达性实证：106 顶层声明仅 8 个可达），其余排程/素材/目标/提示词/回执解析未达函数删除（职责已在 purpose-manager 以工作域语义重写）；`engine.d.ts` 同步收窄到实际导出面；purpose-manager 8 个未用 import 清理；
  ③ 13 文件未用 import/参数（tsc TS6133/6192/6196 25→0）＋`agents/manager.ts` 本地死函数 `writeTextIfChanged` ＋`bin/leafmem-mcp.ts` 已停用的 adapter 构造与注释接线（`LEAFMEM_WORKBUDDY_HOME` 解析面保留）＋`core/memory.ts` no-op sort 化简。
### Verified
- `npm run check`/`npm run build`（清 dist 重建）/`npm test`（tsx 511＋r1-dedup 14＋b258 22＋b264 24＝571）全绿；golden（`package.json#exports` 22 子路径导出名集合＋engine 行为样本）改前/改后逐字一致＋负例注入变红；`bash ops/publish-audit.sh` 全过；`node dist/bin/leafmem-agent.js --help`/`leafmem-mcp.js --help` exit 0；`tsc --noUnusedLocals --noUnusedParameters` 25→0。
- 裁决保留不删：`src/bin/dev-server.ts`（手跑开发脚本）、`src/event/index.ts`（ops 经 dist 导入）、console 资产、`dsh-soul`/`dsh-outbox`（DSH 插件）、`benchmarks/lib`、全部 `package.json#exports` 公开面。

## [Unreleased] - 2026-12-14（launcher 双树解析：WorkBuddy 5.13.1 受管 node 迁 platforms 新布局）

### Fixed
- 🔴 **leafmem-node-launcher.sh 只解析旧树＝定时炸弹**（独立评审致命2）：WorkBuddy 5.13.1 把受管 node 迁到 `binaries/node/platforms/darwin-arm64/versions/`，旧树 `binaries/node/versions/` 不再被宿主维护、下次清理即复发 exit 78。launcher 解析序升级为 platforms/current → platforms glob(sort -V) → 旧树/current → 旧树 glob → `~/bin/node-stable` 兜底，全失败才 exit 78。
### Verified
- bash -n 通过；launchctl 重载后进程 exe 实证走 platforms 新树 node；:3377/console 200；负例注入（双树 current 均写坏）兜底选版 exit 0 v22.23.4，注入后恢复。plist 模板无需改（首元素本就指 launcher，修 launcher 即全覆盖）。

## [Unreleased] - 2026-12-14（控制台统计硬上限截断根治）

### Fixed
- 🔴 **控制台「记忆总数/浏览记录数」静默截断**（小龙截图抓：库 10981 条但仪表盘钉死 10000、浏览钉死 5000，数日不动）：
  ① `/v1/stats` 原 `limit:10_000` 后以 `memories.length` 当总数 → 去上限全量聚合（与 `/v1/governance` 同口径）；
  ② `/v1/scopes` 原 `listAllMemories(10_000)` → `listAllMemories(0)`（0=不限），`listAllMemories` 默认改 0；
  ③ `/v1/memories/export` 原默认 1000＋`Math.min(limit,5000)` → 缺省全量、显式 limit 仍 cap 5000；
  ④ console 浏览缓存/导出按钮去 `limit=5000` 硬编码，抽屉回退改单条 `GET /v1/memories/{id}`（原全量扫描既慢又截断致旧记录「未找到」）。
- **同族残留一并根治**（独立评审📦-1/🟡-2）：`purpose-manager.ts` 11 处＋`routes-purpose.ts` 幂等读回 1 处 `limit:5000` 去除（状态枚举/回执幂等语义须全量；跌出窗口的 goal/thought/persona 会静默丢失）。
- **评审🟡-1 修**：`countItems` SQL 比较改 `LOWER()` 与 core `scopeKey` toLowerCase 同口径（混大小写 scope 行原 list 命中而 count 漏计）；补混大小写 parity 负例。
### Added
- **截断可观测性**（内阁 H1＋知乎直答同点）：`LeafMem.count()`/`SqliteMemoryStore.countItems()`（SQL COUNT 不加载正文，scopes 语义与 list 同源）＋`platform.countMemories()`；export 响应新增 `totalCount`/`truncated`；前端导出截断时 toast 如实提示条数与真值。
### Verified
- 修前负例基线 3 红 1 护栏绿（seed 10001 越 stats/scopes 旧 cap、5001 越 export 旧 cap）；purpose 越窗用例与混大小写 parity 均双向实证（临时恢复旧代码红→修复态绿）；修后 console 24/24、全量 **497/497**；build＋launchctl 重启；生产 `/v1/stats`/`/v1/scopes`/`export` 均=10981=DB=FTS；export 显式 cap `truncated=true totalCount=10981`；ego-browser UI 真验：仪表盘 10981、浏览 10981 条 440 页、末页可见 177 天前最旧记录；实测 stats 0.17s/scopes 0.11s/export 0.19s(23.6MB)/前端全量 333ms 堆 37MB。
- 独立评审两轮（cap-reviewer A 级／cap-reviewer-2 B+ 级，均 0 fatal）：🟡-1 大小写、🟡-2/📦-1 purpose 残留已修；🟡-3 线性增长归 B252 触发式；🟡-4 list+count 非原子低频可接受（如实声明）。
- 评审＝独立子agent P2＋内阁组B P2.5＋直答 P2.6（tmp/console-stats-cap-20261214/）；演进项（>5万条 SQL 下推/流式导出）登记 BACKLOG B252 触发式。备份 `backups/05cli/leafmem-console-cap-20261214/`。

## [Unreleased] - 2026-12-07（B104 惦记闸假阳性修复）

### Fixed
- 🔴 **B104 `thoughtIntegrityCheck` 误杀合法处置问句**：`truncated-head-particle` 正则把「把/被」列为不能起句的助词，
  导致「把现有门禁断言逐条映射成…？」这类合法处置祈使问句被判碎片 422 拒收（12-07 主动学习惦记实证）。
  修法：从黑名单移除「把/被」（二者可合法起处置句），交回后段「完整子句」判据兜底；纯结构助词/连词（的/和/了/着…）仍拦。
  验收：单文件 26/26、全量 **468/468**（新增 2 正例「把/被」起句）；build＋launchctl 重启；
  **真实 API 用原被拒句复验入库**（t-g-1b7t531，非绕过改写）。备份 `backups/leafmem/purpose-manager.ts.20261207.bak`。

## [Unreleased] - 2026-12-06（注入面一期/二期＋动机 audit 优先＋素材三源结算：B125–B130）

### Added
- **B125 画像按节注入**：`formatProfileForInjection`（cap 3800；优先级 §3铁律＞§1身份＞§4约定＞§2偏好＞§5环境；§3 硬保留＋2×cap 绝对硬顶；剥维护纪律噪声；§6 不注入；整节收放禁句中截断；全文指针宿主中立双名）——替换 1500 头部 slice（08-09 上线即带病，§3/§4 铁律 119 天不可达）。
- **B127-W2 画像写入治理**：mergeProfile 返回结构化 warnings（section_oversize/profile_oversize/section6_stale，§6 行首日期作用域）。
- **B127-W3 全链总预算**：runtime `maxTotalChars=12000`；硬保留仅 profile 块；层丢弃 navigation→statusPage→task→retrieval→palace→linked→event；**丢 palace/retrieval ⇒ hits 同步清空**（B115 同源不变量扩展到预算场景）。
- **B127-W4 §3 到达率**：独立 `profile_injection_log.jsonl`（B121 分母不混）＋observation 到达率指标（生产 scope 过滤＋count≥10 守卫）；NODE_ENV=test 隔离测试副作用。
- **B128 内容级审计**：observation 源→装配复算，§3/§1 不可达＝ALERT（存在性巡检掩盖内容残缺的根治）。
- **B129 audit 第七维**：WORK_NEEDS 扩 audit（drives 基线 0.35 最高）；selectGoal audit 来源 ×1.5＞learning ×1.35（向内怀疑优先，小龙战略裁定）；formGoals audit 亲和地板 0.6；observation findings 落盘；context 双 scope 去重；console/dsh-soul 七维同步。
- **B130 audit 素材三源＋结算闭环**：obs 稳定症状键/注入遥测 24h/复盘同族队列（子配额 2/1/1）；断供连续 2 轮→done 缓冲＋素材复现→**reopen**（新 outcome，终态复活防回归永久静音）；`rankGoals` 评分序响应（回退取次优）；`--audit-probe` 阳性探针（observation subprocess，断链＝ALERT）。

### Fixed
- **B126 惊奇守卫**（leafbrain 侧配套）：空/未命中终态不注惊奇；_ledger_surprises 真消费 kws；DSH 插件 const→let 根修（B121 索引卡兜底自 12-05 从未生效）。
- save_state 合并读丢 auditMissCount（跨轮缓冲计数须显式保留）。

### Verified
- 468/468 测试；V4 结算 e2e（缓冲/对偶/reopen）真实 HTTP；goal_key.py Python 镜像 parity 9/9；生产度量零污染。
- 设计＝outputs/项目/leafmem-productization/design/（B129/B130）＋leafbrain-productization/design/（B125-B127）；git 5f31390→73a7304。

## [Unreleased] - 2026-12-04（事件层：缝合分片经历＋annotate 实体层，B117）

### Fixed
- 🔴 **撤销「日志类关系价值低」的错误设计**：experience 占全库 65.8%（6,137/9,329），是「回忆我经历过的事」的主力数据，却被整类排除在关系抽取外。实测同一条记忆用知识型枚举抽 0 边、换事件型枚举立刻出边 ⇒ 根因是**关系类型不匹配**（拿 Graphiti EntityEdge 的 schema 干 EpisodicEdge 的活），不是数据没价值。42 来源调研证实：没有任何主流系统排除经历，HippoRAG 2 消融显示去掉原始段落节点 Recall@5 87.1→81.0。

### Added
- **事件层**（`src/event/`）：锚解析＋SqliteEventStore＋按调用访问器；schema memory_events / memory_event_fragments / event_relations 全 FK。
- **归一化铁律**：先剥 `·n/m`、`·续n` 分片后缀再取 key——不剥损失 40% 缝合率（445 簇/1,349 条 → 719 簇/2,278 条）。
- **召回事件卡** `layers.event`：摘要＋兄弟 id 索引，**不塞全文**（最大簇 38 片 47,223 字符 vs 预算 4,000，评审 P0-3）；`action=event` 取全簇（卡里承诺的入口真实存在）。
- **annotate 实体层**：词表外强形态工作资产保留为 provisional，落 `unverified`＋metadata（不新增 kind，继承既有 TTL/approve/黑名单）；type-family 互斥守卫（person 永不与 tool/asset 合并）。
- **自动化**：04:30 链新增 13k1f 事件回补，13k1e 建链扩展 same_event 链式边，两步移到 13k1c 日志回流之后（原序致缝合延迟一天）。
- 评测工具 `ops/eval-event-layer.mjs`（效果 A/B）。

### Fixed（实施中实测抓出）
- **事件卡预算缺陷**：12 个 UUID 索引 455 字符 > 400 预算 ⇒ 首卡即 break 返回空，与上轮硬截断丢项同族。改为按预算降级数量而非放弃。
- **噪声放大**：无关查询本就召回不相关记忆（B116），事件卡会放大整簇。两轮修闸：①只比标题＋停用 2-gram 过滤（「怎么」在正文误命中）②低分命中须 ≥2 主题词重叠（「推荐一部电影」撞「纪检部推荐小龙」单词）。
- **旧表补 FK**：entity_relations / entity_links 的 memory_id 补外键（966 幽灵边根因，上轮只清数据未补约束）。
- **事件层路径**：须取自真实 SqliteMemoryStore.path，否则只传 store 的调用方会在仓库里另建空库。

### Verified
- **442/442** 测试；4,012 事件／723 多片簇覆盖 2,278 条／最大 38 片／零锚碰撞。
- experience 链接覆盖 **4.8% → 41.1%**（292→2,523）。
- 效果 A/B：事件卡送达 8/8，可达视野 **64 → 193**（全簇），噪声 **0/3**。
- 架构对账 exit 0；链 dry-run 114 步缺脚本 0；技能元数据门禁通过。

## [Unreleased] - 2026-12-04（关系语义层：离线 LLM 批处理＋保持性根治＋送达面）

### Added
- `ops/llm-relation-batch.mjs`：L2 关系语义层离线批处理（复用晶体蒸馏执行器结构）。对 lesson/principle/decision 抽 derives_from/supersedes/caused_by/prerequisite_of/references；断点按 memory_id＋content_hash、run.lock 禁并发、dry-run 独立 progress、gap 随跑随落、写入增量守卫（过闸≠新增＝假 ok，exit 2）。
- `entity_relations` 增 `evidence` / `content_hash` / `origin` 三列（幂等 ALTER 迁移）：边可原文溯源、可判失效、可按通道清理。
- 关系枚举收敛为 `src/entity/types.ts` 单一常量组（SEMANTIC / BOOST / WEAK / BATCH_RELATIONS ＋ BANNED_ENDPOINT_KINDS），原散落 4 处副本是本轮 boost 与 expand 不一致的根因。
- `clearRelationsByOrigin` / `removeRelation` store 接口；`pruneStaleSemanticEdges` 保边剪枝。

### Fixed
- 🔴 **update/remember 去重合流抹语义边**：原 `clearRelationsForMemory` 无条件全删该记忆派生边 ⇒ 离线批产物一 update 即消失。改为只重建 co_occurs，语义边按「两端点仍在重抽后 links 集内 **且** evidence 仍是新正文子串」保留，否则剪枝。
- 🔴 **生产注入层硬截断丢图扩展**：`formatRetrievalContext` 原对整段字符串 slice，图扩展项排在主命中之后被切掉＝「召回了但没送达」（core 侧上轮已修，retrieval 侧仍旧逻辑）。改为图项摘要块（220 字）＋来源标注＋预算不足跳过而非 break；主命中 summary 亦设上限。实测送达 1/4 → **4/4**。
- 🔴 **图展示层三缺陷**：limit 4 被 co_occurs 挤出语义边窗口／co_occurs 占展示位（共现≠关系）／去重键含 memoryId 致同关系重复打印。
- `supersedes` 移出 boost（与 E1/E3 取代降权语义冲突，会把已降权旧版抬回主排序），仍走 expand 受限通道。

### Verified
- tsc 0 err；**408/408** 测试（新增 keepSemantic 三态、update 保边/剪枝正负例、送达面紧预算负例；原「co_occurs 须展示」用例编码的是缺陷本身，已改为语义边正例＋共现负例）。
- 真实服务 inspect-recall：图扩展 4/4 进入 palace 注入层，graph 块零 co_occurs 零重复；3 条无关查询 top5 无异常。
- 治理侧回归 11/11（leafbrain `test_leafmem_relation_integrity.py`，含 R5 负向对照与 R6 反合并回搬）。
- 存量清理：悬空边 1,798→0、幽灵记忆边 966→0（备份 `backups/02mem/`，存活边数不变＝无误删）。

## [Unreleased] - 2026-12-03（动机层 CLI 与生产行为复核）

- `leafmem-cli.sh` 新增 `thought` / `thoughts`：统一封装 purpose API，显式 agent:workbuddy scope，need 白名单、nextOpening/TTL 与 HTTP 错误透出；语义重复保持既有 hits 幂等语义。主动学习编排改调统一 CLI，不再复制鉴权直连。
- DSH 生产 07:52 净环境重载；真实会话相关正例注入人格判断，普通任务与明确否定负例不带判断段；长期净增益仍归 B100 观察。
- 凌晨哨兵已推送并修 CI 依赖与 persona 版本链隔离；远端 `8a637c2` 两 CI success。

## [Unreleased] - 2026-12-02（人格相关召回＋三区/发布边界）

- 人格判断选择不再取最新两条：按当前消息与判断对象/处境/证据做稳定相关召回，无匹配不注入、撤回与旧版本排除；DSH pre-step 输出非敏感选择 trace，观察 tick 强制 dry-run。
- 三区隔离：私有设计迁项目档案；公开源码/运行数据/项目叙事分离；`publish-audit` 阻断 design/、私有路径、运行数据与包内私有目录。
- CLI 分发：`ops/leafmem-cli.sh` 唯一源；安装复制→SHA-256→chmod，失败抛错；安装管理器复核部署内容；发布包强制校验 CLI 与隔离安装。
- **独立 Qwen4-Max 审查（DSH session ebda9d51）抓出并整改**：发布审计审 git 索引却漏工作树 runs／路径管道 SIGPIPE 假绿；人格泛词误召回、否定仍注入、最新撤回回退旧版。改为实际包内容审计＋zip 后拒绝 runs/node_modules/pyc/私有工作文本；判断需对象＋处境交集且否定/最新撤回排除；hook/DSH CLI 同源校验，DSH 安装引导入包，CORS/跨源 purpose 硬拒绝。
- 冻结验收以当前提交为准：402/402 测试；真实人格相关/无关/注入文本选择通过；真实 UI 文字重叠 24 行 0。DSH 生产未重载，长期人格效果不宣称已验证。

## [Unreleased] - 2026-12-02（动机层消费侧接通＋行为解释＋两处文字重叠修复）

- 🔴 DSH `dsh-soul` 原只注入人格核心/倾向/惦记，**判断链只在 console 展示而未进入行为**。现 pre-step 携带最多两条有效判断及其适用处境/反例，撤回不注入；新增真实 wiring 回归测试。
- README 1.8 重写「经历→判断→行为→反馈」因果链，区分状态实际消费与仅观察项；console 新增实例说明卡。ARCHITECTURE 补 Purpose→Behavior Wiring 与 B站/插件实证参考。
- 修复动机层惦记表长 UUID 换行压正文（ID/时间列 nowrap、内容列断行）；修复帮助文档右上角语言角标压代码首行（pre 顶部 28px）。
- 修复 console 判断状态误用不存在的 verified（后端为 consolidated）；展示/说明卡均排除撤回判断。
- 验收：391/391 测试；ego-browser 真机 23 条惦记逐行矩形无重叠、文档代码角标无压字；截图 `mission/tmp/purpose-20261202.png`、`docs-20261202.png`；tail_check PASS。

## [Unreleased] - 2026-12-02（帮助文档信息架构：动机层归编 1.8＋附录 A-D＋论证叙事迁出）

- README 重排（Diátaxis 读者旅程，与 leafbrain MANUAL 12-02 同构）：动机层从无编号追加章→**1.8（系统介绍子节）**；基准测试归编四；文档索引/包入口/能力边界/许可→**附录 A-D**；📖目录补全 8 条。
- 🔴 解释性/论证性叙事迁出 README（用户手册只留用户面事实）：CLI-first 宿主缺陷取证、Hook 双保险论证、打分调优实测、状态页 41 题评测、日志回流分块论证、建链成本调研、LME 重测口径——原文落 `docs/ARCHITECTURE.md` §Design Decisions（随 release 分发，指针不悬空）＋项目 references 全量归档；ARCHITECTURE 补 Purpose Layer（Layers 表原缺动机层）。
- console TOC 收 h3（原 level<=2 致 22 个子节目录不可见）＋章节级 l2 加粗；test/console.test.ts 挂回归断言（TOC 判据＋README 章节骨架＋人群守卫≥25，负例注入实证变红）。
- docs/DEVELOPMENT.md 立「帮助文档内容边界」硬约定（论证叙事禁入 README；章节编号＋目录可见；版本注记可留、决策日期戳迁出）。
- 验收：388 单测全过／audit PASS／ego 真机目录 32 条含 1.8 与四附录、点击滚动到位、日期戳与论证叙事正文零残留。

## [Unreleased] - 2026-12-01（dsh-leafmem 写入能力：remember/update 工具＋lossless 修复）

- dsh-leafmem 新增 `leafmem_memory_remember`/`leafmem_memory_update` 工具（小龙授权「给 DSH 写入能力」）。机械守卫在插件层：scope 硬绑定拓扑字符串 agent:<scopeId>（禁模型传 scope 防错池）；kind 白名单六类；content 100–6000 字符；写后 GET 核 createdAt/mergedOver 分辨 created/merged（B89 纪律）；source=manual＋metadata.writer=dsh 溯源；不开 delete 面。
- 🔴 P0 修复（DSH 验收抓出）：成功路径 `warning: undefined` 致返回值非 lossless JSON，DSH 工具层拒收——所有未合并写入（绝大多数）调用方收到 ToolCallError 而服务端已写成功。改按需挂字段；index.mjs/index.ts 同步。
- 真实验收四件套：官方 Node 导入＋三负例（kind/短/长）；DSH 真实会话 remember→recall 命中 score 0.99＋recallCount 反向印证；修复后复验 remember/update/DELETE 三步全过（204→404）；测试记录双条已清。
- 教训：工具返回值禁含 undefined 键（lossless JSON 是 DSH 工具层硬约束）；「未测分支静默」再现——合并路径正常、未合并路径全错。

## [Unreleased] - 2026-11-30（人格判断链：从动机数值到可修正人格）

- PersonaState 增加 beliefs：对象键、陈述、处境、反例、不确定性、自身反思、证据、验证次数与只追加指纹修订；同一对象只显示最新版本，历史用于验证与回顾。
- 外部材料原句/命令不得直接成为人格；同key过期修订、断链、篡改均失败。API `/persona/belief`＋`/persona/verify`；真实学习判断进入SOUL daily与LeafBrain全景。
- 381/381全量测试；人格测试含材料指令拒绝、过期修订、篡改负例与真实任务验证计数。

# Changelog

## [Unreleased] - 2026-11-30（主动学习消费与证据链）

- selectGoal：真实 learning 证据候选优先于台账复述；证据随 goal 保存/回读，手账锚点可持续到晨间卡片与回执。
- 首条真实学习手账进入晨间 dry-run，最终来源=learning；LeafMem 只存职责/反思/索引，不复制领域全文。
- 全量测试 380/380；新增学习优先与证据持久化正负例。


All notable changes to LeafMem are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [0.5.0] - 2026-11-30（Q3 轮：动机层 UI 配套＋目标池去重/过期机制）

### Fixed
- 🔴 **目标池重复建卡**（小龙截图实证 13 条含 2 组重复）：根因三层——① 域由「词表亲和×drives」决定，双词亲和平局随 drives 翻转（B98 learn+verify、G2 create+fix 同存），而 id 指纹含域；② 晨间素材把 BACKLOG「最近动作」列（日更）拼进文本 → intent 漂移 → id 漂移；③ `saveGoal` 只按含域 id 精确去重。修法：`goalIdentityKey` 稳定身份（台账 B#/G# 锚点；无锚点用清洗文本；thought 流动态主题前缀剥离取核心问句），`saveGoal` 三级去重（goalKey→id→同 owner 内容相似≥0.7）且合并保留既有 id/域/学习态、TTL 刷新；`morning_purpose` 素材改取待办标题列。存量 2 组归并（备份 goals-before-merge-14.json）。
- 🔴 **过期目标永驻池面**：`listGoals` 原只滤 hypothesis 过期，confirmed/active 过期后不隐藏。改全状态过期过滤（done/rejected 留审计）；池面按最近更新排序。
- 🔴 **动机层 UI 不配套**（小龙截图）：侧边栏 🧭 emoji 与四卡头 emoji 换同族线性 SVG（compass/齿轮/柱图/靶心/气泡）；`card plain` 零内边距致标题贴边 → `.p-card` 16px 20px；目标文字去 `**` 噪音、object/intent 前缀相同不重复展示；域/状态改中文标签。

### Added
- 目标池「更新」列＋工具栏刷新按钮＋池机制说明行（来源/去重/7 天 TTL）；`?page=purpose` 深链白名单。

### Verified
380/380 测试（含 Q3 负例：跨域同身份不建卡/文本日更合并/TTL 刷新/过期全状态过滤/主题前缀剥离）；真实素材 `/v1/purpose/select` 端到端池稳定（无新卡无重复）；ego-browser 真实浏览器截图验收（图标配套/留白/无星号/12→14 条无重复/更新列/说明行）。

## [0.5.0] - 2026-11-30（Q 轮跨会话遗漏治理：动机层融入＋素材三闸＋bias 空转）

### Fixed
- 🔴 **bias 地板空转**：`analyzePersona`（移植社交引擎）返社交九维 bias，而 drives 已是工作六维 → `bias[工作六维]` 除 learn/share/create 外恒 undefined，**人格特质对动机几乎无影响**。新增 `biasToWorkNeeds` 语义映射（install→fix/improve、connect→share、care→verify、identity/consume→learn、play→create），复验 fix/improve 由 0 变 0.07。
- 🔴 **purpose 读路由只接 POST**（注释「GET 态（POST 读）」名实不符）→ console/外部按 GET 调必 405，动机层无法展示。读三路由（persona/goals/thoughts）支持 GET（`?scope=`），POST 保留兼容既有 3 消费方。
- 🔴 **惦记素材性质/时效缺口**（B104 只修结构碎片）：元话语（助手回执「已登记 owner=… due=…」）与过期素材（说「改到9:10」而现值 9:50）结构完整仍进池 → 晨间卡片拿回执/过期值当建议。入口 `thoughtIntegrityCheck` 加性质闸；`formGoals` 元话语闸**全来源生效**（原只查 thought，backlog/goals 豁免成后门）；消费侧 `morning_purpose` 同步性质闸＋`_is_stale_thought`（与 automation rrule 现值比对）。存量裁决 thought 2＋goal 1 删除（备份先行）。

### Added
- **console「🧭 动机层」视图**：人格核心／驱动六维数据条＋人格地板／目标池／惦记。purpose 按单 scope 存，UI「全部记忆」时默认主宿主（首版直传 all 致全空假象，已修）。
- README「动机层」节＋USAGE 2c（四类状态/API/消费方/去重隔离纪律）。

### Verified
375/375 测试；GET 三路由真值；console 浏览器验收（人格核心已设置／目标池 13／bias 非零／scope 正确）；素材闸三例判据（元话语拒／过期识别／正常放行）全对。

## [Unreleased]

### Added（SurfCore 吸收 S1-S6，2026-11-29，MIT Mieksido/surfcore 机制借鉴）
- **S1 渐进 decay＋复习回档＋自动重要度**（git d6ddec0）：五档清晰度阶梯（vivid/clear/fuzzy/trace/forgotten，CLARITY_BANDS），一次 decay 只降一档（targetImportance 地板兼容旧契约，R6 demote-not-drop＋pinned 豁免不变）；recall-boost 衰减>7天被召回回升一档（上限 clear，changelog 可审计）；remember 未显式 importance 时按内容信号评分（user-feedback/承诺/纠正/强约束/情绪，太短罚分）。真实库 dryRun：8655 扫描 2926 条渐进而非直落 0.3。
- **S2 动机层 PurposeManager＋/v1/purpose/* API**（git 33eb7b2）：persona-core/drives/growth（identity kind）＋thought（TTL 14天相似去重 hits+1＋nextOpening）＋goal 假设（owner self/owner/automation，六态生命周期，战略对齐加分）；工作域六维 learn/fix/improve/verify/share/create；drives 演化（8h 半衰期＋人格 bias 地板 min(0.3)＋素材推高）；回执学习 adopted→confirmed+0.03/rejected→-0.03。src/purpose/engine.js 纯逻辑移植（2302行零依赖＋LICENSE）。platform.purposeMemory() 访问器复用既有实例（不建第二存储）。状态枚举用 list+kind 过滤（search 语义召回漏低相关记录）。
- **S5 dsh-soul 灵魂插件**（git d4eb2cc，src/dsh-soul/）：DSH 前额叶（人格/动机/目的），三层脑架构 leafmem 海马体/leafbrain 知识皮层/soul 前额叶；agent/pre-step 注入≤200字"此刻倾向"块（source.kind=soul，与 leafmem 记忆块分工不重叠）；soul_state 只读工具；observe 模式 tick（生成建议写日志不投递，carrier 互斥载体）；ctx.effect 包裹 timer（注册可逆）。真实 DSH 会话三块共存验证。
- **S6 注入预算分层守卫**（git dd5dd92）：三块合计≤totalInjectionBudget（默认7200），soul 量已注入 leafmem/leafbrain 块长用剩余预算（120-200 clamp）；renderSoulBlock core 保底先砍 daily 惦记段。

### Verified
- 全量测试 370/370（S1 新增8＋S2 新增7）；真实 HTTP 人格/惦记/评选/回执全通＋负例 400×2；真实 DSH 会话 soul 块注入＋soul_state 真调＋模型答对 drives；S6 预算裁剪单测4/4。
- 配套（leafmem 仓库外）：daily-retrospective 2.19.0 Step5b 人格反哺＋Step6.7 daily 渲染；晨间主动自动化 e740ebbf（工作日08:45飞书建议卡片）；惦记 Stop hook；SOUL 拆层声明。设计权威＝outputs/项目/deepseek-harness-evolution/design/SURFCORE_ABSORPTION_V2.md。

## [0.4.1] - 2026-11-29（DSH 完整测试轮：capture P0 修复＋health 版本漂移＋digest 撞名）

### Fixed
- 🔴 **dsh-leafmem capture 从未触发（P0）**：turnUsers 键 mismatch——set 用 agent.id、get 用 session.id 恒 miss（继承自 workbuddy-shared 同型 bug，昨日「真实召回已证」只证了 recall 未证 capture）。修＝统一键 agent.session.id（SDK runtime-types.d.ts:168）。真实会话铁证：turn/end→capture ok（DIAG 打点实证后移除）。
- **health 版本硬编码 0.1.0**：与 package.json 双写点漂移——改读 package.json 单一权威（PRODUCT_VERSION），复验返回 0.4.x。
- **digest 节标题跨会话撞名**：不同会话问同一问题→同名节→recall/去重/溯源混淆（实证两条「立行立改 turn 1」）。修＝标题带会话短 id（隔离 HOME 验证 29b2ca10 vs 6be233e0 消歧）；存量过时副本归并删旧留新。

### Verified
- 真实 DSH 会话四件套×两插件：leafbrain-semantic/leafmem 注入、tools.leafbrain_knowledge_search/leafmem_memory_recall/cypher 真调（9513 人）、三层时限答案带出处、写 cypher 拒绝（ToolCallError read-only）；双注入负例 semantic-context=0（workbuddy-shared disabled 生效）。
- install dsh CLI 实跑 exit 0（scope 随拓扑 workbuddy）；355/355 测试；console 3 卡 ready；回流链 digest 7 turns→ingest 9 块→recall 命中今日 DSH 工作。
- 测试垃圾清理：紫罗兰口令 fact＋3 测试记忆＋4 md 测试节（备份先行，FTS integrity OK）。



## [0.4.0] - 2026-11-29（DSH 第三宿主完整支持：产品架构视角）

### Added
- **第三宿主 dsh**：AGENT_IDS/AGENTS 注册（label DeepSeek Harness／sessionsRoot ~/.dsh／configPath ~/.dsh/leafmem.json 同构 mcpServers.leafmem.env／instructionsPath AGENTS.md）；topology/inspectMcp/writeJsonMcpConfig 零分支复用；KNOWN_HOST_SCOPES +dsh；CLI install/update dsh。
- **dsh-leafmem 标准插件**（ops/dsh-plugin/）：pre-step recall 注入＋turn/end capture＋memory_recall 工具；scope 随拓扑读 ~/.dsh/leafmem.json（禁硬编码）；官方 ctx.credentials 凭据接缝。
- **DSH 会话→每日日志回流**：ops/dsh-session-digest.py（多帧 zstd 魔数切帧，turn 聚合，幂等 state）→~/.dsh/memory-daily/；哨兵 05:30 加 --source dsh（防 DSH 工作落下）。
- **帮助文档**：README 三宿主 mermaid＋INSTALL-DSH.md＋USAGE 2b 节；console 宿主接入页自动显示 DSH 卡（数据驱动）。

### Changed
- hooks.ts：dsh 无 settings.json hook 机制，installHostHooks(dsh) 返回 inert（插件即 hook 等价物，不写假配置）。
- console scope 快捷正则 +dsh；宿主接入文案三宿主。
- workbuddy-shared 插件退役（disabled）：LeafMem→dsh-leafmem，WeKnora/语义→dsh-leafbrain（职责去重防双注入）。

### Verified
- tsc 0 错；topology 三宿主共用判定；console 浏览器 3 卡 DSH 就绪；真实 DSH 会话 source.kind=leafmem 注入铁证＋模型正确回答；digest 24 turns 幂等 0；哨兵同款三源回流 16 块；recall 命中 DSH 工作。



### Added
- **recall 原生协作取消（2026-11-27，DSH Phase 2 前置）**：`MemorySearchOptions`/`MemoryRecallOptions`/`MemoryTurnInput` 新增可选 `AbortSignal`；贯穿核心召回、runtime、远程嵌入与重排，取消后停止后续阶段。修复 `retrieval.embeddingProvider` 在公开配置中的类型与运行时透传缺口。DSH 隔离插件改用 runtime 聚合召回，20ms 超时实测底层 provider 收到 abort、AgentLoop fail-open 完成且账本最终 committed。`test/cancellation.test.ts` 3/3，全量 355/355；未发版。运行侧：2026-11-28 05:59 哨兵已重建 dist 并重启 `com.leafmem.agent`（PID 19543→19556）加载本改动，重启后 health/recall 冒烟通过。
- **hook 近期语境提取 v2.1——语境质量治理（2026-11-27，E1 复验+聚合器兼容验收驱动）**：A2 双臂复验（同 24 篇/16 探针）实测：桥语境使隐式召回 9/10→10/10（追平 VCP），但**无关语境拖到 6/10**——而真实 transcript 尾读常全是 assistant 过程性碎语（0 条用户话题）＝常态污染。v2.1 三修：①user 实质发言优先且必保（≤3 条话题锚，assistant 仅补位；首版 slice(-4) 会把 user 锚全截掉，已修）②assistant 须 ≥40 字且非过程性叙述开头 ③当前 prompt 防复读+去重。验收：部署版函数隔离执行正例 2/负例 2 全过；生产聚合器端到端四路到齐 2.34s；50.7MB 最大 transcript 1.70s（9s 子预算内）；injection_audit UPS 门禁 PASS；双写一致 e9daf0eef3b4。
- **hook 近期语境提取——上下文引力通道补齐（2026-11-27，VCP 借鉴 E1 实验驱动）**：UserPromptSubmit 的 recall 此前只带当前 prompt，`recentMessages` 依赖宿主注入而 WorkBuddy 不提供该字段——`buildRecallQuery` 的「当前话+近期语境」融合通道静默为空。新增 `extractRecentMessages()`：宿主已提供则优先；否则从 `transcript_path` 尾读最近 ≤4 条 user/assistant 消息（剥离 system-reminder、提取 user_query、各截 300 字），fail-open 退回单 prompt。依据＝VCP RiverMemo vs LeafMem 同款管线同语料对照（24 篇合成日记/16 探针/同 BGE-M3 向量）：隐式召回 10/10 vs 9/10、MRR 0.808 vs 0.725，差异集中在远距离语义探针——语境融合是已验证的低成本增益点。验收：真实 payload 触发注入 5850 字符、提取正例 4 条/负例 fail-open、node --check 过；上游 ops/hooks 与 ~/.leafmem/hooks 双写一致。

### Changed
- **update() metadata 默认合并，杜绝裸写覆盖（2026-11-20，事故驱动·安全语义下沉汇聚点）**：宿主两次 `update --metadata` 整包替换冲掉 `supports`/`eventTime`/`recallCount`（35 条 principle 证据链清零靠备份恢复）。原防线是纪律「先 get 合并再写」——对执行者自觉性的依赖被两次同型事故证伪。修法：`memory.update()` 默认浅合并既有键；键值 `null`＝删除该键；确需整包替换显式传 `metadataMode:"replace"`（该路径行为与改造前逐字一致）。MCP `memory_govern`、HTTP PATCH、platform、CLI（`--metadata-mode`）四通道全部透传；hermes/session-import 等自带 spread 的调用方幂等兼容。回归 `test/metadata-merge.test.ts` 10 例（含 replace 逃生门/null 删键/MCP 端到端），全量 352/352；真实服务三语义 curl 实证。

### Fixed
- **console 知识图谱二轮——筛选态标签全显恢复＋窄视口自适应（2026-11-23，小龙截图驱动）**：一轮修复把类别全显误收紧为 ≤60，推翻 10-21 小龙裁定「筛选即聚焦，该类应全显名字」，致 person/project/org 筛选后只显几个标签而 tool（56≤60）全显＝不一致。修法按视图态分治：类别筛选态该类全显（`graphFilter.kind?1`），默认全图态才走 top-degree 防雾。窄视口（侧栏占位后主区 332px）三处固定像素判据失效：① 工具栏+图例改 `graph-topstack` 正常流叠放（原图例硬编码 top:52px，工具栏换行即叠压），≤900px 隐藏操作提示 chip；② clampLayout/fit/外环 pad 改比例（固定 90/70/55 吃掉 54% 宽度）；③ 标签配额按视口带宽定＋**碰撞剔除**（按度贪心放置，屏幕矩形相交即跳过）——宽视口 45 零重叠、窄 560px 自动降 13 零重叠，resize/relayout 后重建。另 relayout 显式 `alphaTarget(0)` 防 drag end 未触发残留致 sim 永不收敛。验收：ego-browser 四类别全显（131/86/75/56）/默认 40 标签零重叠/窄 560 零重叠/宽窄往返配额自适应/真放大 k=12 全显箭头 9px/工具栏图例零叠压；npm test 352/352；CI run 45136080547 绿。**教训：① 修复判据须按视图态分治（筛选态=用户显式聚焦 vs 默认态=防雾），一刀切阈值会推翻既有用户裁定；② 固定像素判据（pad/配额/top 偏移）在窄视口系统性失效，须比例化或碰撞剔除；③ 测试环境 rAF 节流会制造「sim 不收敛」假象，须手动 tick 对照排除。**
- **console 知识图谱语义缩放补偿不全——箭头 36px/线宽 11.6px/标签全显灰雾（2026-11-23，小龙截图驱动）**：10-21 语义缩放只补偿了标签字号/节点半径/描边，**marker（userSpaceOnUse）、边宽、标签 dy、边端点截断半径漏补偿**，fit k=4 时箭头屏显 36px（比节点大）、高权重边 11.6px；标签判据 `zoomK>1.6 全显` 被 fit 自动顶到 k=4 击穿⇒400 标签全开＝灰雾，`graphFilter.kind 全显` 在 person=132 下同样致雾（60 保底是 169 节点时代口径）。修法：① marker/边宽/描边/标签 dy 全除 k 保屏显恒定（zoom handler 与 applyStates 双处同口径，防 hover/过滤重设冲掉补偿），边端点截断改屏显半径 radius/√k；② 标签渐进档改**相对 fit 基准 baseK**（默认 top45，>1.5×baseK 中档 top135，>2.5×baseK 全显），类别全显收紧 visibleCount≤60；③ scaleExtent 上限 4→12（fit 顶满后仍能真放大）；④ zoom/fit 后调 applyStates 重算标签档。验收：ego-browser 真实浏览器六态取证（默认 45 标签/fit 全 45/person 过滤 6/真放大 k=12 全显/hover 绿边 2.9px 箭头 9px/重新布局+弱边+箭头开关回归），npm test 352/352，publish-audit 过，CI run 45131685774 绿。**教训：语义缩放补偿必须覆盖全部屏幕尺寸相关属性（marker/线宽/dy/截断），漏一项就在高 k 下暴露；渐进显示阈值必须相对 fit 基准，绝对阈值被自动 fit 击穿。**
- **模式三件套真正进入检索与向量缓存（2026-11-19）**：`pattern` / `trigger_context` / `applicability` 并入 `buildSearchText` 与 `buildEmbeddingText`；持久向量缓存与进程内 `searchTextCache` 均增加 `etv2-pattern` 文本版本戳，存量未 update 的记忆也会渐进重算，不再由旧向量/旧派生文本遮蔽。
- **同义不同词召回与发布资源（2026-11-19）**：调研同义词典查询扩展后新增 `src/core/synonyms.json`；构建必须复制并解析校验 `dist/core/synonyms.json`。中断审计复现：手工复制的旧 dist 曾掩盖 build 未携带词典的问题，重新打包会静默失去扩展能力。

### Changed
- `leafmem-maintenance` 增加模式三件套生产、完备率巡检与复用观察；`pattern_compliance.py` 自检 7/7。
- `remember()` 模糊合并吞掉同模板日志节（2026-11-16，数据损坏级）：
  - 现象：`dedupeThreshold`（默认 0.85）以上把新内容合并进既有记录——content 被替换、`createdAt`/`ingested_at` 保留、tags 并集污染，呈现「正文日期 ≠ 溯源日期」。日志「📌 今日一览」「（文件头）」「今日执行摘要」跨日相似度天然 >0.85，调用方漏传 `dedupe:false` 即触发；10-21 批量回填日一次产生 77 条，窗口内累计 82 条。
  - 修复：新增 `looksStructuralChunk()`，带 `chunk`／`schema`／`source_file+section` 溯源的记录**在汇聚点一律跳过模糊合并**，不再依赖调用方自觉传参。
  - 回归：`test/memory.test.ts` 新增 2 例（结构性分块不合并 / 普通记忆仍合并），全量 341/341；负例注入（删去判定）有 1 例变红。

### Changed
- console 记忆工作台设计优化五项（2026-11-15，ui-design+web-graphics 方法论轮）：
  - 仪表盘中行 grid-areas 重构：用户画像卡横排入左两列、最近活动卡纵向跨两行，消除 160px 背景空白带（零内容损失零拉伸）。
  - 知识图谱图例独立成行（带「图例（点击过滤）」标签，absolute+z-index 防 canvas 覆盖）。
  - 图谱边隐藏量实时披露（CHI U2.13.3：过滤/稀疏化必须公开排除量）：顶栏显示「当前显示 X 边，隐藏 Y 弱边」，随弱边开关/选中节点更新；隐藏为 0 时不显示。
  - 召回检查空状态引导卡：用法说明+4 个示例问题（点击即检索）+当前范围记忆规模；修复 `/v1/stats` 裸调用（无 scope 参数）返回 0 的缺陷，改带 scopeQuery。
  - 记忆浏览行内删除按钮 hover 才显（.row-del opacity 0→1，破坏性操作降视觉权重防误触）。
- console 仪表盘 UI 重设计（B 端数据工具化，去 AI 默认审美）：玻璃拟态渐变背景+光斑+半透明卡 → 浅灰底 `#f8fafc`+实白卡+radius 12；侧边栏/KPI 卡去 backdrop-filter。
- 最近活动列表降噪：连续同类事件按「类型+内容指纹（query/kind/recordId）」去重合并为一条带 ×N；绝对时间戳改相对时间（悬停显全量）。
- 用户画像卡：不再渲染原始 Markdown preamble 全文，改为分节 pill+条目数+跳转提示。
- 可访问性修复（design_lint 机械体检驱动）：侧边栏/时间线/空态等 11 处 10–11px 小字提至 12px、浅灰 `#94a3b8` 提至 `#64748b`（对比度 ≥4.5:1）；主按钮底色改深一档 `#4f46e5`（白字对比 4.47→6.3）；按钮字号 13.5→14px。

### Added
- 仪表盘末行新增「最近记忆」主数据表（按更新时间前 8，点击开详情抽屉），补齐工作台三行骨架并填满 1440×900 视口。
- KPI 卡标签前加类型色点（与主数字同色），强化指标主次关联。

### Added

- **core 层 remember() 覆盖可见性（最内层，全通道覆盖）**：`src/core/memory.ts` 的 `remember()`
  四个合并分支（evaluator 的 ignore/update/contradict ＋ legacy threshold-dedupe）在写回前
  统一调用新增的 `markMergedOver()`，给被合并记录打 `metadata.mergedOver`（`at`/`mode`/
  `incomingKind`/`incomingSource`）并向 **stderr** 打 `OVERWRITE WARNING`。
  为什么放最内层：MCP `memory_write`、HTTP `POST /v1/memories`（CLI）、batch、摄入脚本
  **四条写入通道都汇聚到 core remember()**（同 §B2 enrichment 的放置原则）——只在 CLI 壳层
  加判据会漏掉 MCP 等其余三条通道。`metadata.mergedOver` 随响应返回，客户端可机械判定
  「新建 vs 合并」；stdout/退出码不变，best-effort 不抛异常不阻断写入。
  为什么需要：`remember()` 是「写入即可能覆盖」的非幂等操作，服务端对同 kind + 高相似
  content 走合并语义；自动化任务每晚同模板摘要写入会静默顶掉历史条目——实证 raw 入库任务
  连续多晚覆盖 11-06～11-09 条目未被发现。且 mergedOver 判据能捕获「同一天内覆盖今日新建
  条目」这种 createdAt 启发式的盲区。
- **`ops/leafmem-cli.sh` remember 写后覆盖自动警告**：CLI 壳层解析响应，优先读 core 的
  `metadata.mergedOver`（确定性），回退 `createdAt` 早于今日（北京时区，旧版 core 未打标时兜底），
  命中即向 stderr 打 `LEAFMEM_OVERWRITE_WARNING`（stdout JSON 与退出码不变）。
  与 core 层是「客户端就近提示 + 服务端权威打标」的双层防线。
- **测试**：`test/memory.test.ts` 新增专项用例——合并时打 `mergedOver` 且 stderr 告警、
  全新创建两者皆无；既有用例断言同步补 `mergedOver` 字段。`npm test` 339/339 全绿。

### Fixed

- 配套：`ops/skills/leafmem-maintenance` 升 1.8.6（正文 (b) 条一行判据＋指针，
  事故全记录与三层防线落 `references/cli-write-channel.md` §6 ④⑤）。

## [0.3.26] - 2026-10-22

### Added

- **状态页增量演化（`ops/status_page_gen.py`）**：把上一期 active 状态页清单喂给模型，
  并对「`supports` 里没有上期生成之后新记忆」的重写做**机械拦截**（回落沿用、不写库）。
  为什么需要：`--since N` 是滚动窗口，第 2 期窗口必然覆盖第 1 期的全部源记忆 ⇒
  不加基线就会把同一批主题每期重写一遍（旧版全标 superseded、新版内容几乎相同）。
  必须机械判：实测模型会在同一份输出里**同时**给出 `reuse` 和重写（自相矛盾）。
  新增 `--no-incremental` 可关闭。
- **`supersededBy` 反向指针**：旧状态页被取代时写入指向新版 id 的指针（建「旧 id→新 id」精确映射）。
  此前只写 `status` / `supersededAt`，演化链指向不明——库里 3 条 superseded 的指针全为 null，
  却没有任何机制发现。
- **`_resolve_ref` 引用解析**：模型会把 36 位 id 抄成 8 位前缀（实测 `supersedes=ca4aada6`），
  原全等比较判它"编造 id"并丢掉指针 ⇒ 演化静默失效、日志只说"已忽略该指针"不报错。
  现支持全 id 与**唯一前缀**（≥8 位，有歧义则拒），带引号/尖括号噪声先清洗。
- **`--backfill-superseded-by`**：存量自愈，给早期只有 `status/supersededAt` 的旧页补指针
  （按 topic 相等或 section 3-gram ≥0.6 找当前 active 页）。实测回填 2 条，缺指针 2 → 0。
- **`supports` 抄写笔误自动纠正**：模型抄 36 位 uuid 会出错（实测三例：替换 1 位 / 字符位移 /
  前缀错），编辑距离 ≤2 且候选唯一才纠，有歧义或乱码一律不纠。

### Changed

- **状态页目录注入默认关闭**（`STATUS_PAGE_MAX` 默认 0，可用 `LEAFMEM_STATUS_PAGE_MAX=12` 打开）：
  A/B 实测（副本库把 10 条状态页全标 superseded，跑同一套 41 题 golden）——
  core R@1 28/28、R@8 38/38、retrieval R@1 31/31、R@8 39/39、MRR 0.827 vs 0.828，
  **逐项相同**。且 13 条状态页里 `recallCount` 仅 1 条非空（那 1 次是验收测试本身）＝从未被真实使用。
  按「手段可以废弃」，周频生成已从自动化里撤除，目录注入默认关；状态页本体保留（零成本，未删数据）。
  实测注入段从 640 字降到 0（stableContext 416 字）。
- **`supports` 合法 id 集从「窗口内」放宽为「整库」**：状态页要溯源的往往是 7 天窗口外的旧记忆，
  原判据会把这类完全正确的状态页当"编造 id"整条剔除。
- **结论先行判据改为结构性判定**（原为全文包含词表）：词表匹配对中文变体天然不足——
  实测依次漏掉「已解决/已发布/已排程」，最后连「已成功发布」也漏（词表有"已发布"但不含该连续子串）。
  现改为三条任一成立即通过：① 前 24 字以状态前缀起头（已/未/待/无/暂/正/当前…）；
  ② 前 24 字含状态词；③ 前 12 字含状态动词（完成/解决/发布/上线…，覆盖"安装器已完成修复"这类主语开头）。
  流水叙事（"10月21日夜间进行了三批修复…最终无需处理"）不再通过。词表**刻意不收**宽泛动词
  （进行/完成/通过），否则反例立刻蒙混过关（实测）。
- **状态页目录注入上限 8 → 12 条**（`STATUS_PAGE_MAX`）：增量演化后 active 状态页会持续累积
  （实测两轮生成就到 10 条），旧的 8 条上限会让早期主题在目录里不可见——目录是"有这些状态可查"
  的兜底提示，看不到就等于没有。
- **首次生成的下限校验（`MIN_PAGES`）只对首期生效**：增量期每期只更新 1~2 条属正常形态。

### Docs

- **2026-10-22 公开基准重测结果入表**（本批 commit `2baf552`，此前 A6 核对发现缺 CHANGELOG 条目）：
  LongMemEval 500q 内置 **89.0 / 93.4 / 0.825**、默认配置 **96.8 / 98.2 / 0.921**；
  LoCoMo 1986q 内置 **84.2 / 92.0 / 0.734**。
  🔴 **LME 与 2026-08-11 的旧值不可直接比较**（切块后记录粒度变细，方法变了）；
  LoCoMo 方法未变，与旧值 84.1 / 92.0 / 0.733 **逐项持平** —— 这条才是"本日检索打分改动无退化"的证据。

### Fixed

- **基准脚本按 6,000 字上限切块**（`benchmarks/longmemeval/bench.ts`）：`remember` 自 2026-09-11 起有
  单条 6,000 字上限（防超大 blob 让上游整体 400），而 LongMemEval 数据里存在 15,058 字的会话
  ⇒ 基准自那时起**实际已无法运行**（`memory content too long`）。现按产品真实形态切块入库
  （优先换行、其次句号），并在 metadata 标 `part/partOf`。
  🔴 因此 **2026-10-22 起的 LME 数字与 2026-08-11 旧数字不可直接比较**（测试方法变了）。
- README §3.7 修正为「v0.3.24 引入、当前默认关闭」，并写明 A/B 实测结论与重新启用的条件。
- 卫生守卫（`memory_hygiene_check.py`，项目脚本）此前只查 `supersededBy` **悬空**，查不出
  "该有却没有"——库里 superseded 指针全空时它一直报 OK。新增 `superseded_no_ptr` 判据
  （反向实测：副本库构造 1 条缺陷 → exit 1 并精确报出）。
- 模型调用耗时的打印把秒又除了一次 1000（显示 `0.0s`）。

## [0.3.25] - 2026-10-22

### Added
- **`ops/status_page_gen.py` 入库（随仓分发）**：状态页生成器原先放在私有项目目录，
  而 README §3.7 直接引用了那个路径 ⇒ **对分发用户是死引用**。现随仓分发，四个模式：
  `--since N`（dry-run）/ `--apply` / `--evolve-only`（只做同主题清理）/ `--backfill-refs`（补 `source_refs`）。
- **`LEAFMEM_DB` 支持 + `guard_write` 写入门禁**：允许用环境变量指向副本库做**只读**验证；
  一旦发现 DB 非默认库，**拒绝一切写入**并说明原因。
  为什么必须拦：脚本读取用 `LEAFMEM_DB`，写入却走服务端 HTTP API（目标库由服务进程决定），
  两者不一致时就是「算副本、改生产」——实测用副本验证演化时把生产库一条状态页误标 superseded。

### Fixed
- README §3.7 的生成器路径改为 `ops/status_page_gen.py`（原引用私有路径），并补四种用法示例。

## [0.3.24] - 2026-10-22

### Added

#### 记忆分层与生命周期（E1 / E2 / E5）

- **轻双时态元数据字段（零 DDL，全在 `metadata`）**：`status`(active·procedural·superseded·archived) /
  `eventTime` / `eventTimeSrc` / `invalidAt` / `supersededBy` / `supersededAt`（camelCase，与既有 `lastRecalledAt` 一致）。
  默认检索排除 `superseded/archived`，兼容 08-31 起的旧约定（`supersededBy` 单串与非空数组都认）。
- **`search({ asOf })`**：只保留 `eventTime <= asOf` 的记录，**缺 `eventTime` 仍可见**（未知时间不判为未来，
  否则一次 as-of 查询会静默丢掉 12.5% 记忆）。
- **`search({ includeInactive })` / HTTP `/v1/recall` 同名参数**：排查历史、对账、迁移核验时用。
- **`MemoryInput.preserveUpdatedAt`（core→platform→HTTP 全链路）**：元数据维护类写入不刷新 `updatedAt`。
  为什么必须有：`recency` 取 `max(lastRecalledAt, updatedAt)`，回填 4,308 条若把时间戳刷成 now，
  等于宣称"全部刚更新"（1 年前记录 recency 0.2→1.0，权重 0.08 ⇒ +0.064 分），排序被系统性污染。
- **`src/core/enrich.ts` 写入侧补齐**：`extractEventTime`（显式 → 面包屑 → 正文日期 → docDate → 文件名）
  与 `classifyStatus`（有待办词且无结论词才判 procedural），接在 `remember()` 最内层，
  MCP/CLI/HTTP/摄入脚本四条通道自动覆盖。全库实测 eventTime 可抽取 **85.7%**；
  且**与 createdAt 不同月占 46.7%**（与审计 46.9% 互证）⇒ 抽到的是事件时间而非入库时间。

#### 检索打分（E4.1 / E4.2 / E4.3 / E4.4）

- **`tokenOverlapScoreNormalized`（词法长度归一）**：原 `tokenOverlapScore` 的分母只有
  `queryTokens.length`，是「查询覆盖率」而非相似度 ⇒ 候选越长越容易碰巧覆盖全部查询字。
  实测一条 5,100 字的 principle 记录对「语义层日更重建有没有在跑」这种无关查询也拿 `lexical=1.000`。
  归一因子 `sqrt(600/candTokens)`，夹 `[0.5, 1.2]`。
- **`trigrams` / `trigramCoverage` + `sectionBoost`**：section 的 3-gram 命中给 0.2 加成
  （弱于 fts 0.22 / entity 0.18）。体检到的病根是**缺短语级信号**——process 型查询的答案块
  与查询有 5~8 字连续命中（10 题里 8 题），而 top1 只有 2~3 题有。
- **`metadata.aliases` 参与 section 短语匹配**（单串/数组都认）：同一主题可写多个不同「措辞粒度」的问法。
- **状态页目录注入（`runtime.buildStatusPageLayer`）**：把 `kindOfSnapshot=weekly-status` 且 active 的
  记忆标题（最多 8 条）作为一段短目录放进 `stableContext`，60s 缓存。
  解决"别名枚举不到的问法"——侧面是开放集合，靠别名穷举覆盖不完。

#### 性能与基础设施（B0 / B0.5 / B0.6）

- **`searchTextCache`（进程内）**：缓存 `searchText` 派生的 tokens 与 128 维哈希向量，键 `id` + `updatedAt` 指纹。
  实测 5,018 条单次 `search` **610ms → 91ms**（原实现中逐条实时算向量占 531ms，`store.load()` 仅 45ms）。
  安全性依据：`update()` 必改 `updatedAt`；`recordRecallCounts` 直改 metadata 不走 `update`（召回不打掉缓存）；
  `buildSearchText` 不含 metadata。
- **`docVectorCache`（进程内）**：`retrieval.searchBuiltin` 原对 `baseHits`（top-**512**）**每次 recall 全量重算远程 embedding**
  —— 实测带 agent context 的 HTTP recall **9.8s**（core search 只占 94ms）。修复后 **9.8s → 1.6s**，top-8 重合 8/8。
- **`SqliteVectorCache` + `memory_vectors` 表（跨进程持久）**：`(id, model_id, updated_at, dims, vector BLOB)`，
  与记忆同库、**不动 `memory_items`**。检索改三级查找：进程内 Map → SQLite → 远程 embedding。
  重启后同批查询 **5.7s → 2.3s**。`model_id` 记 `provider:model`（如 `openai:BAAI/bge-m3`），
  换模型必须失效，否则混用不同向量空间。

#### 观测与运维

- **`LEAFMEM_TIMING=1` 分阶段耗时打点**：输出 `palaceRecall / retrievalRecall / activeBlocks / taskWindow /
  navigation / statusPages / assemble`。实测稳态 retrievalRecall≈700–1000ms、palaceRecall≈220–280ms、其余≈0。
- **`ops/daily_chunker.py` 结构分块内核**：段落 / 列表 / 表格 / fenced code 为天然边界（表格与代码块原子不切），
  超长块再按中文句末标点细分，目标 900 字 / 下限 350 / 硬上限 5200；纯装饰分隔行（`---`）规范化剔除。
  **不采用 embedding 语义分块**——NAACL 2025《Is Semantic Chunking Worth the Computational Cost?》
  结论是额外算力换不来稳定收益，且实测易过碎（均值 43 tokens 时准确率反而低于递归 512 tokens）。
- **面包屑标题前缀写进正文**（`[日期·节标题·k/n]`，增量续写为 `·续N`）：向量与词法两路都能看到标题词，
  零 LLM 成本；Anthropic contextual retrieval 报告该族做法可降 top-20 失败率 35%~49%。
- **父块锚点**：每条块 metadata 带 `source_file / section / chunk{index,segment_total,seq,chars,span,continued}`，
  hits 后可回读整节或原文区间（small-to-big 的最小实现）。
- **`ops/ingest-daily-logs.py --rebuild-state` / `--selftest`**：从库内 `chunk.span` 反推偏移重建 state
  （杜绝"state 丢了就整批重导"）；`--selftest` 断言「块正文拼接（去空白）== 原文（去空白）」+ span 不重叠不越界。
- **`MemoryInput.dedupe?: boolean`（含 HTTP/平台透传）**：`false` 跳过服务端 0.85 语义合并。

### Changed

- 🔴 **默认检索排序会变（升级前请读）**：`LEAFMEM_LEXICAL_LEN_NORM` 默认 `sqrt`、
  `LEAFMEM_PRINCIPLE_BOOST_MODE` 默认 `tiebreak`、`LEAFMEM_SECTION_BOOST` 默认 `0.2`。
  41 题 golden 实测：core R@1 **9→28**、R@8 **25→38**；retrieval R@1 **27→31**、R@8 **36→39**、MRR 0.741→**0.829**。
  需要旧行为可显式设 `LEAFMEM_LEXICAL_LEN_NORM=off`、`LEAFMEM_PRINCIPLE_BOOST_MODE=flat`、`LEAFMEM_SECTION_BOOST=0`。
- **`PRINCIPLE_BOOST` 由"无条件加分"改为"排序期 tie-break"**：原实现只要 `kind=principle` 就白得 0.1，
  与其注释意图（"打平时让 curated 指南上位"）不符，实测导致 process 型查询 10 题里 6 题 top1 是无关原则。
- **rerank 参数由实测定档：`RERANK_TOP_K` 40 → 20、`RERANK_DOC_CHARS` 默认 4000（原先整篇送）**。
  15 条标注题正文覆盖 @1/@3/@8：不启用 rerank 4/5/7、topK40+全文 6/9/10（p50 1597ms）、
  **topK20+全文 6/10/10（p50 906ms）**、topK10 5/9/9。截断长度实测单调（800→4/7/9、4000→6/9/10），
  故 4000 是饱和点而非折中。生产端到端 recall p50 **1561ms → 1023ms（-34%）**。
- **rerank 失败不再静默**：`CrossEncoderReranker` 记录 `lastFailure` 并在降级时输出节流警告（5 分钟一次）。
  此前 429/超时一律 `return null`，表现为"配了 rerank 却不生效"。实测 siliconflow 连续约 11 次调用即 429。
- **`ops/ingest-daily-logs.py` 升 v3**：增量记账由「按行切 +（续N）」改为**字符偏移续写**
  （块尾天然落在结构/句边界）+ 块指纹 `state.seen` 吸收回退重叠；state 版本 3（旧 state 自动重建为空）。
  实测 293 个 daily md / 3600 节 → **4922 块，无损校验失败 0**，p50=645 / max=4828。

### Fixed

- **FTS 未排除已失效记录**：`ftsBoosts` 的 SQL 只 JOIN `memory_items` 判存活，没排除 `superseded`——
  它们既占满 `LIMIT 30` 名额，又通过 idf 影响全库 BM25。迁移 2,411 条后实测 6 条查询 `fts` 分项漂移 0.066~0.538。
  语义上也不成立：已被取代的事实不该影响"当前"答案的排序。
- **单条 `POST /v1/memories` 未透传 `dedupe`**（批量路由早已透传）：导致 `dedupe:false` 在单条路径被静默忽略。
  实际事故：恢复脚本写回一条与既有块同文的记录 → 0.85 去重把它合并进该块并返回**该块的 id** → 按该 id 删除，误删真实块。
- **`DELETE /v1/memories/batch` 的 scope 只认 query**：body 里的 `scope` 被静默忽略 ⇒ 返回 `{"deleted":0}` 且 HTTP 200。
  现在两处都接受，且"有 ids 却一条没删掉、又没给 scope"时回 `warning` 字段，不再假装成功。
- **`ops/ingest-daily-logs.py` 增加 state 缺失 fail-safe**：去重完全依赖 `--state`（`seen` + `lens` 记账），
  state 缺失时整批历史 daily 节会被当作全新导入。实测首跑后 state 未留存，此时重跑将重复入库 **2,698 节**；
  且 LeafMem 同 kind+tags 为 UPDATE 覆盖语义，重复导入会连带改写原条目，属破坏性。
  现行为：state 不存在且未显式传 `--force-fresh` → 打印原因并以 **exit 3** 拒绝执行。
- **`core/memory.ts` 实例化 `RetrievalManager` 时漏传可选能力**：`vectorCache` 未透传且缓存层 fail-open ⇒
  既不报错也不建表，功能"上线了但毫无效果"。新增可选能力后必须验证**产物存在**（表行数/计数器），不能只看类型检查通过。

## [0.3.23] - 2026-10-21

### Added
- **`src/agents/identity-path.ts`**：解析宿主**真实**身份文件路径。WorkBuddy 有 path service 时读到 `~/.workbuddy/user-<uuid>-personal/`（`workspace-state.json` 或身份文件存在即认定为 persona 目录），否则回退 `~/.workbuddy`。此前安装器硬编码 `~/.workbuddy/SOUL.md`，会把注入块写进宿主不读的文件（2026-10-21 实证：一轮 SOUL 优化白做）。
- **`src/agents/marked-block.ts`**：身份文件的标记块安全写入器——块内版本标记（`version=N`）、写前自动备份到 `~/.leafmem/backup/identity/<ts>/`、`写临时文件 + rename` 原子替换、**写后校验「块恰好 1 份 + 块外内容 hash 不变」**；标记不成对（只有 start）时**拒绝写入**而不是追加第二个块；软链路径先 `realpath` 再写（`rename` 会替换软链本身）。
- **`test/instructions.test.ts`**：7 条单测覆盖首次追加/替换保块外/幂等/坏标记拒绝/空文件/路径解析/软链写入。

- **注入块压缩（v3）**：16 条 → 7 组，6,473 → **3,022 字符（-53%）**；压缩中保留全部承重表述（`Lifecycle hooks are the primary path`、`Do this silently`、`defaults writes to agent:<scope>`、四工具名、`agent/sessionId/rollingSummary`、`status:"active"`、`maintenanceRequest`、禁直写 SQLite、`tags` 数组、`importance` 数字、CLI 首通道）。
- **注入块契约测试**（`test/instruction-block.test.ts`）：断言 15 个承重 token + 体积 <3,200 + CLI 是 PRIMARY；删规则会直接 CI 失败。
- **`placement:"top"` 支持**：块已存在时保持原位；首次安装钉在文件顶部（原有内容完整保留在块后）。

### Changed
- `installInstructions`（manager.ts）与 `writeWorkBuddyInstructions`（workbuddy.ts）统一走上述安全写入器；指令块首行新增 `<!-- leafmem-agent-instructions:version=2 -->`。

### Changed（第三批：投影清理与幂等）
- **`writeMarkdownListFile` 加护栏**：该原语会用渲染结果**整文件覆盖**并按 1,375/2,200 字符截断——对 30KB 身份文件＝静默损毁。现在：非空文件禁止被清空、新内容 <50% 时拒绝写入，除非显式 `allowShrink`（4 条单测锁定）。
- **hermes / openclaw 的 `syncProjection` 全部禁用**：与 mcp bin（2026-08-06）、workbuddy 保持一致——身份文件归用户所有，只做单向导入（`importExistingMemory`），不再把 DB 记录投影回写。
- **注入块改为宿主中性**：`update workbuddy` / `update kunlunxiaozhi` 写成 `update <host>`（示例仍给 `update workbuddy`）。此前双宿主共享同一 SOUL 时，每次安装会互相覆盖 → 永不幂等、反复产生备份（实测一次安装 9 份）。现三跑 hash 完全一致。

### Fixed
- 安装器把指令块写到宿主不读取的路径（顶层 `SOUL.md` 而非 scoped persona 目录）。
- 旧写入器无备份、无版本标记、坏标记会追加重复块。

### Added
- **`ops/ingest-daily-logs.py`（daily md → LeafMem 回流工具，产品化）**：把每日工作日志（`YYYY-MM-DD.md`）按 `## ` 节切分后增量写入 LeafMem（kind=experience，tags=[daily-log, 源, 日期]，metadata 带 source_file/section 可溯源）。参数化：`--source tag=path`（可重复）、`--api`、`--state`、`--scope`、`--max-len`、`--dry-run`。
- **A-MEM 式记忆间链接**（NeurIPS 2025 A-Mem 借鉴）：新表 `memory_links`（source/target/relation/confidence，区别于 entity_links 的记忆-实体链接）；召回命中 top5 的链接邻居以「🔗 关联记忆」块附加注入（走 `layers.linked` 跨后端通道，不占 hits 配额）。成本纪律：引擎写入时不调 LLM 建链，建链归宿主（规则版每日/LLM 判断版每周）。
- **召回保温**（Retrieval-Driven Reconsolidation 借鉴）：recency 评分取 `updatedAt` 与 `lastRecalledAt` 较新者——常被召回的记忆保温，不只按写入时间衰减。
- **`memory_govern` 新增 `supersede` 动作**（Zep invalidate-don't-delete 写入侧）：旧记忆被取代时链到新条 + 降权不删除，历史可查；同写 `memory_links(supersede)`。
- **受控词表 mtime 热加载**：`entity-vocab.json` 变化后下一条写入即生效，免重启服务。
- **console 记忆浏览页新增「全部标签」筛选下拉**（tag 频次 top12 + 计数）。
- **console 知识图谱交互重构**：布局归一化（主连通分量包围盒映射视口，力参数只负责相对结构）；deg=1 叶节点锚定邻接点；非主分量落外围环；语义缩放（标签/节点屏显恒定）；fit 双模式（默认主分量充满 /「适应屏幕」全节点）；**密度过滤**（per-node top-5 边 + 边透明度按权重分级 + 标签 top-degree 渐进 + 节点 glow 移除 + 「弱边」开关并声明过滤计数）；**箭头三档透明度**（SVG marker 不继承 stroke-opacity）；**筛选+选中语义**（选择邻域覆盖类别过滤：跨类邻居 context 档显示并带标签，NERVIS 规则）；筛选态标签全显（可见 ≤60 保底）。
- **`ops/ci-watch.sh`**：push 后轮询 GitHub Actions 到 conclusion 的机制化脚本（替代"口头承诺等 CI"）。
- README 新增 3.4（实体抽取判据与受控词表增强通道）、3.5（记忆链接/保温/取代机制）——console 帮助页同步。

### Fixed
- **实体抽取 person 准确率修复（22 个 person 中 18 个噪声）**。根因两处：① `@mention→person` 启发式守卫太弱（只挡版本号/纯数字/7 泛词），字段名（paraId/idref/version）、标签词（mention/skill/image）、时长（120s/2K）、包名命名空间（xdragonjia/clawhub_*/user_*）全被建成 person；② `MENTION_RE` 的 `\w` 不含 CJK，`@韩丽敏` 只能匹配单字——**中文人名永远抽不出来，抽出来的全是英文噪声**。修复：
  - 噪声三重拦截：NOISE_MENTIONS 词表（字段/标签/结构词）+ NOISE_MENTION_RE（时长/编号形态）+ CHINESE_NON_PERSON 领域停用词（@巡察/@整改 等过形态但非人名）。
  - person 似然判据 PERSON_LIKE_RE：中文 2-4 字 / 首大写英文 / 小写单词；驼峰/全大写/下划线/带数字形态一律不建 person。
  - 包名形态 → 新 kind `namespace`（EntityKind 开放枚举）；产品名（ima/larksuite/workbuddy-buddy）→ `tool`。
  - MENTION_RE 扩展 CJK 字符类，中文 @mention 可完整抽取。
  - 受控词表增强通道：语义层权威实体（图谱 ONT_Person 481/ONT_Organization 116，源自文档注册表结构化 owner）经 export_vocab_to_leafmem.py 导出 entity-vocab.json，strict 模式第 0 步优先命中——**无 @ 符号的权威人名也能正确建 person**（本机端到端实测）。
  - 存量矫正：删 14 噪声 person、重分类 4（ima/larksuite/workbuddy-buddy→tool、xdragonjia→namespace，先改 kind 保链接再删）；语义层 bridge_leafmem.py 同步补"LeafMem 已删实体的图内残留清理"（原先只 MERGE 不删）。
  - 测试 18/18（新增噪声拒绝 + strict 真人抽取 + 中文停用词 + 短 CJK 词表子串防护用例）；tsc 0 错。
  - **词表子串误命中防护**：≤2 字 CJK 词表名只在 @mention 形态命中（实测"国王健康椅"误抽 person"王健"）；≥3 字名保留裸文本 includes（权威人名主通道）。

### Fixed（daily 回流管线）
- **append-only 日志的增量去重漏尾部（严重）**：旧实现以「节标题 + 正文前 200 字」做指纹，节尾追加内容不改指纹 → 当天下午/晚上的日志被永久跳过、静默丢失。改为按**已入长度**比对（`state['lens']`），节增长 >40 字即把新增部分以「（续N）」分段入库（≤4800 字/段）；state 只在发送成功后记账，失败自动重试。
- **长节截断后的尾部丢失**：单节超过 5600 字被截断的部分此前永不入库，现由增量机制补齐。
- **源目录硬断言过严**：非关键源缺失会导致整脚本退出（连累全部源），现降级为跳过并告警。

### Changed（维护层与发布卫生）
- **`task_append` status 运行时枚举校验**：非法状态不再静默入库。
- **`commit-summary` 零产出显式失败化（exit 3）**：避免"看起来成功"的空产出。
- **版本化 pre-push `publish-audit` 钩子**：发布审计前移到推送前。
- **leafmem-maintenance 技能 v1.4.1 → v1.8.3**：36 位 UUID 强制（principle metadata.supports）、自动化会话走 MCP stdio 通道、去重/碎片判据量化、复验鉴权口径与收尾留痕、残留任务闭环清扫、governance scope 参数与 profile 节数口径、`archive_dump.py` 定为步骤 3 标准实现、周报输出路径固定、短 id 查询修正 + 渐进披露引用、体积余量专项 + 步骤 5b 判定维度。
- **测试**：export 断言改确定性轮询（修 CI flaky 39557197915——count 依赖库残留状态）。

### Fixed（沿革：2026-09-11 四层写入闸门，随本版发布）
- **四层写入侧闸门：自动化任务书整段入库致全库召回 400 根治（2026-09-11，09-10/09-11 两日连续复发）**。根因链（备份库取证实证）：自动化会话的 `<user_query>` 内文就是系统生成的任务书全文（7951 字符），`sanitizeCapturedText` 的 user_query 提取将其当人类原话放行 → 规则提取器 decision cue「改用」在任务书正文命中（@6020）→ `normalizeMemoryCandidate` 无长度上限 → 整段任务书以 `content==summary`、`kind=decision`、`source=turn_inference` 入库 → recall 批量 embedding 超 bge-m3 单条上限 → **全库** recall 400。四层设防：
  - L1 `sanitize.ts` + hooks 桥客户端副本：自动化任务书拦截——骨架标志（`automation_system_reminder` / `<automations>` / `<user-prompt-submit-hook>`）直接拒；长文（>1500 字符）+ 宿主任务书句式（`You MUST follow these steps` / `Execute the task as specified in the user query`）组合拒。hook 对净化为空的行为为静默跳过（不发请求不报错），自动化会话 Stop 自动捕获（垃圾主要来源）随之停用，合法记忆走 CLI 显式写入不受影响。
  - L2 `runtime.ts` 规则提取器：推断候选（turn_inference）>500 字符丢弃——规则 cue 只该抓一句话声明；`explicit_remember`（用户说"记住：…"）豁免、上限 6000 与核心层一致（避免误杀显式长内容）。
  - L3 `service.ts` captureTurn：自动推断候选（turn_inference/llm_extraction）>2000 字符丢弃；显式 remember 豁免。
  - L4 `core/memory.ts`：`MAX_MEMORY_CONTENT_CHARS = 6000` 全通道硬上限（remember + update 双入口，`update()` 此前可绕过——变更推演发现的 G2 缺口同轮修复），超过即拒绝并提示拆分；6000 位于实测安全区（现有最长合法记录 5318 OK / 事故记录 7951 爆 400）。
  - 验证：真实 HTTP 端到端——任务书 capture 0 入库；2122 字符含 cue 长文 0 入库；显式记住 2292 字符正常入库；合法 3257/5500 字符 lesson 字节级完整；8400 字符 remember 与 7000 字符 update content 均拒绝且报错明确；recall 健康（CLI hits=8 命中旧记忆）。全量测试 286/286。

## [0.3.22] - 2026-09-06

### Added
- **知识图谱 d3-force 全面升级（三轮用户反馈迭代）**：console 知识图谱从手搓 canvas 力导升级为 d3-force 驱动——vendor `d3.min.js` 随包分发 + 懒加载 + 手搓 canvas 兜底降级；滚轮缩放/拖拽/悬停邻接高亮；点击节点**持久选中**（选中节点+关联高亮锁定，点空白取消）+ 右侧滑出式详情面板（点击才弹出，关联实体可点击跳转定位）；方向箭头（灰/高亮双 marker）；工具按钮：适应屏幕/箭头开关/重新布局。
- **图谱页全屏响应式**：图谱区占满除左侧菜单与顶栏外的全部空间，窗口缩放时 ResizeObserver 自动"适应屏幕"（zoom transform 适配，不动节点坐标、无重新洗牌）。

### Fixed
- **箭头"糊成一片"根因链修复（两轮）**：①`markerUnits` 默认 `strokeWidth` 导致箭头尺寸=markerWidth×边宽，hub 粗边箭头放大 4 倍——改 `userSpaceOnUse` 固定尺寸；②再缩小至 9×5.5px 对齐 weknora 小巧感；③边端点按目标节点半径截断让箭头贴边。
- **布局"中间挤"根因修复**：高权重边 strength 封顶 0.85 把 hub 焊死中心（共现多≠拉更紧）——strength 封顶 0.45、link distance 95-155、charge 增加 `distanceMax(430)`（斥力只作用近邻）；中心区节点数 39→27。
- **孤立节点过远致适应屏幕整体缩太小**：孤立环原贴容器边缘排布（fit 缩放 ~0.55）——改固定紧凑半径 360（fit ~0.85）。
- **拖拽松手弹回原位**：drag end 保留 fx/fy（_dragged 标记），节点停留在拖放位置；重进页面或点"重新布局"才整体重排。
- **console 静态资源路径潜在 bug**：相对路径 `console/x.js` 在 `/console/` 尾斜杠入口下错解析为 `/console/console/`（SPA 兜底把 HTML 当 JS 返回）——改根绝对路径，mermaid 加载器同病同修。

## [0.3.21] - 2026-09-04

### Added
- **leafmem-cli 主动加载通道**：新增 `ops/leafmem-cli.sh`（12 子命令：health/recall/inspect-recall/remember/get/list/update/delete/stats/scopes/task-detail/commit-summary），封装 launchd 常驻 agent service 的 HTTP API（127.0.0.1:3377），独立于宿主 MCP 工具注册。安装/升级时自动部署到 `~/.leafmem/leafmem-cli.sh`（hooks.ts 新增 `installLeafmemCli`）。
- **SOUL 模板新增自动化降级链纪律**：`workBuddyInstructionBlock` 增加 "Automation active-loading channel" 条款——自动化会话读写 LeafMem 必须按 ①直连 MCP 工具 → ②leafmem-cli HTTP → ③宿主会话搜索 三级降级；①失败不得默认"环境差异"静默放过，须记录并取证宿主回归。所有用户新安装/`leafmem-agent update` 升级自动获得。

### Fixed
- **自动化会话 leafmem 工具不可用根因修复（宿主回归免疫层）**：WorkBuddy 5.5.1 对自定义 MCP 的 `--mcp-config` 注入即使包含完整配置且 stdio 连接成功（`doConnect OK`），仍无视 `defer_loading:false`、工具强进 deferred 索引后漏收，致自动化会话零 `mcp__leafmem__*` 工具（2026-09-04 日志实证：`Indexing deferred tools for server: leafmem` + 会话工具列表无 leafmem）。5.5.3 已修复字段尊重，但宿主升级可能回归；本版本提供 HTTP 通道作为不受宿主注册影响的保底链路。
- **leafmem-cli 含空格长文本被静默截断（2026-09-06 修复，数据损坏级）**：`ops/leafmem-cli.sh` 中 4 处向 Python 传参写作未加引号的 `${@:-}`（recall 行 67 / remember 行 98 / list 行 122 / update 行 148），shell 词分割会把 `--content "长文本 含空格"` 拆成多个独立参数，Python 侧 `a[i+1]` 只取到第一个词——**所有含空格的长文本字段被静默截断为首 token，无报错、无警告**。实测暴露：`update <id> --content "<699 字符>"` 回读后 content 仅剩 `2026-09-06`（10 字符）。全部改为 `${@+"$@"}`（仅当 `$@` 已设置才展开且保留引号语义，同时兼容 macOS 自带 bash 3.2 在 `set -u` 下的空 `"$@"` 展开）。验证三项：①`health`（空 `$@` 场景）exit=0，`set -u` 兼容性未破坏；②`update --summary "<84 字符含空格>"` 回读长度完整；③被截断的存量记录经 MCP `memory_govern(action=update)` 修复（content 699 字符 / tags 9 项 / kind、importance 完整）。
  - 影响范围：本缺陷自 0.3.21 引入 `leafmem-cli.sh` 起存在于所有 4 个写/查子命令的**可选参数透传路径**（位置参数 `$1`-`$5` 因带引号不受影响，故 recall/remember 的主文本正常、仅 `--tags`/`--metadata` 等尾部可选项及 update/list 全量参数受害）。0.3.21 未发布 npm（registry latest 仍为 0.3.19）也未打 tag，故本修复并入 0.3.21 而非另起 0.3.22。
  - 🔴 **升级用户须注意**：`installLeafmemCli()` 每次安装/升级会无条件 `copyFile` 覆盖 `~/.leafmem/leafmem-cli.sh`，因此只手工修本地副本会在下次 `leafmem-agent update` 时被回滚——修复必须落在仓库 `ops/leafmem-cli.sh`（本次已落）。
  - 泛化纪律：用 CLI 写含空格长文本后必须**回读校验字段长度**，不能只看退出码；CLI 与 MCP 两通道互为备份（本次即由 MCP 修复 CLI 损坏的数据）。

### Changed
- **自动化通道定版 CLI-first**：一次性自动化实测（2026-09-04 晚）证明自动化调度会话中 `mcp__leafmem__*` 工具恒 absent（5.5.1/5.5.3 一致，deferred 索引寻址失效），HTTP CLI 由降级备胎升格为**主通道**。SOUL 模板条款、daily-sentinel / weekly-maintenance 两个产品 SOP、README 1.7、leafmem-maintenance 技能（维护 SOP canary 召回分支）全部改为 CLI-first：自动化首选 leafmem-cli；MCP 工具恰在函数表时可顺带直调，缺席属预期、不判异常、不静默重试。
- **leafmem-cli 字段面补全**：`remember` 新增 `--tags/--confidence/--source/--metadata`（tags 缺失被一次性验证任务实测暴露）；`update` 新增 `--tags/--metadata`；`list` 新增 `--tags/--cursor`；`recall` 新增 `--task-title/--tool-context`。全部字段对齐 HTTP 路由支持面，E2E 验证 tags 写入→读回→list 过滤→更新全链路。规避 macOS 系统 bash 3.2 下 `set -u` 空 `"$@"` 崩溃的兼容问题（当时采用 `${@:-}` 写法；🔴 该写法本身引入词分割缺陷，已于 2026-09-06 改为 `${@+"$@"}`，详见上方 Fixed）。
- `ops/automations/daily-sentinel.md` canary 段同步三级降级链与宿主回归取证命令。

## [0.3.20] - 2026-09-04

### Fixed
- **WorkBuddy/KLXZ ≥5.5.1 defer_loading 回归免疫**：宿主对 mcp.json 中未显式声明 `defer_loading` 的 MCP server 默认注入 `true`（app.asar `buildDesiredConfigs` 源码证实，与官方文档"默认 false"矛盾，属 5.5.1 升级回归），导致 leafmem 4 个工具转 deferred 模式、依赖 ToolSearch 检索激活，长会话/自动化会话中"时有时无"并两次引发"LeafMem 不可用"误判（2026-09-03/04）。安装器 `writeJsonMcpConfig` 现写入 `mcpServers.leafmem` 时固定带 `"defer_loading": false`（显式 boolean 被宿主尊重、工具直连注册），`setMemoryTopology` 同步自愈确保既有条目也被纠正——重装/升级/拓扑切换均不再复发。

### Changed
- `INSTALL-WORKBUDDY.md` / `INSTALL-KUNLUNXIAOZHI.md` 步骤 1 新增 defer_loading 必读说明（背景、安装器自动写入、手工维护须保留该字段、核对方法）。

## [0.3.19] - 2026-09-03

### Added
- **周度观察并入每周深度整理**：原开发期「周度观察+飞书提醒」任务到期下线，其持久机制并入每周维护——`ops/automations/weekly-maintenance.md` 新增 B 段周度观察（采集+周环比五项判断）与周报输出；`leafmem-maintenance` 技能升至 1.3.0 新增步骤 10 周度观察 + 步骤 11 周报口径。
- **observation.py 随包分发**：`ops/observation.py` 加入 npm `files`，其他用户安装后可直接使用周度观察采集脚本。
- **实体词表巡检机制**：`leafmem-maintenance` 技能升至 1.4.0——周度观察判断清单新增 f 项（entity_count 停滞检测：记忆增长但实体连续 2 周零增长 = 词表陈旧信号），新增步骤 11 实体词表巡检。起因：strict 抽取器下实体增长完全依赖词表人工更新，本机实测 leafmem 本身在 145 条记忆中出现却因不在词表而无实体。
- **ops/entity-relink.mjs 随包分发**：词表更新后的存量记忆纯增量补链脚本（幂等三接口只加不删，--dry 精确预估，LEAFMEM_DB 可覆盖库路径）。

### Fixed
- **知识图谱实体关联"大量重复"**：实体详情面板与力导向图按"实体对"聚合（原按记忆逐行显示——数据层零真重复，2707 行关系实为 712 个实体对 × 各自记忆）。面板显示共现次数徽标（×N），图谱边带 weight，边数 2707→703，节点度数与边宽不再灌水。

### Changed
- **observation.py scope 通用化**：原硬编码 `SCOPE="workbuddy"` 改为自动探测主 scope（记录数最多的 agent scope，与主 scope 模型一致），可用环境变量 `LEAFMEM_SCOPE` 覆盖，确保任意宿主用户可正确采集。

## [0.3.18] - 2026-08-13

### Fixed
- **画像卡间距**：dashboard 用户画像卡片加 margin-top 16px，与 grid2 卡片间距一致。
- **详情浮窗半透明**：drawer 背景改 rgba(255,255,255,.92) 实色+毛玻璃模糊，不再透字。
- **任务详情固定文字溢出**：底部说明文字 white-space normal+wrap，不再溢出屏幕。
- **图谱视觉打磨**：节点发光+白描边、边按连接强度变粗、hover 浮窗圆角玻璃底。

## [0.3.17] - 2026-08-13

### Changed
- **console 全面换肤为玻璃拟态（V2-glass，用户选定）**：浅色渐变背景+光斑
  装饰、毛玻璃侧边栏（backdrop-filter）、卡片/KPI 毛玻璃浮层+hover 抬起
  动效。仅视觉层，页面结构/逻辑/条件渲染零改动。
- **侧边栏加三组导航分类**：概览（仪表盘/记忆浏览/任务上下文/召回检查）、
  治理（洞察/知识图谱/事件日志）、系统（宿主接入/帮助文档）。

## [0.3.16] - 2026-08-12

### Fixed
- **翻页闪回顶部**：renderPage 渲染后恢复滚动位置（keepScroll 助手），
  洞察原则/记忆浏览/任务/事件四处翻页均不再跳顶（浏览器实测 scroll 保持）。
- **切页页码残留**：goPage 切走时重置 explorer/tasks/events/principles 四个
  页码（与 recallQuery 同纪律），切回即第一页（实测第3页→切走→返回第1页）。
- **事件时间列**：第一列改完整日期时间（2026-08-12 23:09），翻页可辨日。
- **任务详情时间**：浮窗加「创建 · 更新」完整日期时间行。

## [0.3.15] - 2026-08-12

### Fixed
- **记忆浏览横向溢出**：长不可断字符串（路径/token）撑宽表格超出页面背景。
  table-layout:fixed + overflow-wrap:anywhere，浏览器实测异常页无横向溢出。

### Changed
- **洞察页重设计**：用户画像改整宽卡片、分节按逻辑排序（身份→偏好→习惯→
  约束→环境）双列卡片；蒸馏原则改记忆浏览式交互——分页（8/页）+ 就地展开
  全文（不再闪回顶部、不再只显示标签）。PrincipleView 增加 content 全文。
- **事件日志翻页**：/v1/events 支持 offset+total（recent() 返回
  {events,total}），页面 50/页可翻全量（审计保留 2000 条，页面明示）。

## [0.3.14] - 2026-08-12

### Fixed
- **门禁无 sessionStartAt 时静默失效**（完整验收 v0.3.12 时发现）：countAgentWrites
  旧回退"无数话起点则数任何历史写入"，对长期账户恒>0→门禁永远放行。现回退为
  保守 2h 窗口近似"本会话"。实测三态矩阵正确（BLOCK/问号豁免/近期有写放行）。

### Added
- **console 任务页删除按钮**：详情浮窗「删除该任务上下文」+列表 DELETE
  /v1/tasks?id= 路由（两段 confirm，级联清除 transcript/摘要，不影响记忆记录）。
  浏览器实测全流程通过（按钮→确认文案→列表消失→浮窗关闭→DB 归零）。

## [0.3.13] - 2026-08-12

### Added
- **任务删除通道**：此前任务只能 completed/archived，测试探针等噪音任务
  永久可见（用户截图发现 probe4/probe5）。现：
  - store（Sqlite 级联 FK + InMemory）与 manager 增加 `deleteTask`；
  - MCP `memory_write(action="task_delete", taskId)`；
  - 删除不存在的任务返回 `deleted:false`（干净语义，非报错）。

### Tests
- 删除级联回归（InMemory）+ 真实 MCP stdio 端到端（真库创建→删除→零残留）；
  连带影响扫描（events/capture-state/tmp）全绿。281/281。

## [0.3.12] - 2026-08-12

### Added
- **SessionStart hook（会话预热）**：新会话注入进行中的任务上下文
  （active/paused 任务+rolling_summary），跨会话续接从"用户口述"变"自动恢复"；
  无在途任务静默跳过。`/v1/tasks` 列表路由补 rolling_summary（LEFT JOIN
  state 表）。双宿主注册（install 器 events 数组加 SessionStart）。
- **Stop 门禁问号豁免**：`last_assistant_message` 以 ?/？ 结尾（回合未完结、
  等用户输入）不拉回——借鉴 workbuddy-buddy ends_with_question 信号
  （其 spool 实测 1/6 Stop 为 True）。

### Changed
- **stdin 限读**：hook 输入超 1MB 整包丢弃 fail-open（与 buddy 同纪律，防
  异常 payload 拖垮/撑爆 hook）。

### Docs
- 桌宠研究报告 v1.5：未竟观测三项补全 + buddy 源码再读 + 实施记录。

## [0.3.11] - 2026-08-12

### Fixed
- **事件数据未转义吞掉整块 DOM（含画像卡）**：仪表盘「最近活动」与事件页对
  事件 data 的字符串值未 esc；08-12 01:50 的 recall 事件 query 恰为含
  `<!-- … -->` 标记的自动化 prompt，裸 `<!--` 注入 innerHTML 后把后续全部
  DOM（画像卡）吞进注释节点——卡片不是没渲染，是被 HTML 注释"埋葬"。
  两处 `tl-data` 渲染补 esc。浏览器实测画像卡恢复、comment 节点归零。

## [0.3.10] - 2026-08-12

### Fixed
- **仪表盘画像卡静默消失**：08-10 前 console 的 localStorage 存裸 scope 值
  （`workbuddy` 无 `agent:` 前缀），governance 落到空 project scope 找不到画像，
  卡片三元 else 为空串→整块消失且无提示。现：scope-context 裸值映射
  agent:<值>；console 读取时归一；卡片 else 分支显示占位说明（不再静默消失）。
- **备份链路断链修复**：已部署 launchd plist 仍指向已移除的旧外部路径
  （08-11 23:30 与 08-12 03:15 备份失败）。从仓库模板重新部署
  com.leafmem.sqlite-backup.plist，立即补备，launchd 健康。

## [0.3.9] - 2026-08-12

### Changed
- **时间存储与展示统一**（行业标准：存 UTC、显式时区渲染）：
  - 存储与 API：全部时间戳统一为 ISO 8601 UTC 字符串；task 族表由 epoch-ms
    INTEGER 迁移（`migrateTaskTimestampsToIso`，开库即跑、幂等）；DDL 改 TEXT；
    读取侧 `isoOrEpoch` 防御性归一。
  - console：单一 fmtDate/fmtTime/fmtDateTime 入口，基于
    `Intl.DateTimeFormat(timeZone:'Asia/Shanghai')`——所有页面时间一律北京
    时间，不随浏览器时区、不显示裸 UTC。此前「有的 UTC 有的本地」的混乱消除。
  - ARCHITECTURE.md 新增 Time Convention 章节。

## [0.3.8] - 2026-08-12

### Fixed
- **启发式质量底线**：净化后的 transcript 残余「.」通过 preference 线索被存成
  内容为「.」的记忆（KLXZ 自动化会话事故）。现 `inferMemoryProposals` 过滤无
  实质内容的 proposal（去标点后≥6 字符才算实质）。
- **门禁 block 指令点名未关闭任务**：0.3.6 门禁正确拉回 agent 后，agent 仍可能
  做裸 task_append（无 rollingSummary/status），任务页保持 active 无 summary。
  通用③④依赖 agent 自觉。现 block 时查询本会话有新进度
  （updated_at≥sessionStartAt）且未 completed/archived 的任务，点名加入指令⑤，
  要求逐条闭环。

## [0.3.7] - 2026-08-12

### Fixed
- **单测污染真实审计日志**：`runMemoryMcpStdioServer` 在测试传 in-memory memory
  但未传 storagePath 时，审计事件库回落到真实 `~/.leafmem/memory.sqlite`——
  测试的 mock 写入把幽灵 memory_written 事件写进生产 console 事件页，记录本身
  随进程消亡（事件 61d8652c 即此，用户截图发现）。现 events 可注入，stdio 测试
  注入 InMemoryInspectEventStore；实测跑测试对真库零污染；6 条幽灵事件已清。

## [0.3.6] - 2026-08-11

### Fixed
- **Stop 门禁判据错误（双向）**：原门控以「启发式是否捕获」为 block 条件。
  ①硬写误触发（stored>0）会**致盲门禁**——agent 不被拉回总结，控制台只剩
  硬写垃圾（0.3.5 身份误存事故的连锁效应）；②agent 主动写过而启发式没捕获
  时被**多余 block**。现门禁问正确的问题：「本会话 agent 是否主动写入」
  （UPS 记 sessionStartAt；Stop 查 `GET /v1/memories?scope=agent:<id>`，
  统计 source 非 capture 路径且 createdAt≥会话起点的记录数；零条且实质工作
  才 block 一次；查询不可用 fail-open）。启发式 stored 数降为诊断信息。
  8 门禁测试含事故 fixture。

## [0.3.5] - 2026-08-11

### Fixed
- **启发式 capture 误存用户原话为 identity 记忆**：「我是通过 proxifier 访问
  github 的，…删除三行…@image#1:…」整句被存成身份记忆——裸「我是」线索命中
  了动作描述。identity 分支现排除「我是+方式/动作短语」（我是通过/用/在/正在…
  及英文等价），真实自我介绍仍捕获；`@image#N:…` 附件标记在所有启发式匹配前
  剥离。4 个回归测试（真实原话作 fixture）。

## [0.3.4] - 2026-08-11

### Added
- **任务生命周期关闭路径**：`TaskContextManager.setStatus()` + MCP `memory_write`
  的 `task_append` 接受可选 `status`（active/paused/completed/archived），创建时与
  存量转换均可。此前四态枚举只有类型定义、无任何转换写路径，task_append 建的
  任务永远停在 active（08-11 用户截图发现的机制缺陷）。
- **Stop 驱动指令④ 关闭一致性**：传 `status="completed"` 必须同传闭环版
  `rollingSummary`（清除待办/未完成表述）——completed 徽章配过时待办比没有
  summary 更误导。

### Docs
- ARCHITECTURE.md 新增 Task Lifecycle 节（任务 born active、永不自动关闭、
  显式转换三件套）；API.md 补 setRollingSummary/setStatus 示例；USAGE.md
  task_append 参数补全。

## [0.3.3] - 2026-08-11

### Fixed
- **POST /v1/memories 静默忽略 body 顶层 scope（根因双修）**：①路由层只认 URL
  query 的 scope，body 顶层 `scope` 字段被丢弃；②`resolveContextScopes` 的
  anyScope 分支把 writeScope 硬编码为会话 projectId——显式 `scope=agent:workbuddy`
  的写入实际落进 `proj_local_*`，对 agent scope 召回不可见（08-11 实测 14 条蒸馏
  记录全写错 scope）。现显式 scope 选择同时定向读与写，5 条回归测试锁定。
- **allScopes（全部记忆）召回范围退化为 project scope**：`resolveContextScopes`
  无视 allScopes 标志，console「全部记忆」召回检查只在会话 proj_local_* 里搜，
  永远只命中错 scope 的新记录、旧记忆零命中。现 allScopes 返回空 recallScopes
  （=全库搜索）。
- **task_append 不写 rollingSummary**：纯 task_append 建的任务在 console 任务页
  「有 Transcript、无 Summary」。task_append 现接受可选 rollingSummary 并落
  task_context_state；Stop 驱动指令同步要求同传。

### Added
- **Stop hook 驱动 agent 主动写入**：Stop 的关键词启发式 capture 只认
  记住/偏好/决定/我是四类措辞，复杂工作会话全天零写入。现「实质工作（≥15字）
  且 stored=0」时 Stop hook 返回 `decision:"block"` 拉回 agent，指令其
  memory_write 写经验/决策/教训 + task_append 记进度。三重防循环：
  stop_hook_active 协议标志、capture-state.json 每会话至多一次、已捕获/短会话
  放行。`LEAFMEM_HOOK_STOP_DRIVE=0` 可关。

### Changed
- **六文件初始导入改为 LLM 中介蒸馏**：机械逐行导入曾产出 300+ 碎片（分隔符、
  孤立标题、拆半的列表项）。安装器现只登记 pending 状态，由宿主 LLM 按 INSTALL
  引导步骤 7.5 把每文件蒸馏成 1-4 条段落级记忆。parseMarkdownEntries 保留为
  legacy 安全网（分隔符/孤立标题不独立入库、嵌套子项并入父）。
- **取消导入掩码**：记忆库为单机专用（127.0.0.1 + API Key），用户自记凭证无需
  掩码，掩码反而损坏笔记可用性。

## [0.3.2] - 2026-08-11

### Fixed
- **shared 拓扑下第二宿主导入写错 scope（根因修复）**：install 流程里 MCP 配置走拓扑
  解析（shared → primary scope），但六文件初始导入硬编码宿主自身 scope——shared 的
  昆仑小智安装把 167 条重复导入记录写进 agent:kunlunxiaozhi（内容 100% 已存在于主
  scope 的纯重复死池）。提取共享的 `resolveEffectiveScopeId`，import 与 MCP 同用一
  个解析函数，永不分叉。新增回归测试（shared 第二宿主导入落主 scope、自身 scope 零
  记录）。
- **batch DELETE 对 agent scope 记录静默失效**：`/v1/memories/batch` 用裸 projectId
  上下文，agent scope 记录永远 `deleted: 0`（08-08 修单条 DELETE 时漏了 batch，同根
  因）。现镜像单条语义：显式 `scope=` 才能删 agent scope 记录。回归测试锁定。
  240/240。

## [0.3.1] - 2026-08-11

### Fixed
- **hook 自动 capture 注入垃圾入库（根因修复）**：宿主会话文件把
  `<system-reminder>`/身份文件等系统注入块原样嵌入 transcript，bridge 按原文
  capture 后被规则提取器当"用户偏好"入库（08-11 实测 2 条 turn_inference 垃圾，
  已删）。修复为双层净化：①服务端 `captureTurn` 入口统一
  `sanitizeCapturedText`（提取 `<user_query>` 正文、剥离注入块、纯注入则直接跳过）；
  ②bridge 脚本同逻辑客户端先行净化。新增 2 条回归测试（238/238）。

## [0.3.0] - 2026-08-11

### Added
- **Hook architecture（本版本核心）**：安装器自动把生命周期 hook 注册进宿主
  `settings.json`（UserPromptSubmit → 自动 recall 注入上下文；Stop → 自动
  capture/commit），记忆写入与召回从「模型自觉」升级为「机制保障」。桥脚本
  `ops/hooks/leafmem-hooks.mjs` 零依赖、失败静默、超时可调
  （`LEAFMEM_HOOK_RECALL_TIMEOUT_MS` 等），并写 `~/.leafmem/hooks.log` 心跳
  供自检。宿主不触发 hook 时自动回退 SOUL.md 纪律规则。
- **release 包直装**：`ops/build-release.sh` 产出「解压即用」zip（dist 零运行
  时依赖），GitHub Release 附件分发，绕开国内 npm 慢的问题。
- **初始导入扩展为六文件**：SOUL / USER / MEMORY / IDENTITY / AGENTS /
  SYSTEM.md + `memory/` 原生档案全部导入记忆库（此前只导前三个），
  为安装后生成初版用户画像提供原料。

### Changed
- **纪律块置顶写入 SOUL.md**：安装器把记忆工作流块钉在 SOUL.md 顶部（H1
  标题之后），优先级高于其他行为规则；MEMORY.md 回归纯记忆存储。
- **scope 教义落地到写入路径**：宿主驱动的 capture/commit 写入 scope 解析
  改为 repo > agent > project（此前 agent 上下文会落到 project scope，违反
  「日常只有 agent scope」教义）。
- `leafmem-agent update` 兼容 release 安装：无 git 仓库时跳过代码刷新，
  直接幂等重跑 install。
- 纪律块补全 `commit` 必需参数说明（agent/sessionId/rollingSummary）。

### Fixed
- 安装引导的 `LEAFMEM_EMBEDDINGS_BASE_URL` 多写了 `/v1`（代码会自动拼
  `/v1/embeddings`，旧写法导致 `/v1/v1/embeddings` 404）。
- 重装/升级时 `sharedMemory` 未指定会把已配置的共用 scope 重置为宿主自身
  scope（昆仑小智共用安装会被静默拆成两池）；现在保留已有 LEAFMEM_SCOPE_ID。

## [Unreleased-0.2.x]

### Added
- `ops/publish-audit.sh` — publish hygiene audit (blocks API keys, personal
  data, memory dumps, git symlinks, node_modules, marvmem residue). Wired
  into `prepublishOnly` so every `npm publish` is gated by it.
- `.github/workflows/ci.yml` — CI regression gate: type check + full test
  suite + publish hygiene audit on every push/PR to main.
- `CHANGELOG.md` — this file.
- `package.json` — `repository` / `homepage` / `bugs` metadata.

## [0.2.0] - 2026-08-09

### Changed (breaking)
- **MCP surface restructured from 6 tools to 4 closed-loop tools**:
  `memory_write` (remember/commit/task_append/active_distill),
  `memory_recall` (recall/search/get/list/task_window/active_get),
  `memory_organize` (prepare/apply/reflect/profile/decay/calibrate/rebuild),
  `memory_govern` (update/delete/attribute/pin).
- License reverted to proprietary (`UNLICENSED`); THIRD-PARTY-NOTICES.md removed.

### Added
- Console: help-docs page (zero-dep Markdown renderer + TOC + full-text
  search + mermaid rendering), tasks-context page (pagination + right
  drawer), dashboard click-through with preset filters, entity graph
  polish (pre-simulation, inner/outer rings, adjacency highlight).
- README rewritten: system-intro / install-upgrade / usage chapters with
  mermaid architecture diagram and sub-component table.
- `forget()` now prunes dangling `principle.supports` references (every
  deletion path covered at the core).

### Fixed
- User profile was distilled but never injected into recall (dead link).
- `compactToolResult` strips `record.content` only for the `recall` action;
  `search`/`get`/`list`/`task_window`/`active_get` return full records.
- Console html/js/css served with `Cache-Control: no-store`.

## 0.1.x - 2026-08-08

Initial LeafMem releases (brand replacement from upstream fork, dual-host
installer, API-key guided setup, npm distribution). **All 0.1.x versions
were unpublished from npm on 2026-08-09 and superseded by 0.2.0.**

[Unreleased]: https://github.com/xdragonjia/leafmem/compare/v0.3.25...HEAD
[0.3.25]: https://github.com/xdragonjia/leafmem/releases/tag/v0.3.25
[0.3.24]: https://github.com/xdragonjia/leafmem/releases/tag/v0.3.24
[0.2.0]: https://github.com/xdragonjia/leafmem/releases/tag/v0.2.0

