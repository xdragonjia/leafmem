# 开发与提交须知

本文只写**会在提交/推送时被机械检查**的约定。历史决策叙事见 `ops/skills/*/CHANGELOG.md`，架构说明见 `docs/ARCHITECTURE.md`。

## 一、常用命令

| 命令 | 作用 |
|---|---|
| `npm run check` | 类型检查（`tsc --noEmit`） |
| `npm run build` | 构建到 `dist/`（`dist/` 不入库，干净 clone 需先构建） |
| `npm test` | 单元测试 |
| `npm run audit` | 发布卫生审计（与 CI 第 8 步同一脚本） |
| `npm run hooks:install` | 启用版本化钩子 `.githooks/` |

## 二、pre-push 门禁

仓库采用**版本化钩子目录**（`core.hooksPath=.githooks`），钩子内容随代码一起 review，换机/重装后重新执行一次 `npm run hooks:install` 即可恢复。

行为约定：

- 推送前本地复跑 `ops/publish-audit.sh`，与 CI 同源，判据不漂移；
- **对环境影响 fail-open**：缺 `zsh` / 缺 `npm` / 构建失败时只告警、不阻断推送；
- **对审计结论 fail-closed**：审计返回非零即阻断推送；
- 确需跳过：`git push --no-verify`（CI 仍会拦截，跳过只影响本地反馈速度）。

`dist/` 未入库，钩子在缺失时会先 `npm run build` 以复现 CI 顺序——这也是本地不复现「dist 不存在」误报的原因。

## 三、发布卫生审计检查什么

`ops/publish-audit.sh` 覆盖：明文凭据、个人/工作敏感信息、记忆数据文件、git 索引中的软链、**产品品牌残留**、`dist/` 存在性、npm 打包清单洁净度、**design/ 项目档案与本机绝对路径隔离**。

### 三区边界（2026-12-02 小龙明确）
- 私有设计、决策叙事、项目评审归 `~/WorkBuddy/outputs/项目/leafmem-productization/design/`，不得入本仓或发布包；
- 本仓只放可分发实现、公开文档与测试；真实记忆/会话/运行配置归 `~/.leafmem/`，不得当源码；
- CLI 源为 `ops/leafmem-cli.sh`；`~/.leafmem/leafmem-cli.sh` 是安装后的稳定部署位置。安装须回读字节与权限，失败不可静默留旧版。

其中**品牌残留检查的扫描面**包括 `dist/`、`src/`、`ops/`、`docs/`、`README.md`、`package.json`——注意 `ops/skills/**` 会随 npm 包发布，因此技能文档（含 CHANGELOG）也在检查范围内。

### 帮助文档内容边界（2026-12-02 立，小龙多次强调）

- 🔴 **README（console 帮助文档同源）只写用户面事实**：是什么、怎么装、怎么用、参数默认值、行为约定。**解释性/论证性语言禁入**——「为什么这样设计」「实测发现了什么问题」「某年某月调研点名」类叙事一律落 `docs/ARCHITECTURE.md` §Design Decisions、CHANGELOG 或项目文档（outputs/项目/leafmem-productization/），README 留一句结论＋指针；
- **章节须编号且目录可见**：新能力归编进既有章（如动机层＝1.8），禁无编号追加章挂尾；参考资料归附录（A-D）；console TOC 收 h2/h3（test/console.test.ts 有回归断言）；
- 版本注记（v0.3.24 起）对用户是「何时引入」的有效信息可留；决策日期戳（2026-11-29 起）属项目叙事须迁出。
- 🔴 **功能更新收尾必连带全部用户说明面（2026-12-31 立，B320 次日 README 停前日口径实证；同日晚小龙纠正扩面：插件概述与帮助文档同类）**：改行为/加能力/改时点/改数字口径的提交，收尾自问「README＋插件概述卡片（package.json meta.description 独立写点）＋USAGE＋配置项描述对该功能的描述跟了吗」——功能合入≠完成。过时排查用**时间锚差集法**（README git 锚→之后提交→逐主题对照真值），SOP＝action-playbook `references/doc-freshness.md`；禁逐关键词凭感觉扫。

### 因此，写文档时的硬约定

- 描述历史工具名、历史任务 ID、旧产品版本时，**一律用抽象表述**（如「旧产品名」「任务 ID 前缀沿用历史命名」），**不要写字面量**；
- 需要保留取证事实时，用可核验但中性化的写法（日期 + 行为 + 结论），不复制原始标识符；
- 提交这类文档后，至少等 CI 第 8 步出结论再视为完成。

### 判据冲突时怎么办

审计命中一条**正当文档引用**时，正确做法是**改写文档**，不是给审计加白名单。给品牌门禁开例外，会把真防线变成噪声——历史上这条规则就是从三次真实事故固化来的。

## 四、提交纪律

- 🔴 **改的是「部署副本」还是「源」？改完必须回写源并提交，否则升级即回滚丢失。** 本仓库有多处运行时部署副本，**它们不是权威源**：
  - `~/.leafmem/leafmem-cli.sh` ← 源是 `ops/leafmem-cli.sh`（`src/agents/hooks.ts` 的 `installLeafmemCli()` 每次升级**无条件 `copyFile` 覆盖**本地）；
  - `~/.workbuddy/skills/leafmem-maintenance/` ← 是软链指向 `ops/skills/leafmem-maintenance/`（`readlink` 可验，改软链＝改源，但**仍须提交**）；
  - `dist/**` ← build 产物，`.gitignore` 排除，不入库；源在 `src/**`。
  - **判据（可机械检查）**：收尾 `git status` 前，凡本轮改过上述任一路径，必须确认对应**源文件**已改且已 `git add`；只改了 `~/.leafmem/` 或 `dist/` 而源文件无 diff ＝ 改动会丢，禁止收尾。
- 技能/文档改动**当场提交**，避免"改完不提交、一周后补提交"——首次进入 CI 的内容往往已经定型，问题会延后暴露；
- 🔴 **push 也是当场动作，不等指令**（2026-11-15 补：lesson 616e3457 说"已固化"但本条此前缺失，导致当轮把 push 当"待小龙指令"悬挂）：commit 后**同一轮内** `git push origin main`＋`git ls-remote origin main` 比对 HEAD sha 远端验证一致才算收尾。**发版才是独立动作**（小龙说「发版/releases」才打 tag+GitHub Release，npm 明确说才发）；「提交 GitHub」≠发版，两者禁混同。
- 🔴 **push 网络失败降级**：统一权威在 infra-ops 技能 `references/github-connectivity.md` §3E（退避重试→HTTP/1.1→ls-remote 验 sha；禁悬挂为待办），本文件不复制细则防漂移。
- 涉及 `ops/` 下文档的改动，推送前先跑一次 `npm run audit`；
- 一次提交只做一件事，便于回滚与定位。
