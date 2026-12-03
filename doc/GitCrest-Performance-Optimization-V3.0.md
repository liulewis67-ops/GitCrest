# GitCrest 性能优化方案 V3.0

> 日期：2026-12-02｜版本：v0.1.8｜源码树：`cf7c8db45eab0dc4bd8308c99afd2e864ff0fe4c`｜性质：完整替代 V2.0 的实施提案，未执行性能测试、未修改仓库；用户本地最新勾选改动尚未核验。

## 1. 范围与决策

保留 Electron 45.3.2、React 18、TypeScript、Vite、Tailwind CSS、Monaco、Web Tree-sitter、Rust/Tokio/Axum、SQLite、HTTP/WebSocket、Git CLI/libgit2。保持现有产品、快捷键、输入法、视觉设计、官网在线演示、跨平台发布及安全模型。允许内部重构和兼容性 API 扩展，不改变客户端/Sidecar 进程边界。不要通过删功能、关闭安全机制、隐藏过期数据或修改测量口径获得虚假的性能改善。现有 Git 写入权限、operation revision、恢复日志、文件内容保护、任务取消/关闭语义是硬约束。

方向：以真实用户操作延迟、帧稳定性、资源随负载增长情况为中心，而不是追求极限空闲内存。先实施 P0 Commit 交互与执行链路（专项基线内置），随后 Diff、刷新调度、状态与缓存、History、Core 热点、启动/资源验证；全局测量贯穿各阶段，每个任务独立提交、可回退。以下优先级是静态源码审查提出的待验证假设，非已测瓶颈排序。

## 2. 已有证据和当前状态

历史文档 [electron-performance-optimization-plan.md](https://github.com/liulewis67-ops/GitCrest/blob/cf7c8db45eab0dc4bd8308c99afd2e864ff0fe4c/doc/electron-performance-optimization-plan.md) 记录 2026-10-25 S7.2 stage 552：Windows 11 10.0.26300 x64、Ryzen 7 5800H、16 GiB、NVMe、RTX 3050 Laptop、60Hz、Electron 37、Release core、100k commits / 1000-line fixture，通常每项20次独立打包运行。冷启动 P95 1469ms；History首屏 P95 904ms；实际呈现帧率 P5 59.72fps；空闲/加载私有工作集 P95 100.6/166.9MiB，Working Set 375.9/461.7MiB；安装包88.99MiB；首次索引完整搜索 P95 1.53s。三个 Diff 打开后 Working Set/Private WS P50 721/337MiB（5次，2窗口）。这些是历史值，不能当作当前 Electron 45.3.2 的数据。

已经实现或历史上完成：图谱虚拟化、50条分页及取消、状态路径级缓存、watcher 100ms debounce、关闭仓库时释放缓存、低频对话框 lazy、esbuild minify、Monaco 本地加载、同仓库 Diff 窗口复用、窗口与 Core 并行启动、Sandbox、安装包裁剪。优化前先验证这些机制没有回归。历史上关闭GPU、GPU进程内化、禁用帧率限制等实验并未带来稳定收益，不进入产品。现有 Core cache 上限为8个仓库、全量状态10000文件、路径缓存10000文件/256路径，不应另建无界缓存。

## 3. P0：Commit 交互与执行链路重构（最高优先级，发布阻断）

### 3.1 背景与范围

用户已在本地将勾选与显式 Stage 分离；远端审查快照仍包含旧行为，不假设本地改动已推送。先审查本地工作树，保留用户已完成的修改，不回退、不重复实现。旧快照证据：`CommitPanel.tsx` 的 tracked checkbox 调用 `stageChanges`；`use-app-work.ts` 的 `canCommit` 依赖 `stagedCount > 0`、`stagingBusy`、`hasActiveRepositoryTask`；`use-staging-operations.ts` 等待 Stage API 并添加任务；`staging/handlers.rs` 在入队和执行时分别调用完整 `snapshot()`，并执行前后 index tree 与 Undo patch；任务事件触发 `listTasks`，终态触发 status 与 diff retry，另有1000ms轮询兜底。`use-app-diff.ts` 还按 status key/scope/revision 重读 Diff/完整文档。上述是代码证据，不是用户机器上的耗时实测。现有 `commits/handlers.rs` 的 `selected_commit_patch` 只接受已暂存文件及匹配的 index diff revision；现有 `execute_commit` 与选择性提交基础设施优先复用，不能直接假定它已经支持未暂存文件。

设计决策：Selection is intent; Staging is state; Commit is execution。勾选、取消勾选、组选择、提交信息输入均为本地操作；Stage/Unstage 只有用户显式点击才执行；Commit 以单一 Core 任务完成必要暂存与提交，不调用独立 Stage API。Git 真实状态与用户意图分开显示。不得通过乐观地把文件标为已暂存来伪造状态。点击文件名称主动浏览 Diff 是独立行为，不属于 checkbox 性能门禁。

### PERF-000：专项基线与可观测性

先记录当前本地版本而不是历史 v0.1.8：SHA、未提交改动状态、release 构建、fixture。使用真实打包 Electron 与 release Core；记录 checkbox event → React commit → 下一次实际呈现、canCommit 改变；另记录 Commit API admission → resource lock → preflight → plan → index preparation → hooks/signing/commit → reconciliation → task event → 状态更新。捕获长任务、网络/API/Git/SQLite/IPC 调用计数、React Profiler；关联 request/task ID，各进程单调时钟分别计时，不采集源码、token、消息正文、路径等敏感内容。至少30次交互样本，P50/P95/max；100/1000/10000变更文件，大 Diff 打开与关闭分别测，仓库切换、批量选择、任务运行中测试。埋点和测试先做最小闭环，不等待全项目基准完成。若本地已满足零请求，直接验证并修复剩余渲染热点。

### PERF-001：本地选择模型

在现有 workspace session / commit draft 中增加按 repoId（必要时 worktree identity）隔离的选择域，复用现有 `CommitPanel.tsx`、`use-app-work.ts`、`use-app-repositories.ts`、`use-app-diff.ts` 及 draft/session 模块。选择集合使用不可变稳定引用或细粒度 store；行仅订阅自身 checked/eligible 状态；已选数量可增量维护，组选择一次批量更新，不逐个触发全局 render。避免在每次勾选时重建整个 change tree、拼接 reviewableKey、重载 Monaco 或执行 Tree-sitter；若现有 session 持久化会随每次勾选写 IPC/磁盘，选择先留在内存，确需保存时使用独立生命周期与非关键路径，不在 checkbox handler 写入。切仓保留该仓库的意图，不污染其他仓库；关闭仓库按现有草稿策略清理/保留轻量状态。外部变更导致路径消失或 revision 失效时显示明确过期状态，不静默改成另一文件或扩大选择。

选中表示准备提交的内容，不等于 Git stage。建议默认：未暂存/未跟踪的整文件选择使用工作树；已完全暂存使用 index；部分暂存默认保留显式 Stage 意图，仅提交 index，提供明确的“包含工作树全部变更”选项。这个默认属于方案决策，需与现有 UI 核对；不能让用户误以为选中整文件会提交所有内容却实际只提交部分。对部分行/hunk，保留显式 scope + revision + stable row identifiers，不能混淆 index 相对于 HEAD 的 diff 与 worktree 相对于 index 的 diff。若当前交互已定义不同的整文件含义，以明确可见且一致的产品语义为准并记录；任何 ambiguous selection 应拒绝而非猜测。重命名成对路径处理；删除、unborn HEAD、二进制、符号链接、submodule、文件模式变化需回归。

### PERF-002：纯前端 canCommit

`canCommit` 仅从当前 repo、已加载的有效本地状态、可提交选择、非空提交摘要、连接与权限/identity/conflict 信息、提交中或真实冲突的写操作等本地派生，不请求 Core。禁止 `stagedCount > 0` 作为选中提交的前提；不等待 status/diff 重新读取。保留原 amend 规则（如支持 message-only amend，则须显式建模）；不能盲目移除 blocking task 判断，需以 worktree/common-dir resource ownership 与现有恢复协议为准，未证实可并发的任务继续阻塞。背景只读任务不能无故禁用 Commit。即使按钮可用，Core 仍可能拒绝过期、权限不足或有冲突的提交；不将前端判断当作权威校验。

更新 `CommitWorkbench.tsx` 的提示、按钮、下拉操作、快捷键、命令面板、AI 提交信息助手及敏感路径提示，区分 selected/staged；敏感路径按实际将提交的内容提示，AI 预览可在用户主动触发时读取，不能由勾选触发。提交状态按 repo/task 隔离，防止切仓时清错草稿；所有 Commit variants（普通、push、push to、force-with-lease、amend/sign/sign-off）复用同一入口。按钮与 checkbox 的反馈不得等待 Diff 的重型计算；若 Profiler 显示根组件耦合，优先局部拆订阅和 memo，而不是等待 P3 全局重构。

### PERF-003：兼容扩展 Commit API

在 `doc/api/v1.yaml`、生成的 `src/api/schema.ts`、API client、`use-commit-submission.ts`、`features/commits/dto.rs` 增加版本化明确的选择型提交意图。以下是设计草案，不是已存在接口：

```typescript
type CommitFileIntent =
  | { path: string; source: "index" | "workingTree"; kind: "whole"; expectedRevision?: string }
  | { path: string; source: "index" | "workingTree"; kind: "hunks"; revision: string; selections: DiffSelection[] };
interface SelectionCommitIntent {
  mode: "selection";
  files: CommitFileIntent[];
  expectedHead?: string | null;
  requestId: string;
}
// 作为现有 CommitRequest 的兼容扩展；保留 message/amend/signOff/sign。
```

区分旧客户端未传 intent（保持既有 staged/partial 提交合约）与显式 selection（仅提交选中内容；空列表拒绝，明确 message-only amend 除外）。不得将空 selection 回退为整个 index 提交。禁止同一路径互相冲突的 whole/hunk 意图，归一化仓库相对路径，检查 pathspec 特殊字符、重复项、rename source/destination、ignored/traversal/symlink 等，继续使用现有安全命令构造。整文件 workingTree 默认提交点击时经 Core 校验的内容，若产品已承诺预览 revision 则按约定校验；hunk 必须校验 revision，不能在旧行号上套用新内容。点击 Commit 时冻结意图、消息、repoId；等待期间的新编辑不改变已接纳任务。requestId 支持同意图重复请求去重或查询，不能因连接中断重复提交。

### PERF-004：单一 CommitPlan / CommitTask

入口仅执行轻量请求结构和权限 admission；在现有 scheduler/resource lock/write access 下重新读取权威状态、HEAD、index 和选中路径，建立 CommitPlan；复用 `commits/handlers.rs`、`features/commits/service.rs`、`git/command.rs`、`git/index.rs` 和已有选择性提交执行器。避免先提交 stage task 再提交 commit task，避免不必要的完整 status 扫描及 Undo 任务记录。需要 fresh 状态的安全检查必须保留，不能用旧 cache 替代。计划明确选中内容来源、未选 index 保护、hook/signature、预期 HEAD/index identity、恢复策略。执行阶段为 accepted → validating → preparing → committing → reconciling → terminal；真实 repo 资源锁持有与内部安全协议匹配。只在用户明确点击后执行按需 add/patch；已选 index 内容不重新 add 工作树；显式 Stage 仍使用原有接口和撤销能力。单任务不是 Git 原子事务，下面的保护与恢复是硬要求。

### PERF-005：选择性提交与 index 保护（硬门禁）

必须保证未勾选但已暂存文件不会进入提交，且其暂存内容仍保留；未勾选工作树内容保持不变；选中的 index 部分不能被工作树版本覆盖。例：A 未暂存选中、B 已暂存选中、C 已暂存未选、D 未暂存未选，则提交仅 A/B，C 仍 staged，D 仍 unstaged。部分暂存文件如果选择 index，剩余 workingTree 修改必须保留；如果明确选择整份工作树，才允许包含全部变化；hunk 精确提交使用已验证 patch。禁止 `git add .`、直接 `git commit` 全 index、清空暂存区再无条件恢复、无条件 reset/checkout。

优先扩展已存在的选择性提交引擎；若其无法满足不破坏真实 index 的要求，设计隔离临时 index：以预期 HEAD tree（unborn 使用空 tree）构造本次候选内容，从真实 index 复制明确选中的 blob/mode，或在隔离 index 中处理选中工作树/patch；使用正常 Git commit 路径保持 hooks、signing、amend 与 message 语义。不要用 `commit-tree` 绕开 hooks。提交后按新 HEAD 精确重建/合并真实 index 中已提交路径与剩余未提交内容；未选 index entry（包括 mode、blob、删除与特殊标志）尽可能按原语义保留，保留非选中工作树字节。部分 hunk 的剩余 staged 内容需要基于新 HEAD 重算，不可盲目恢复旧 index 文件。真实 index 写入必须遵循 Git index.lock、预期 HEAD/ref 与 index 内容验证；应用内锁不能阻止外部 Git 写入，发生外部竞争时停止并进入可解释的恢复流程，不覆盖外部修改。临时 index 方案只是推荐候选，不是已验证实现，需先做真实仓库测试确认 hook 行为、index flags/sparse index/split index/worktree 与恢复语义；未支持的场景不得静默降级为全量提交。保留已支持的高级 Git 工作流。

### PERF-006：失败、取消、崩溃与提交后恢复

复用现有 durable operation / recovery 设施（审查后确定是否扩展），记录足以区分 index 准备、HEAD 移动、真实 index 协调、终态/推送的最小恢复证据；在产生不可逆副作用之前持久化必要证据。明确 Hook/签名失败、磁盘满、取消、Sidecar crash、外部 index/HEAD 改变的处理。提交前失败保留用户草稿和选择、原 index 与工作树；若 hook 自身有副作用，不擅自回滚用户/外部修改，报告并提供恢复。已生成 commit 但后续 index 协调失败时标记“已提交、待协调”，不能按普通失败提示用户重试生成第二个 commit；重启通过预期 HEAD/commit OID、index fingerprint、task/requestId reconcile。不能因为 HEAD 任意变化就认定该任务成功（现有 handlers 有 before/after HEAD 变化分支，需专项审查）。取消在可安全取消阶段生效，ref 更新后走完成/恢复流程。成功后才触发既有 pipeline/commit-and-push，按任务结果与 commit OID 去重；push 失败不撤销已成功 commit。不得泄露临时 index 路径或凭据，结束后安全清理可回收文件。

### PERF-007：终态直接驱动增量刷新

提交完成事件按 taskId 更新权威终态；如需扩展 payload，携带 repoId、requestId、commitOid、受影响 paths、状态 epoch/revision、是否需要 full resync，而非从事件推测未确认状态。可复用既有 status path merge，只在可证明覆盖全部影响时增量更新，否则全量刷新。保证 HEAD/refs、stagedCount、history、当前 diff 与 commit result 一致；合并 task planner、watcher 和显式刷新；只在受影响 path/scope/revision 变化时失效 Diff，不因勾选或任务列表变化刷新。事件丢失、Core重启、外部更改仍通过全量 reconcile。只清除属于已完成 task 的冻结 selection/message，保护提交期间的新草稿。P0 做必要的局部协调，不要求先完成 P2 全域 coordinator。

### PERF-008：验收与发布门禁

| 场景/指标 | 必须满足 |
|---|---|
| 单文件勾选/取消、已有消息时按钮变化 | 同一轮本地状态更新、下一可用帧呈现；普通负载 P95≤50ms，目标≤1显示刷新周期，批量操作单独统计 |
| 纯勾选触发的副作用 | HTTP、IPC（业务/持久化）、Git 子进程、任务、Status/Diff reload、SQLite/磁盘写入全部为0；排除无关后台自然活动，通过因果 ID/隔离 fixture 验证 |
| 输入消息 | 不请求 Core，不等待 stage，IME 与快捷键正确 |
| 已选未暂存、未跟踪 | 不手动 Stage 也能 Commit，单一 commit task |
| 已选 index、部分 staged、hunk | commit tree 与用户意图严格一致，未选内容保持 |
| 未选 staged | 不提交，真实 index 保留；未选 workingTree 不改 |
| 显式 Stage/Unstage | 原功能、撤销能力、刷新规则保持 |
| 外部并发、过期 revision、资源锁 | 拒绝或安全恢复，无数据丢失 |
| hook/signing/cancel/crash | 失败不丢草稿；提交前后分别恢复，无重复 commit/push |
| 多仓库/多 worktree | 隔离选择、资源锁、任务上下文，不误提交其他仓库 |
| 全链路 | 捕获真正 commit tree、index entries 与工作树字节；不能只检查按钮或任务 success |

测试包括 React unit（checkbox/canCommit/selection scope/快捷键）、API contract（旧请求兼容/空选择/非法路径/重复 request）、Rust 真仓库 integration（A/B/C/D、partial hunk、rename/deletion、unborn、binary、CRLF、Unicode、特殊文件名、amend、sign-off、hooks、外部 index.lock、异常恢复、worktree/submodule），以及打包桌面 E2E（带大型 Diff 的快速勾选、组选择、切仓、显式 Stage、Commit/Push）。已签名等依赖环境测试需真实配置或注明未覆盖，不以 mock 代替实测。通过 `pnpm check`、相关 Rust 测试、packaged smoke；PR 附前后 trace、实际 commit/index/worktree oracle 和回滚说明。P0 前端和 Core 合约协同上线；不能仅启用按钮而让未暂存提交在后端失败。临时 feature flag/兼容回退只用于开发验证，不作为长期双轨；未完成安全门禁不得默认启用新提交路径。

## 4. G0：贯穿全阶段的可复现性能基线与定位（不阻塞 P0 专项开发）

复用 `scripts/performance/benchmark.mjs`、`desktop-benchmark.mjs`、`desktop-benchmark-batches.mjs`、`desktop-frame-diagnostic.mjs`，保留历史 S7.2 口径，不另造一套无法比较的脚本。新增交互 workload、性能标记及统计输出。基线必须来自 v0.1.8 的 release Sidecar + packaged Electron；同一机器、显示器、OS、GPU驱动、Git版本、仓库副本、缩放、负载和电源条件。记录 commit、版本、配置、样本数量、冷/热 cache、失败样本和设备信息。历史20次独立冷启动方法继续使用；交互至少重复30次，关键尾部可用100次以上，报告 P50/P95/max，样本不足时不宣称可靠P99。交错 A/B 运行以减小热机与后台负载偏差。trace/profiler 与内存验收分开执行，不用开发模式数据作为发布证据。

按用户操作建立 ID 和独立阶段：输入→选中反馈→API dispatch→Core queue wait→Git/SQLite→响应编码/传输/解析→React commit→可视区内容实际呈现。性能标记记录操作种类、大小区间、耗时和计数，不记录源码、Token、仓库路径或用户内容；进程时钟不可直接相减，使用各自单调时钟和关联 ID。区分反馈绘制与正确结果绘制，测试不得只等待 loading 或旧数据。主线程长任务（>50ms）、帧间隔、掉帧、React Profiler、IPC/event 次数、响应字节、Git 子进程数量、queue wait、缓存命中/淘汰与 SQLite 耗时分开测量。Windows Private WS 与 Working Set 同报，补充 private bytes、JS heap、进程分项；进程树重复共享页不能当作实际独占内存，采样需跟踪新建和结束的子进程。macOS/Linux 使用各平台一致的口径，不能直接横比。

数据集：1000/10000/100000提交（增加多分支、长 merge edge、tags、历史搜索）；1000/10000/50000行文本Diff（密集/稀疏变化、长行、Unicode/CRLF、无结尾换行）；100/1000/10000工作区文件；1/5/20打开仓库；重复打开关闭50次；1/3/10 Diff 标签；真实中型仓库的脱敏样本；Git fetch、pipeline、外部编辑、冲突恢复混合并发。超出既有服务上限的场景测试明确降级行为，不把静默截断当作成功。测试 60Hz 与可获得的120/144Hz显示器、Windows优先，同时执行macOS/Linux功能回归。

## 5. P1：Diff 渲染与分析（P0 完成后首个专项）

### PERF-101：虚拟化 SplitDiff

证据：`src/features/diff/ui/SplitDiff.tsx` 约334–385行，展开 hunk 后对 `hunk.rows.map` 构造 unified/split DOM；现有 hunk 折叠不是行级虚拟化。将 hunk header、context、split row、unified old/new row、折叠占位等映射为稳定的逻辑行索引。独立 `diff-layout.ts` 与 `VirtualDiffRows.tsx`，优先自研复用 CommitGraph 的窗口化思路，也可评估成熟虚拟列表库，但无需更换技术栈。固定高度优先，若现有功能支持换行必须支持动态高度缓存与锚点补偿；左右栏共用垂直布局，独立/同步水平行为遵循现有体验。overscan 以像素/时间预算调节，不把大量 DOM 留在不可见区域。通过 ResizeObserver 跟踪容器尺寸，避免每帧同步测量；rAF 合并必要的视觉更新。

选择状态保存在独立模型而非 DOM，稳定 key 关联 revision/hunk/row/side，不以虚拟行序号作为 patch 标识。保持全选、部分选择、结构选择、Blame、键盘导航、复制跨视口文本、定位搜索、滚动锚点、无障碍语义。跨 viewport 查找通过逻辑索引定位；禁止以 querySelector 找不到未挂载节点为失败。验收：10000行 DOM 不随总行数线性增长（渲染行≤可视区+overscan，必要的焦点保留除外）；大文件首屏/滚动显著改善；patch实际结果及未选内容与旧版本完全一致。若现有限制阻止10k/50k全部显示，明确测试降级路径。

### PERF-102：行内 Diff 计算与语法分析移出 UI 关键路径

`inline-diff.ts` 已有 MAX_LCS_CELLS=300000 和线性回退，避免盲目重写算法。检查 `InlineDiffText` 是否对同一行对重复计算，按内容/revision/算法版本缓存双边结果，使用有界 LRU（按估算字节而非只按条目），保留现有 Unicode token 与空格、回退语义。先显示正确文本，精细高亮按需补齐；纯计算无法阻塞鼠标和滚动。

`use-code-review-analysis.ts` 已缓存最近3个解析 Promise，`tree-sitter.ts` 使用 Web Tree-sitter 和 250000 code-unit 阈值。Promise 并不使 WASM 同步计算自动进入后台。确认实际 CPU trace 后，将 grammar 初始化/解析/结构提取及分析移入独立 Web Worker，保留运行时语言插件与 WASM 加载约束，版本化 Worker 协议。Worker 接收文档 revision、请求ID、语言及 grammar 版本，优先当前可视文件；合并同 key in-flight，过期响应丢弃；同步 WASM 不能通过 AbortSignal 立即终止，限制单任务大小、队列及并发，必要时回收 worker。避免每行复制大文本，通过整文档一次传输/必要的 transferable 数据优化，必须测序列化开销。失败缓存可重试。任何未完成结构分析时只允许已经被当前 revision 验证的结构级操作，仍可正常使用已验证的行级功能；不得用旧结构提交新 revision。测试第三方 grammar、中文、长行、语法错误、快速换文件、窗口关闭与任务取消。

### PERF-103：Monaco 生命周期

`MonacoFileDiff.tsx`、`MonacoDiffHunk.tsx`、`ConflictEditor.tsx`、`monaco-setup.ts`：已有按需 import 和 Monaco Worker，不重复创建通用语法组件。统计 editor/model/worker/listener 数、模型字节与 dispose 原因。检查每 hunk 编辑器实例数；只保留可见或明确使用的只读编辑器实例，按需创建，离开视区回收只读模型并保存可恢复的视图状态，设置字节预算。不要跨 repository/revision/window 共享可编辑 model，不回收有未保存修改的冲突编辑器，不打断 undo/redo、IME、CRLF/LF 混合行尾与滚动同步。先绘制普通Diff，待用户需要或测量证明有益再加载 Monaco；不可改变默认产品行为而不显式确认。若现有默认就是 Monaco，使用兼容的渐进式首屏，不用临时错误内容替换正式编辑结果。验收：关闭只读 Diff 后活跃资源数返回预期，重复50轮无单调泄漏，冲突编辑器撤销栈和原始字节完全一致。

## 6. P2：事件刷新统一调度（高优先级候选）

证据：`use-app-connection.ts` 46–74行在 task 生命周期事件刷新 tasks，并根据 repository event plan 分别触发 status/branches/remotes/history；`use-task-refresh-effects.ts` 又根据终态 task plan 请求同类数据。`use-repository-status.ts` 已合并同仓库路径请求，`use-task-center.ts` 已 abort 上次请求；这说明存在交叉触发的潜力，并不证明所有请求都重复。G0/P2 开始前先统计触发源、同key请求和Core实际Git调用。

PERF-201：新增 `RepositoryRefreshCoordinator`（建议放 `src/features/repositories/model/`），复用现有 refresh plan、缓存生命周期与 task planner；禁止再建平行的刷新体系。统一入口 `invalidate(repoId, scopes, cause, generation)`，scope区分 status(full/paths)、refs/branches、remotes、history、metadata、tasks；full覆盖paths；任务完成立即记录终态，普通watcher刷新可50–100ms短窗合并，持续事件设置最大等待（建议200–300ms，实测校准）；同 repo+scope+generation 的读取 single-flight，运行期间的新失效保留 trailing dirty，绝不吞事件。高优先级操作结果先于普通背景读；不可把 task completion、分支变化、权限变化、恢复流程仅做延迟 UI 处理。保留 branches→repository metadata 的依赖和 history repo 作用域。事件序列缺口/重连/Core epoch 变化必须全量 resync，旧请求不可覆盖新 snapshot；关闭仓库取消只读请求并清理 pending，不影响已接纳写任务。

PERF-202：若 `listTasks()` 在密集生命周期事件中多次触发，先合并读取；后续可在现有事件 payload 足够且版本契约明确时按 taskId 局部更新，保留全量 reconcile。只对活动任务保持快速刷新，日志详情按需获取（如需拆 API 采用兼容扩展）。禁止从不完整事件推测终态。验收：一次 Git 操作形成一轮逻辑刷新，外部高频文件事件最终一致，重复读取数量按对照至少降低30%（候选目标），任何 resync/丢包测试不得退化。

## 7. P3：React 状态与资源生命周期

`src/app/App.tsx` 由多个 hooks 逐层展开并构造统一 ctx，`AppView` 接收大对象。不是断言 React 每次都重绘全树，而是订阅边界过粗的风险。PERF-301：Profiler记录输入、滚动、任务变化触发的实际组件 commit。将高频局部状态（Diff选择、滚动、编辑器光标、拖动尺寸）留在组件内；跨视图共享数据按 repository/workspace/task/appearance/connection 分域。沿用已有 store 和 `useSyncExternalStore`（需要时使用细粒度 selector 与稳定 snapshot），不全量引入 Redux/Zustand。分域稳定 props，精准 memo；不要无条件把所有函数包 useCallback。`startTransition`/`useDeferredValue` 只用于非紧急可取消计算或非关键派生显示；控制输入、权限/写入状态、终态与错误立即更新。保留键盘/焦点行为。

PERF-302：统一 cache registry，记录来源、键、revision、epoch、in-flight、引用数、估算体积、淘汰时间。活跃仓库热缓存；非活跃保留轻量会话（选中项、滚动、草稿），重数据逐步回收；关闭仓库沿用 generation invalidate；未保存草稿/任务执行上下文独立于可回收缓存。可从每类20–64MiB软预算实验起步，依据 profile 调整，不能对 JS 实际堆内存做精确承诺。禁止因 repo tab 关闭误取消 Core pipeline。对已存在的 StatusSnapshotCache 不再盲目增加容量。验收：20仓库、50次开关，资源有界；活动仓库后台任务更新不触发无关 Diff 大面积 commit。

## 8. P4：History 与大列表

`CommitGraph.tsx` 已经可视区虚拟化、overscan 和滚动窗口差分，`use-repository-history.ts` 每页50条并有 generation+abort。真正需要验证的是追加分页时对全部 commits 重建 laneByOid/indexByOid/edges/textLane；`useCommitTags` 已按100个目标分批，只新增OID读取，仍会扫描已有 oids、更新 Map。PERF-401：用长滚动和复杂分支 fixture 记录 lane layout 耗时、SVG边数及标签请求；若明显超预算，增量处理 append，维护 pending parent edge，追加后修复跨页旧边；过滤器/refs/排序变化进行完整 rebuild，必要时 Worker 计算；用当前全量算法作为 oracle，比对每行lane、边、文本占位，不允许简单截断远端边。可见 edge 索引、稳定 lane 布局、锚点、键盘跳转必须正确；不为改善历史 60Hz 的既有帧率重新写整个组件。PERF-402：对变更文件、分支、任务列表分别测 DOM/commit；只在真实大数据热点引入虚拟化，树状展开、过滤、定位及无障碍回归。历史分页若深 offset 成为瓶颈，评估兼容 cursor API/稳定快照，保持现有接口可用，不改变 Git 历史排序/搜索语义。

## 9. P5：Rust Core 数据与执行效率

PERF-501：`refresh/status.rs` 的缓存读未命中后调用 read_full/read_paths；测量并发窗口同 repo 同版本 miss 是否重复调用 Git。若成立，按 repo、scope、revision/epoch 建立 single-flight；cache 锁不得持有跨 await，失效中返回的旧版本不得入新缓存，不放宽 force-refresh 合约，不让缓存替代 mutation preflight。核对 `refresh/snapshots.rs` 大 snapshot 在锁内 clone 的成本，若为热点考虑 Arc 不可变 snapshot、缩短锁临界区（先测量）。

PERF-502：`execution/scheduler.rs` 已有 repo resource lock 与 worker semaphore。先记录 queue/lock/Git/SQLite 耗时以及 background index/build/fetch 和前台读取竞争。若竞争明确，给后台读/索引独立有界预算及前台读取保留额度，避免重复 Git CLI；不可更改写入序列、共享 worktree/common-dir 资源键或 operation 权限。Rust CPU/SQLite 阻塞工作使用现有 spawn_blocking 风格并设置并发上限，禁止无界 spawn 或盲目增大 Tokio 线程池。读取消后验证子进程是否实际回收；任何可能已经修改 Git 状态的任务走原有取消/恢复协议，不强杀写任务。pipeline 对工作区的副作用保持原语义。

PERF-503：`features/history/service/search_index.rs` 已有 SQLite 缓存、增量索引、spawn_blocking 和 refs fingerprint。测首次建索引、refs 变化、增量量、冷/热查询，记录完整结果与初始 pending 结果。只在 trace 证明瓶颈后优化 SQL（EXPLAIN QUERY PLAN）、批量事务、索引更新/后台调度、必要的 Git CLI 调用；不要无依据加入 Redis、换数据库或盲目启用并发写入。保持搜索完整性、refs一致性、路径过滤正确性；SQLite schema 变更须可迁移、备份并测试回退。

PERF-504：测 Diff/status/任务响应体、serde 编码、renderer JSON parse 和多窗口重复传输。若大文档传输成为瓶颈，可兼容扩展只读分页、摘要/详情、内容块请求、revision/条件请求。首屏可增量呈现，但基于全量 revision 的部分暂存/commit/discard 仍由 Core 校验；不可把部分内容冒充完整文档。不要为了小 localhost 响应默认引入压缩/二进制协议。HTTP/WS 保留。若增加新 DTO 更新 `doc/api/v1.yaml`、生成 TS schema 与 contract tests。

## 10. P6：Electron 启动、窗口和打包

先验证 `electron.vite.config.ts` minify、sandbox、lazy chunk，当前 electron 版本下重新采集 startup phase trace。原 S7.2 未做的 P4.4/P4.5：如果 `file://` 下 Monaco 大 chunk compile 仍占关键路径，先检查 import graph/barrel re-export、预加载时机，确保不打开 Diff 时不加载 Monaco/Tree-sitter；仅在二次启动可重现收益时实验标准安全 custom scheme/codeCache，需审查 CSP、IPC sender、导航白名单、路径穿越、origin/CORS 和离线运行，保留回退。不能关闭 sandbox/contextIsolation、放宽 nodeIntegration 或利用禁用 GPU 降内存。继续同仓库 Diff window 复用；关闭窗口清理 IPC 订阅、事件转发、定时器、editor资源，隐藏窗口停止非关键动画与解析，不停止 Core 后台任务和关键状态同步。自动更新保持完整签名验证、优雅关闭后安装机制，不以安全退化换启动收益。

## 11. 目标与门禁（建议值；各专项基线后冻结）

| 指标 | 基准/目标 |
|---|---|
| 现有 S7.2 门禁 | 冷启动P95≤1.5s；100k历史首屏P95≤1s；呈现FPS P5≥显示刷新率95%；空闲/加载 Private WS P95≤250/500（沿用仓库决定的单位/定义）；安装包≤150（沿用原口径） |
| P0 勾选专项 | 纯勾选零后端与持久化副作用；P95≤50ms，下一可用帧为目标；提交安全门禁见第3节 |
| 即时交互反馈 | 点击/选中/键盘到可见反馈P95≤50ms；明确区分最终数据返回 |
| 热缓存文件/仓库切换 | 建议正确内容P95≤100/200ms；冷读分开报告 |
| 10k行Diff | 相同fixture与产品能力内，正确首屏P95较本轮基线下降≥30%；滚动p95不超过约一个刷新周期为优化目标，合成呈现帧率沿用S7.2 |
| 多仓库/后台任务 | 活跃前台操作P95较基线下降≥20%或已满足绝对预算；重复刷新/Git调用按同场景下降≥30% |
| 内存 | 热态加载及50轮开关无持续增长；非活动仓库有界；以本轮同口径基线争取 loaded Private WS 下降10–20%，不承诺突破 Chromium 基础开销 |
| 搜索 | 冷索引完整结果单独报告；热索引沿用原目标；不以pending替代完整结果 |
| 正确性 | 所有已有功能测试通过，新增patch、撤销、并发失效、事件缺口、关闭恢复、IME/Unicode/CRLF、三平台回归通过 |

性能 PR 必须附同场景前后数据、统计口径、失败/超时、trace 热点、代码和回滚说明。候选指标已达到时不要为了继续改善单一指标破坏其他指标。小幅变化若落在噪声内判为无结论。关键功能回归、权限退化、内存泄漏、明显尾延迟恶化一律阻断合并。

## 12. 执行顺序与交付物

| 阶段 | 优先级 | 交付物与退出条件 |
|---|---|---|
| P0 | 最高、发布阻断 | PERF-000–008；选择即时、单任务提交、未选 index 保护、失败恢复及专项性能/正确性验收 |
| G0 | 贯穿各阶段 | 当前版本 release benchmark、trace、真实热点清单；各专项实施前冻结验收阈值，不等待全局基线才修 P0 |
| P1 | 高 | 101虚拟化→102Worker/缓存→103生命周期；每项独立A/B；Diff行为等价 |
| P2 | 高 | 201统一刷新→202任务更新；无丢事件、重复读取有证据下降 |
| P3 | 中高 | 301细粒度状态→302资源预算；Profiler有收益、长期压力稳定 |
| P4 | 中 | 历史/大列表只改已确认热点；全量算法oracle与现有功能一致 |
| P5 | 中 | 按 Core trace 排序实施501–504，禁止全局重构 |
| P6 | 条件 | 启动关键路径与打包按实际回归决定，保持原安全策略 |
| Release | 必须 | `pnpm check`、packaged smoke、cross-platform workflow、性能回归报告、发布记录 |

第一轮只做 P0/PERF-000–008，确保完整提交路径可发布；之后优先 PERF-101/PERF-201，以数据决定后续。每个 issue 附：源码证据→待验证假设→变更范围→测试数据→验收指标→结果→回退；一个 PR 只解决一个主要性能问题，不混入无关 UI 改版或 Git 业务重构；P0 的提交语义重构是明确授权的例外，拆分 PR 但保持上线时 API/前端兼容。基准可通过既有 `node scripts/performance/benchmark.mjs prepare [fixture-path]` / `run [fixture-path] [report-path]` 及 desktop benchmark 批处理运行；具体环境变量/打包路径依照当前脚本与原 S7.2 文档。使用独立临时 profile 和测试仓库，避免对用户真实仓库执行破坏性命令。新增证据建议置于 `doc/evidence/` 新子目录，保留 S7.2 历史记录。

## 13. 源码证据索引

固定快照根路径：https://github.com/liulewis67-ops/GitCrest/tree/cf7c8db45eab0dc4bd8308c99afd2e864ff0fe4c

- `src/pages/workspace/CommitPanel.tsx`、`src/features/commits/ui/CommitWorkbench.tsx`、`src/app/controllers/{use-app-work,use-app-diff,use-app-effects}.ts`
- `src/features/commits/model/use-commit-submission.ts`、`src/features/changes/model/use-staging-operations.ts`
- `crates/gitcrest-core/src/features/commits/{handlers,dto,service}.rs`、`features/staging/handlers.rs`、`git/{command,index}.rs`、`doc/api/v1.yaml`
- `doc/electron-performance-optimization-plan.md`（历史基准、已排除选项、后续候选）
- `scripts/performance/{benchmark,desktop-benchmark,desktop-benchmark-batches,desktop-frame-diagnostic}.mjs`
- `src/features/diff/ui/{SplitDiff,FileDiffViewer,MonacoFileDiff,MonacoDiffHunk}.tsx`、`monaco-setup.ts`
- `src/features/diff/model/{inline-diff,use-code-review-analysis,tree-sitter,monaco-view-limits,use-repository-diff-query}.ts`
- `src/features/workflows/ui/{ConflictEditor,ConflictResultEditor}.tsx`
- `src/app/App.tsx`、`src/app/controllers/{use-app-connection,use-app-effects,lazy-views}.ts`
- `src/features/repositories/model/{repository-event-refresh-plan,use-repository-cache-lifecycle}.ts`
- `src/features/tasks/model/{use-task-center,use-task-refresh-effects,task-refresh-planner}.ts`
- `src/features/changes/model/use-repository-status.ts`
- `src/features/history/ui/CommitGraph.tsx`、`src/features/history/model/{use-repository-history,use-commit-tags}.ts`
- `crates/gitcrest-core/src/refresh/{status,snapshots,watcher}.rs`、`execution/scheduler.rs`、`features/history/service/{search_index,commit_history}.rs`
- `electron.vite.config.ts`、`electron/main/{index,sidecar}.ts`

本报告是静态代码审查与已有历史证据基础上的方案，不是当前版本实测报告。所有新增门禁、缓存预算和优先级均是建议；需根据各专项测量校准。不承诺具体收益，不修改仓库，也未执行 Git 写操作。
