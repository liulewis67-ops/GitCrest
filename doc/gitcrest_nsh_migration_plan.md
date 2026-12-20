# GitCrest 迁移至 NSH (`nsh-platform-gpui`) 完整架构与工程实施方案

> **Single-Process Native Desktop Architecture — NSH Mixed Mode (`TSX Signals + Rust nshm`) + `nsh-platform-gpui` + `gpui-component`**

| 项目 | 内容 |
| :--- | :--- |
| **文档版本** | V1.0（完整实施基线） |
| **日期** | 2026-12-20 |
| **工作分支** | `nsh` |
| **源码基线** | `125e927e411e89185259f49a876d18764b02a24f`（`v0.1.13`） |
| **已锁定桌面路线** | **路线 A**：`longbridge/nsh` Mixed 模式（QuickJS 细粒度 Signals TSX + Rust `nshm` 扩展）+ **`nsh-platform-gpui`** 120Hz GPU 渲染后端 + **`gpui-component`** Rope/Tree-sitter 原生代码编辑器与虚拟列表基建 |
| **已锁定官网边界** | `website/`（含 [`website/demo.tsx`](../website/demo.tsx) 在线交互演示）**暂不改动**，保持现有独立 Vite + React Web 构建不断裂 |
| **核心目标** | 彻底根治 50k+ 文件/千级分支大项目打开卡顿与日常操作粘滞感；实现 `< 200ms` 冷启动、`< 100ms` 大仓开仓首屏、`120Hz` 满帧跟手交互与 `< 120 MiB` 常规工作集 |

---

## 1. 核心架构决策与非破坏性共存边界

### 1.1 已拍板的技术路线

1. **单进程进程内直连（Eliminate Sidecar & HTTP/JSON Tax）**
   - 废除 Electron 多进程（Main + Renderer + GPU + Network Utility）与 `gitcrest-core.exe` TCP/HTTP/WebSocket 回环通信。
   - [`crates/gitcrest-core`](../crates/gitcrest-core) 作为纯 Rust 核心库直接编译进单一原生桌面可执行文件 `gitcrest`（Windows `GitCrest.exe` / macOS `GitCrest.app` / Linux `gitcrest`）。
   - 大体量状态（万级变更文件树、数万行 Diff 缓冲区、十万级 Commit 拓扑图节点、三栏冲突 Rope 文本）**100% 驻留 Rust `Arc` 内存**，仅向 TSX 层暴露版本号 Signal（`u64`）与当前可视窗口切片（Viewport Slice），或直接绑定给 Rust 侧 GPUI 自定义视图渲染。

2. **NSH Mixed 模式 + `nsh-platform-gpui` 分工原则**
   - **80% 业务界面与交互编排走 NSH TSX（QuickJS + Signals + Tailwind Tokens）**：包括标题栏、多仓标签栏、侧边栏布局外壳、欢迎页、设置页、命令面板、快捷键分发、提交消息工作区、分支/远端/Tag/Worktree/Rebase/Reset/Clone/Pipeline 等约 140 个对话框与面板。组件函数**仅在挂载时执行一次**，状态变更通过细粒度 `signal` / `computed` 直接驱动底层 GPUI 节点属性更新，无 Virtual DOM Diff。
   - **20% 极重度渲染与高频计算走 Rust `ext/gitcrest-nshm` + `gpui-component` 原生视图**：
     1. `<NativeDiffView />`（替代 [`MonacoFileDiff.tsx`](../src/features/diff/ui/MonacoFileDiff.tsx) + [`SplitDiff.tsx`](../src/features/diff/ui/SplitDiff.tsx) + [`VirtualDiffRows.tsx`](../src/features/diff/ui/VirtualDiffRows.tsx)）
     2. `<NativeConflictView />`（替代 3 实例同步 [`ConflictEditor.tsx`](../src/features/workflows/ui/ConflictEditor.tsx) + [`ConflictResultEditor.tsx`](../src/features/workflows/ui/ConflictResultEditor.tsx)）
     3. `<NativeCommitGraph />`（替代 DOM + 大 SVG `<path>` [`CommitGraph.tsx`](../src/features/history/ui/CommitGraph.tsx) 与 TS 泳道计算）
     4. `<NativeLogConsole />`（替代 DOM 流式 Hook / Pipeline / Task 终端日志面板）

3. **官网在线 Demo（`website/`）零破坏隔离规则**
   - 经源码核查，[`website/demo.tsx`](../website/demo.tsx) 直接静态引用了 `../src/styles/globals.css`、`../src/app/App`、`../src/shared/i18n` 与 `../src/features/settings`。
   - **硬约束**：在 Phase 0–Phase 4 期间，**严禁删除或破坏现有 `src/` 目录下的 React 代码**，以保证 `pnpm website:dev`、`pnpm website:build`、`pnpm website:check` 与 `pnpm website:smoke` 始终 100% 绿灯。
   - 新桌面端代码放置在独立的 **`nsh-app/`**（TSX UI 层）、**`ext/gitcrest-nshm/`**（NSH Rust 扩展层）与 **`crates/gitcrest-desktop/`**（GPUI 原生宿主入口）。待 Phase 5 退役 Electron 时，仅移除 `electron/`、`electron.vite.config.ts`、`electron-builder*` 等桌面壳文件，`src/` 可降级为 `website` 专用前端目录（或按需迁入 `website/app-src/`）。

### 1.2 架构演进对比图

```mermaid
flowchart TB
  subgraph Current["当前架构 (Electron + HTTP Sidecar)"]
    direction LR
    R1["Renderer 进程 (Chromium + React 18 + Monaco + WASM Tree-sitter)"]
    N1["Chromium Network / Main / GPU 进程群 (~380-720 MiB WS)"]
    S1["gitcrest-core.exe 独立进程 (Axum HTTP + WS + JSON)"]
    R1 <-->|"HTTP / WS + 多 MB JSON 序列化"| N1
    N1 <-->|"127.0.0.1 TCP Loopback"| S1
  end

  subgraph Target["目标架构: 单进程原生应用 crates/gitcrest-desktop"]
    direction TB
    Guard["启动守卫: 1. GITCREST_GIT_ASKPASS=1 极速退出  2. GIT_OPTIONAL_LOCKS=0  3. Tokio IO 池 + GPUI 120Hz 主循环"]
    subgraph UI["nsh-app/ (QuickJS + 细粒度 Signals + Tailwind Tokens)"]
      Stores["6 大正交 Signal Stores (shell / catalog / RepoWorkspaceScope / tasks / dialogs / settings)"]
      Screens["19 个业务模块 TSX 面板与对话框 (单视图按需挂载: Changes XOR History)"]
    end
    subgraph NSHM["ext/gitcrest-nshm (#[native_module] 零拷贝桥 + GPUI 原生视图)"]
      Handles["ScopedCoreHandle (MainReadWrite | DiffReadOnly | ConflictSession) + 视口切片句柄"]
      Views["4 大 120Hz 原生组件: NativeDiffView | NativeConflictView | NativeCommitGraph | NativeLogConsole"]
    end
    subgraph Core["Rust 核心引擎 Workspace"]
      GCore["crates/gitcrest-core (CoreEngine + SQLite + Git CLI/libgit2 + 增量泳道布局 + 临时 Index 选择性提交)"]
      GSyn["crates/gitcrest-syntax (原生 Rust Tree-sitter 9 语言高亮 + AST 结构化 Diff)"]
    end
    Guard --> UI
    Guard --> NSHM
    Stores <-->|"整数 revision 信号 + 40~60 行可视切片"| Handles
    Screens --> Views
    Handles --> GCore
    Views --> GCore
    Views --> GSyn
  end
```

---

## 2. 源码级病灶清单与双层根治对照表

迁移必须同时解决 **Rust Core 大仓 I/O 风暴** 与 **UI 渲染/通信架构瓶颈**。下表为 `v0.1.13` 已定位的全部根因及本方案对应解法：

| 编号 | 现象归属 | 现有源码位置 | 真实卡顿原因 | 本方案根治设计 |
| :--- | :--- | :--- | :--- | :--- |
| **B-01** | 打开大项目极卡 | [`status_snapshot.rs`](../crates/gitcrest-core/src/git/status_snapshot.rs#L43-L55) | `libgit2` `StatusOptions` 默认开启 `include_ignored(true)`、`recurse_untracked_dirs(true)` 与 `renames_index_to_workdir(true)`；在 Windows NTFS 5 万文件大仓且无 `fsmonitor` 时产生海量 `stat()` 与 `O(N*M)` 未跟踪重命名相似度哈希。 | 首屏与常规刷新设 `include_ignored(false)`（仅展开 Ignored 分组时惰性拉取）；变更/未跟踪超阈值（`> 2,000`）自动关闭工作区未跟踪 rename 暴力匹配并优先走带 `--no-optional-locks` / `fsmonitor` 的 Git 快速路径。 |
| **B-02** | 单文件改动引发全仓卡顿 | [`status_snapshot.rs`](../crates/gitcrest-core/src/git/status_snapshot.rs#L75-L86) | 局部 `paths` 刷新只要命中任意 `Added / Deleted / Untracked` 文件，第 `85` 行直接丢弃 `pathspec` 递归回退 `read_libgit2(path, &[])` 扫全仓。 | 废除无脑回退全仓扫描：纯新增/未跟踪只做路径级合并；仅在工作区存在未配对 `Deleted` 且规模可控时做有界目录校验。 |
| **B-03** | 千级分支大仓开仓阻塞 | [`refs.rs`](../crates/gitcrest-core/src/git/refs.rs#L24-L60) / [`refs.rs`](../crates/gitcrest-core/src/git/refs.rs#L106-L130) | `reference_activity` 遍历所有本地+远端分支（常达数千个）逐个同步读磁盘 `reflog(name)` 与 `peel_to_commit()`；`for-each-ref` 对全部分支跑 `%(upstream:track)`。 | 分支两阶段加载：首屏单次 `for-each-ref` 仅取 `%(committerdate:unix)` 与**当前分支** `upstream:track`（`< 15ms`），结合 SQLite `branch_activity` 表直接排序；其余本地分支 ahead/behind 后台低优补齐，远端分支彻底不读本地 reflog。 |
| **B-04** | Watcher 句柄爆炸与二次风暴 | [`watcher.rs`](../crates/gitcrest-core/src/refresh/watcher.rs#L221-L225) / [`watcher.rs`](../crates/gitcrest-core/src/refresh/watcher.rs#L302-L304) | 对根目录做无过滤 `RecursiveMode::Recursive` 监听（含 `node_modules`/`target`），构建时打爆 4096 队列触发 `watcherQueueOverflow`；且挂载成功无条件发 `watcherAttached` 全量重刷，造成开仓 3s 内二次并发扫描。 | 挂载时读取顶层 `.gitignore` 剪枝重型忽略目录（`node_modules`、`target`、`dist*`、`.next`、`.gradle` 等）；若仓库 `2s` 内刚完成首刷则跳过 `watcherAttached` 重复全量失效。 |
| **B-05** | 开仓连锁编译 Monaco + WASM | [`use-app-effects.ts`](../src/app/controllers/use-app-effects.ts#L95-L102) + [`FileDiffViewer.tsx`](../src/features/diff/ui/FileDiffViewer.tsx#L17-L44) | 开仓拿到 Status 后自动选中首文件，跨进程拉全量 Diff JSON、主线程编译初始化数 MB Monaco 实例并启动 Web Tree-sitter WASM。 | 进程内 `<NativeDiffView />` 基于 Rust `Rope` 无需任何 JS 编辑器包编译（0ms 启动）；且开仓首屏优先呈现文件树，首文件预览在下一空闲帧流式切片渲染，Rust 原生 `tree-sitter` 在后台线程池异步补齐结构大纲。 |
| **B-06** | 日常点击/输入总感觉不跟手 | [`App.tsx`](../src/app/App.tsx#L16-L38) + [`AppView.tsx`](../src/app/controllers/AppView.tsx#L166) | 7 个顶层大 Hook 串联每次生成全新 `ctx`，同时挂载 `<ChangesView>` 与 `<HistoryView>`；任意局部状态变化均触发全树重算与 `reviewableKey` 大字符串拼接。 | NSH Signal 分域 Store + 组件单次执行模型；`Changes` 与 `History` 严格按当前模式**单视图激活挂载**；文件勾选采用纯前端内存位图/集合（`< 1ms` 翻转），零后端请求。 |
| **B-07** | 帧率上限与多进程合成延迟 | [`electron-performance-optimization-plan.md`](electron-performance-optimization-plan.md#L61-L67) | Windows 下 Chromium `BeginFrame` 固有滞后卡在 `~55.3 fps`，且输入需跨越 3–4 个 Chromium 进程与 HTTP/WS JSON 序列化，Input-to-Photon 达 `35–65ms`。 | `nsh-platform-gpui` 直接通过 DirectX / Metal / Vulkan 原生呈现，吃满显示器原生 `60 / 120 / 144 Hz` 刷新率，单进程输入到像素上屏控制在 `1` 个 VSync 周期（`8.3ms @ 120Hz`）。 |

---

## 3. 目标仓库目录结构与 Cargo Workspace 拓扑

在 `nsh` 分支上建立统一的根级 `Cargo.toml` Workspace，形成如下清晰物理分层：

```text
GitCrest/
├── Cargo.toml                         # [新增] 根 Cargo Workspace (统一依赖版本、profile.release LTO/strip 配置)
├── crates/
│   ├── gitcrest-core/                 # [改造] 核心 Git/SQLite/Task/Operation/Pipeline 引擎
│   │   ├── src/
│   │   │   ├── lib.rs                 #   对外暴露进程内 CoreEngine、ScopedCoreHandle、EventBus 订阅接口
│   │   │   ├── engine.rs              #   [新增] 无 HTTP 依赖的进程内强类型服务门面 (Facade)
│   │   │   ├── layout/                #   [新增] 从前端迁入的 commit-graph-layout.rs 与 diff-layout.rs
│   │   │   └── main.rs                #   保留可选独立 Sidecar HTTP/WS 启动入口（供历史契约测试对照）
│   ├── gitcrest-syntax/               # [新增] 原生 Rust Tree-sitter 语法高亮与 Code-Aware 结构化 Diff 引擎
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── registry.rs            #   内置 9 语言 + Markdown + 用户插件目录 grammar 加载器
│   │       ├── highlight.rs           #   对接 gpui-component Rope 的增量语法着色器
│   │       └── structure_diff.rs      #   替代原 606 行 code-review-analysis.ts 的 AST 结构变更提取
│   └── gitcrest-desktop/              # [新增] 最终桌面端主二进制入口 (GitCrest.exe / GitCrest.app)
│       ├── build.rs                   #   Windows 图标/清单资源嵌入、版本号注入
│       └── src/
│           ├── main.rs                #   1. GIT_ASKPASS 极速拦截 -> 2. GIT_OPTIONAL_LOCKS=0 -> 3. Tokio + GPUI 启动
│           ├── windows.rs             #   Main / Diff (按 repoId 复用) / Conflict 三类 GPUI 原生窗口生命周期管理
│           ├── system_bridge.rs       #   rfd 原生对话框、外置编辑器/终端探测、系统通知、休眠唤醒监听
│           └── updater.rs             #   跨平台自动更新与 Ed25519 清单签名校验
├── ext/
│   └── gitcrest-nshm/                 # [新增] NSH #[native_module] 桥接 crate
│       └── src/
│           ├── lib.rs                 #   Registry 注册全部原生 Service、Signal 数据源与 4 个 GPUI 原生自定义组件
│           ├── handles/               #   StatusTableHandle / DiffSessionHandle / HistoryGraphHandle / ConflictSessionHandle
│           └── views/                 #   基于 gpui + gpui-component 实现的高刷原生组件
│               ├── native_diff_view.rs
│               ├── native_conflict_view.rs
│               ├── native_commit_graph.rs
│               └── native_log_console.rs
├── nsh-app/                           # [新增] NSH Mixed 模式 TSX 前端工程
│   ├── nsh.toml                       #   NSH 应用元数据、target = "gpui"、ext = ["../ext/gitcrest-nshm"]、Tailwind 配置
│   ├── package.json                   #   仅含 NSH 类型声明与纯 TS 工具链（零 React、零 Monaco、零 Electron）
│   └── src/
│       ├── index.tsx                  #   按窗口角色 (main | diff | conflicts) 挂载根组件
│       ├── theme/                     #   1:1 映射 src/styles/tokens.css 的暗色/亮色设计 Token 与缩放倍率
│       ├── domain/                    #   从 src/features/*/model/ 提炼复用的纯 TS 业务规则与 i18n 词典
│       ├── stores/                    #   细粒度 Signal Stores (shell, catalog, repo-workspace, tasks, workflows, settings)
│       ├── components/                #   基于 nsh/base 封装的通用原子 UI (Button, Dialog, Popover, ContextMenu, Tree, Tabs)
│       └── features/                  #   19 个业务特性模块的 NSH TSX 视图层
├── website/                           # [保持不变] 官网与在线交互 Demo
└── src/                               # [过渡期冻结保留] 仅供 website/demo.tsx 及历史对照测试引用
```

---

## 4. 单进程运行时架构与核心通信协议

### 4.1 进程启动序列与三大系统级安全守卫（`crates/gitcrest-desktop/src/main.rs`）

合并为单一 GUI 二进制后，`main.rs` 的前 20 行决定系统稳定性，必须严格遵守以下顺序：

```rust
#![cfg_attr(all(target_os = "windows", not(debug_assertions)), windows_subsystem = "windows")]

fn main() {
    // [守卫 1] GIT_ASKPASS 子进程自调用极速拦截（必须在创建任何线程、GPUI 窗口、QuickJS VM 之前！）
    // Git 在执行 fetch/push/clone 需要凭据时，会带着 GITCREST_GIT_ASKPASS=1 启动当前二进制并读取 stdout。
    if std::env::var_os("GITCREST_GIT_ASKPASS").as_deref() == Some(std::ffi::OsStr::new("1")) {
        std::process::exit(gitcrest_core::credentials::run_askpass_cli());
    }

    // [守卫 2] 在多线程 Runtime 启动前全局关闭 Git 可选索引锁，避免后台状态读取抢占 .git/index.lock
    // 导致用户并发 Stage / Commit / Cherry-pick 报错 "index.lock: File exists"。
    // 同时 gitcrest-core 内部所有 Command::new("git") 亦显式注入该环境变量与 Windows CREATE_NO_WINDOW。
    unsafe {
        std::env::set_var("GIT_OPTIONAL_LOCKS", "0");
    }

    // [守卫 3] 启动独立有界 Tokio 多线程运行时承载 Git I/O、SQLite 与 Watcher，绝不阻塞 GPUI 120Hz 主渲染循环
    let tokio_rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .thread_name("gitcrest-io")
        .enable_all()
        .build()
        .expect("failed to initialize gitcrest tokio runtime");

    gitcrest_desktop::run_gpui_nsh_app(tokio_rt);
}
```

> [!IMPORTANT]
> **Windows `windows_subsystem = "windows"` 下的 `GIT_ASKPASS` 管道验证**：在 Windows GUI 子系统下，当被父进程 `git.exe` 通过匿名管道捕获 `stdout` 时，`std::io::stdout()` 句柄依然有效（`GetStdHandle(STD_OUTPUT_HANDLE)` 由父进程管道传入），但**严禁调用 `AttachConsole`**（否则会破坏父进程管道重定向）。此路径必须在 Phase 1 打包态下通过真实 HTTPS 凭据拉取集成测试验证。

### 4.2 去 HTTP 后的窗口能力权限隔离（Capability-Scoped Handles）

原架构通过 HTTP Bearer Token（`read_write_token` / `read_only_token` / `conflict_token`）限制不同窗口可调用的 API（见 [`state.rs`](../crates/gitcrest-core/src/state.rs#L33-L35) 与 [`electron/main/index.ts`](../electron/main/index.ts#L68-L80)）。迁入单进程后，绝不降级该安全边界，而是直接升级为 **Rust 编译期+窗口上下文绑定的能力句柄**：

```rust
#[derive(Clone)]
pub enum WindowCapability {
    /// 主窗口：拥有完整读写、配置与仓库管理权限
    MainReadWrite,
    /// 独立 Diff 窗口：仅允许读取指定仓库的 Diff、Blame、语法结构与历史文件，拒绝一切 Git 写操作
    DiffReadOnly { repo_id: String },
    /// 独立冲突解决窗口：仅允许读取/写入指定 { repo_id, task_id } 会话下的冲突文件、预检、标记解决与工作流恢复/中止
    ConflictSession { repo_id: String, task_id: String },
}
```

每个 GPUI 窗口在创建自己的 NSH QuickJS 实例时，向 `ext/gitcrest-nshm` 注入该窗口专属的 `ScopedCoreHandle(Arc<CoreEngine>, WindowCapability)`。任何越权调用在 Rust 入口层直接返回 `PermissionDenied`，无需任何网络栈开销。

### 4.3 进程内零拷贝「视口切片（Viewport Slicing）」协议

彻底消灭跨界传输全量数组的设计。大仓开仓与列表滚动的数据流如下：

```mermaid
sequenceDiagram
  participant User as 用户操作 (120Hz)
  participant TSX as NSH TSX (QuickJS Signals)
  participant NSHM as ext/gitcrest-nshm (Rust 桥)
  participant Core as gitcrest-core (Rust 内存态)

  User->>TSX: 点击打开 50k 文件大仓库
  TSX->>NSHM: openRepo(path) [仅传短字符串]
  NSHM->>Core: 1. 立即返回缓存/HEAD 摘要 (<5ms)
  Core-->>TSX: Signal 更新：主框架与分支名首帧瞬时呈现
  par 后台分级异步加载 (不阻塞 UI 线程)
    Core->>Core: 2. 快速 Status (不含 Ignored)
    Core->>Core: 3. 单次 for-each-ref + SQLite 活跃度 (跳过全量远端 Reflog)
  end
  Core-->>NSHM: 写入 Arc<StatusTable> (15,000 条留存 Rust)
  NSHM-->>TSX: 仅通知 statusRevision Signal (整数 + 计数摘要 <128B)
  TSX->>NSHM: VirtualList 请求可视区 rows[0..45]
  NSHM-->>TSX: 仅返回当前屏幕 45 行轻量元数据 (<4 KB)
```

以 **变更文件树（Status）** 为例，`ext/gitcrest-nshm` 暴露如下强类型接口：

```typescript
// nsh-app 自动生成的强类型 nshm 接口示意 (.nsh/types/gitcrest-nshm.d.ts)
export interface RepoStatusSummary {
  revision: number;
  repoId: string;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  conflictedCount: number;
  ignoredLoaded: boolean;
  totalVisibleRows: number; // Rust 侧根据当前目录折叠状态与搜索词计算后的扁平可见行数
}

export interface VirtualTreeRow {
  rowKey: string;
  kind: "group" | "folder" | "file";
  depth: number;
  expanded?: boolean;
  path: string;
  displayName: string;
  changeCode?: "M" | "A" | "D" | "R" | "C" | "T" | "?" | "!" | "U";
  stagedState: "none" | "partial" | "all";
  selectedForCommit: "none" | "partial" | "all";
}

export declare class WorkspaceNativeStore {
  // 细粒度原生信号推送：Rust 侧状态更新后只推送轻量整数 revision 与计数摘要 (< 128 Bytes)
  onStatusSummaryChanged(repoId: string, cb: (summary: RepoStatusSummary) => void): () => void;

  // 目录折叠、搜索过滤、勾选翻转全部在 Rust 内存态 O(1) / O(N) 原地完成，0 磁盘写入、0 Git 调用
  toggleDirectoryExpanded(repoId: string, group: string, dirPath: string): RepoStatusSummary;
  setFileFilter(repoId: string, query: string): RepoStatusSummary;
  toggleCommitSelection(repoId: string, targetPath: string, isDirectory: boolean): SelectionSummary;

  // NSH VirtualList 滚动时仅拉取当前可视区 [startIndex, startIndex + count]（通常仅 40~60 行）
  readVisibleStatusRows(repoId: string, startIndex: number, count: number): VirtualTreeRow[];

  // 单一任务原子提交（内置 V3.0 P0 SelectionCommitIntent 保护真实 index 未选内容）
  submitSelectionCommit(repoId: string, req: SelectionCommitRequest): Promise<AcceptedTask>;
}
```

---

## 5. 四大重型自定义视图深度设计（`nsh-platform-gpui` + `gpui-component`）

通过 `#[native_module]` 的 `registry.component::<T>()` 将以下 4 个纯 Rust GPUI 视图注册为可在 NSH TSX 中直接排版的原生标签：

### 5.1 `<NativeDiffView />` —— 替代 `SplitDiff` + `VirtualDiffRows` + `MonacoFileDiff`

- **TSX 调用签名**：
  ```tsx
  <NativeDiffView
    class="flex-1 min-h-0"
    sessionId={activeDiffSessionId()}
    layout={sideBySide() ? "split" : "unified"}
    mode={fullFileMode() ? "fullFile" : "hunks"}
    ignoreWhitespace={ignoreWhitespace()}
    collapseUnchanged={collapseUnchanged()}
    interactiveStaging={canStageLines()}
    highlightedStructureId={activeStructureId()}
    onDiffPositionChange={(pos) => diffPosition.set(pos)}
    onSelectionChange={(hint) => selectionHint.set(hint)}
  />
  ```
- **Rust 内部实现（`ext/gitcrest-nshm/src/views/native_diff_view.rs`）**：
  1. **零拷贝数据源**：`sessionId` 指向 `CoreEngine` 内存中的 `Arc<DiffSession>`，内含 `ropey::Rope`（旧文件/新文件）与预解析 Hunk 行索引表。
  2. **双模式合一渲染**：
     - `hunks` 模式：使用 `gpui-component` 的固定行高（或开启软换行时的前缀和高度缓存）`VirtualList`，直接在 GPU 批处理绘制双栏行号、背景增删色带、行/Hunk 级复选框（用于局部 Stage 或加入本次 `SelectionCommitIntent`）以及 Blame 悬浮胶囊。
     - `fullFile` 模式：直接基于左右双 `Rope` 视图同步垂直滚动轴，折叠未修改区间（`collapseUnchanged`）映射为虚拟折叠占位行，彻底消灭 Monaco `3MB+` 加载与多 Hunk 多编辑器实例内存暴涨问题。
  3. **行内字符级 Diff 与原生 Tree-sitter 着色叠加**：
     - `crates/gitcrest-syntax` 在 Rust 后台线程对 `Rope` 执行原生 `tree-sitter` 语法高亮，并与字符级 Myers/LCS Inline Diff（沿用 `MAX_LCS_CELLS = 300_000` 安全上限与有界字节 LRU）合并为 GPUI `StyledText` 高亮区间，滚动帧耗时稳定 `< 1.5ms`（`120fps` 预算为 `8.33ms`）。

### 5.2 `<NativeConflictView />` —— 替代 3 实例同步 `ConflictEditor`

- **TSX 调用签名**：
  ```tsx
  <NativeConflictView
    class="flex-1 min-h-0"
    repoId={repoId}
    taskId={taskId}
    path={selectedConflictPath()}
    activeBlockIndex={activeBlock()}
    ignoredSides={ignoredSides()}
    onDirtyStateChange={(state) => editorState.set(state)}
    onBlockCountChange={(count) => totalBlocks.set(count)}
  />
  ```
- **Rust 内部实现（`ext/gitcrest-nshm/src/views/native_conflict_view.rs`）**：
  1. **三栏 `gpui-component` Editor 协同**：
     - 左栏（Ours / Local，只读 `InputState` / CodeEditor）、中栏（Merged Result，可编辑 `Rope` CodeEditor，完整支持中英文输入法 IME 光标定位、多光标/选区复制、独立 Undo/Redo 栈）、右栏（Theirs / Incoming，只读 CodeEditor）。
  2. **双 Gutter 贝塞尔映射带与块级操作**：
     - 在左-中、中-右之间各置一条 `36px` GPUI Canvas Gutter，实时根据三栏滚动偏移绘制冲突块半透明色带连接线，并在每个冲突块起始锚点渲染原生交互按钮（`»` 采纳左侧、`«` 采纳右侧、Smart Merge 智能合并、`×` 忽略该侧）。
     - 程序化点击采纳按钮时，与手动键入走**同一个编辑器 Edit Transaction 栈**，因此用户点击「采纳左侧」后按 `Ctrl/Cmd+Z` 可精确单步撤销。
  3. **字节级行尾（`CRLF` / `LF` 混合）与文件末尾换行保真**：
     - 将现有 `src/features/workflows/model/{editor-line-endings,conflict-blocks,merge3,smart-merge,conflict-review}.ts` 的算法语义 1:1 固化到 Rust `ConflictBuffer` 中并移植全部单元测试：编辑器内部以 `\n` 运算，写回磁盘前按原始行尾签名表精确还原每行 `CRLF`/`LF` 及原始 EOF 换行状态，杜绝 Windows 下解完冲突保存后整文件行尾被污染。

### 5.3 `<NativeCommitGraph />` —— 替代 DOM + SVG `CommitGraph`

- **Rust 增量泳道布局引擎（`crates/gitcrest-core/src/layout/commit_graph_layout.rs`）**：
  - 将原 [`commit-graph-layout.ts`](../src/features/history/model/commit-graph-layout.ts)（426 行）迁入 Rust，支持**分页增量 Append**（维护跨页 `pending_parent_edges`，追加新页时仅修补跨页边而不重算前序十万行；当分支筛选或 refs 变化时在 Rust 侧全量重建，10 万节点耗时 `< 3ms`）。
  - **测试 Oracle 硬约束**：在迁移测试中以原 TS 算法输出快照作为黄金基准（Golden Oracle），逐行校验 `lane`、色彩索引、`edges` 与 `text_lane` 完全一致。
- **GPU 原生绘制**：
  - 每行左侧泳道区使用 GPUI `paint_quad` / `PathBuilder` 直接在 GPU 绘制抗锯齿圆点（Merge 提交双环点、HEAD 实心高亮环）与平滑三次贝塞尔分叉线，右侧渲染提交摘要、Ref 胶囊徽标（当前分支、本地分支、远端跟踪分支、Tag 折叠计数）、作者与相对时间；右键直接触发定位精准的 NSH `ContextMenu`（复用全部 P0–P2 历史提交动作策略）。

### 5.4 `crates/gitcrest-syntax` —— 原生 Rust Tree-sitter 语义结构引擎

- 移除 `@willbooster/web-tree-sitter` 及 9 个 WASM 语言包依赖，直接在 Rust 链接原生 `tree-sitter` 与 `tree-sitter-{rust,typescript,javascript,go,python,java,c-sharp,css,json}`，加上内置 Markdown 标题层级提取器。
- 将 `src/features/languages/model/{code-structure,structure-common,structure-rules,markdown-structure}.ts` 及 [`code-review-analysis.ts`](../src/features/diff/model/code-review-analysis.ts) 迁入 `crates/gitcrest-syntax`，在后台线程池直接解析变更前后全文并输出 `Vec<ReviewStructure>`（函数/类/接口/方法级新增、修改、签名变更、移动），供右侧 `<StructureOutline />` 瞬时展示、点击跳转及按语法结构一键部分暂存/提交。
- **第三方语言插件兼容**：保留用户数据目录下的 `language-plugins` 扫描能力（支持加载用户放置的动态 grammar 库，或在启用 `wasmtime` 轻量特性时兼容已有 `.wasm` grammar 文件）。

---

## 6. NSH TSX 状态层与界面架构设计（彻底终结全树重渲染）

### 6.1 六大独立 Signal Store 拓扑（替代原 `App.tsx` 7 层串联 Hook）

在 `nsh-app/src/stores/` 下建立互不干扰的细粒度反应式 Store，杜绝顶层大对象拼装：

```mermaid
flowchart TD
  EXT["ext/gitcrest-nshm (Rust 原生事件与切片句柄)"]
  S1["shellStore (当前页面 welcome/workspace、主题、缩放、窗口尺寸类、命令面板开关)"]
  S2["catalogStore (最近仓库列表、打开的标签页 ID 列表、activeRepoId Signal)"]
  S3["RepoScopeMap: Map<repoId, RepoWorkspaceStore> (每个打开仓库独立隔离的信号作用域)"]
  S4["taskCenterStore (活动任务计数、队列状态、任务中心抽屉开关)"]
  S5["dialogStore (按 repoId 强绑定的 Workflow/Branch/Push/Pull/Stash/Settings 模态框状态)"]

  EXT --> S2
  EXT --> S3
  EXT --> S4
  S2 -->|"activeRepoId() 切换仅切换指针"| S3
```

每个 `RepoWorkspaceStore` 内部全部采用独立 `signal`：
- `mode = signal<"changes" | "history">("changes")`
- `statusSummary = signal<RepoStatusSummary>(...)`
- `commitSummary = signal("")` / `commitDescription = signal("")` / `amend = signal(false)`
- `canCommit = computed(() => ...)` —— **纯本地信号派生（`< 0.05ms`）**：仅依赖本地 `selectedCount() > 0 || (amend() && allowMessageOnly)`、`commitSummary().trim().length > 0`、`!hasBlockingWriteTask()`，**绝不等待任何后端 Stage 请求**。
- **单视图按需挂载原则**：
  在工作区主容器中，当 `mode() === "changes"` 时**仅挂载 `<ChangesWorkbench store={repoStore} />`**；当 `mode() === "history"` 时**仅挂载 `<HistoryWorkbench store={repoStore} />`**。未激活视图的滚动位置与选中项保存在轻量 `RepoWorkspaceStore` 字段中，由于底层数据已在 Rust `Arc` 缓存中，切回时 `< 4ms` 原地恢复，同时将主界面常驻节点数与后台无效响应式监听直接砍半。

### 6.2 设计系统与视觉体验继承（对齐 `DESIGN.md` & `src/styles/tokens.css`）

- 完整保留现有暗色/亮色主题循环（`THEME_CYCLE`）、语义化色彩变量（表面层级、柔和高亮焦点态、Diff 红绿对比度、泳道调色板）、Geist / 等宽代码字体栈与面板拖拽宽度持久化（`sidebarWidth`, `detailsWidth`, `commitFilesWidth`, `historyGraphHeight`）。
- 分栏拖拽分割线（Splitter）直接基于 `gpui-component` `Resizable` 原生布局驱动，拖拽过程 `120Hz` 零滞后实时重排（不再像内嵌 Monaco 那样因 `ResizeObserver` 节流出现白边或抖动）。

---

## 7. 原 Electron 系统桥接能力（`window.gitcrest` 26 项接口）1:1 迁移对照表

盘点 [`electron/preload/index.ts`](../electron/preload/index.ts) 与 [`electron/main/index.ts`](../electron/main/index.ts) 的全部宿主能力，在 `crates/gitcrest-desktop` + `ext/gitcrest-nshm` 中逐项对齐：

| 原 `window.gitcrest` 能力域 | 具体接口 | NSH + GPUI 落地实现方案 | 安全与体验约束 |
| :--- | :--- | :--- | :--- |
| **无边框窗口与标题栏** | `windowControls.{minimize, toggleMaximize, close, isMaximized, subscribeToMaximized}` | GPUI `WindowOptions`（Windows/Linux 自绘无边框标题栏 + 原生窗口吸附/阴影；macOS 原生 `TitlebarOptions::traffic_lights` 红绿灯定位） | 保持 Windows Aero Snap 贴边分屏与双击标题栏最大化语义。 |
| **多窗口管理与回跳** | `openDiffWindow`, `subscribeToDiffWindowRequests`, `openConflictWindow`, `returnToTaskCenter`, `subscribeToTaskCenterRequests`, `acknowledgeTaskCenter` | `crates/gitcrest-desktop/src/windows.rs` 统一管理窗口表：同 `repoId` 复用单一 `DiffWindow` 并推送新 Tab Signal；冲突窗口点击返回任务中心直接聚焦主窗口并触发对应 `taskId` 高亮。 | 严格绑定 `WindowCapability` 枚举；同进程创建第二个 GPUI 窗口耗时 `< 15ms`（原 Electron 新建窗口耗内存 `~100 MiB` 且需数百 ms）。 |
| **文件/目录原生对话框** | `chooseRepository`, `chooseCloneParent`, `saveTextFile`（导出 Patch） | Rust `rfd::AsyncFileDialog`（绑定父窗口句柄模态弹出） | 导出补丁写盘使用原子写入，路径仅由用户在原生保存框确认后授权。 |
| **文件夹拖放打开** | `getPathForFile` | GPUI 原生外部文件拖放事件 `ExternalPaths` 直接提取本地磁盘路径并交由 `useFolderDrop` 对应 Store 校验打开 | 仅接受本地有效目录/工作树路径。 |
| **外置编辑器与终端** | `getExternalTools`, `setExternalEditor`, `openInEditor`, `openInTerminal`, `showItemInFolder`, `openExternalUrl` | 将 [`electron/main/external-tools.ts`](../electron/main/external-tools.ts) 的编辑器自动探测（VS Code / Cursor / Zed / JetBrains / Sublime / Vim 等）与终端启动逻辑 1:1 迁入 `system_bridge.rs` | 严格保留 `resolveInsideRepository` 路径穿越校验、`validateCustomProgram` 校验，且 `openExternalUrl` 仅放行 `http:` 与 `https:` 协议。 |
| **系统通知与电源感知** | `showNotification`, `subscribeToNotificationClicks` + `powerMonitor` | 跨平台系统通知 crate（`notify-rust` / Windows Toast / macOS UserNotifications）支持点击回跳 `taskId`；系统休眠唤醒后自动触发活跃仓库轻量 Watcher 对账 | 取消独立进程时代的 `CoreHealthMonitor` 轮询探针与 `restartCore` 按钮（单进程内 Core 永不掉线，保留后台任务诊断日志查看器）。 |
| **界面缩放** | `setZoomFactor` (`0.5..=2.0`) | GPUI 窗口级 `rem` / UI 缩放比例动态绑定（快捷键 `Ctrl/Cmd + = / - / 0`） | 严格限制 `[0.5, 2.0]` 区间并持久化。 |
| **语言插件目录** | `listLanguagePlugins`, `readLanguagePluginGrammar`, `openLanguagePluginFolder` | `crates/gitcrest-syntax/src/registry.rs` 直接在 Rust 侧扫描与加载插件目录，不再把二进制字节搬运到前端 JS | 校验插件元数据清单与目录边界。 |
| **自动更新与签名校验** | `getUpdateStatus`, `checkForUpdates`, `installUpdate`, `subscribeToUpdateStatus` | `crates/gitcrest-desktop/src/updater.rs`：基于 `reqwest`（已有依赖）+ `ed25519-dalek` + `sha2` 校验发布清单签名，支持后台下载并在优雅关闭所有活跃 Git 写锁后拉起安装包 | 完整对齐现有 `update-config-policy.mjs` 与 `update-manifest-signature-policy.mjs` 的防篡改安全策略。 |

---

## 8. 全量 19 个业务特性模块迁移盘点表

确保 `v0.1.13` 现有产品功能（包括近期上线的 History P0–P2 提交动作、选择性 Stash、Hook 运行日志控制台等）**零遗漏对齐**：

| 领域模块 | 现有前端规模 | 纯 TS 可直接复用部分 (`nsh-app/src/domain/`) | UI 迁移方式 (`nsh-app/src/features/` 或 `nshm`) |
| :--- | :--- | :--- | :--- |
| **1. `repositories`** | 19 文件 | 仓库显示名、错误分类、面板布局偏好规则 | NSH TSX：多仓标签栏、失效仓库恢复引导面板 (`RepositoryRecoveryPanel`)、移除确认框 |
| **2. `changes`** | 5 文件 | 状态摘要统计、暂存通知文案逻辑 | Rust `StatusTableHandle` 树折叠/过滤 + NSH TSX `CommitPanel` + `IgnoreRuleDialog` |
| **3. `commits`** | 10 文件 | `commit-message.ts`、`sensitive-staged-paths.ts`、选择模型规则 | NSH TSX `CommitWorkbench` + `CommitMessageAssistant`（AI 辅助仅在主动点击时触发）+ Core 单任务 `SelectionCommitIntent` |
| **4. `diff`** | 31 文件 | `lfs-pointer.ts`、视图偏好模型 | **`<NativeDiffView />` (GPUI Rust)** + NSH TSX 工具栏、`StructureOutline`、`ImageDiff`、`DiffWindow` 多标签外壳 |
| **5. `history`** | 19 文件 | `commit-action-context.ts`、`commit-action-policy.ts`、日期格式化 | **`<NativeCommitGraph />` (GPUI Rust)** + NSH TSX `CommitInspector`、`CommitDetails`、`CommitChanges`、`CommitActionsMenu`、`ReflogDialog`、`TagActionsDialog` |
| **6. `branches`** | 22 文件 | `worktree-path.ts`、分支活跃度排序规则 | NSH TSX `BranchesSidebar`（大列表使用 NSH `VirtualList`）、`BranchSwitcherDialog`、自动 Shelve 切分支流、`WorktreeSwitcher` 及新建/移除 Worktree 对话框、批量 Ref 删除 |
| **7. `remotes`** | 13 文件 | `push-target.ts`、`remote-action-availability.ts`、后台 Fetch 周期策略 | NSH TSX `PullDialog`、`PushDialog`、`PushTargetDialog`、`RemoteManager` + 后台定时 Fetch 调度器 |
| **8. `workflows`** | 24 文件 | 交互式 Rebase 预设构造、主线父提交选择策略 | **`<NativeConflictView />` (GPUI Rust)** + NSH TSX `WorkflowDialog`（Merge / Cherry-pick / Revert 含 Merge Commit Mainline 选择）、`InteractiveRebaseDialog`（Reword/Edit/Squash/Fixup/Drop）、`ResetDialog`、`UndoLastCommit` |
| **9. `operations`** | 9 文件 | 持久化操作恢复提示模型 | NSH TSX `OperationRecoveryList`、`OperationFlowSettings`（完整对接 Core 0020–0023 SQLite 持久化恢复编排） |
| **10. `shelves` & `stash`** | 5+ 文件 | 选择性 Stash 参数校验 | NSH TSX `ShelfCenter`、`StashList`、`CreateStashDialog`（含未跟踪/仅已选路径 Stash） |
| **11. `pipelines`** | 11 文件 | `rule-form.ts` 触发规则校验 | NSH TSX `AutomationsSection`、`PipelineRuleEditor`、`InPlacePipelineBanner` + **`<NativeLogConsole />`** |
| **12. `tasks`** | 15 文件 | 任务终态刷新规划逻辑 | NSH TSX 任务中心抽屉 + **`<NativeLogConsole />`**（流式虚拟化 Hook / Git 命令日志控制台） |
| **13. `compare`** | 2 文件 | 比较参数规范化 | NSH TSX `CompareDialog`（分支/提交/工作树任意比对） |
| **14. `cloning`** | 3 文件 | URL 解析与目标目录推导 | NSH TSX `CloneDialog` |
| **15. `accounts` & `credentials`** | 5 文件 | 托管平台账号映射逻辑 | NSH TSX `AccountsSection`、`HostCredentials`、`CredentialEditor`（直连 Core Keyring） |
| **16. `identity`** | 4 文件 | Git 身份与签名表单校验 | NSH TSX `GitIdentityEditor`、`SigningSettings`（GPG / SSH 提交签名） |
| **17. `languages`** | 9 文件 | 结构查询已迁入 `crates/gitcrest-syntax` | NSH TSX `LanguagesSection`（展示内置与第三方语言插件状态） |
| **18. `settings` & `shortcuts`** | 18 文件 | 快捷键冲突检测、跨平台修饰键格式化 (`ariaShortcut`/`displayShortcut`) | NSH TSX `SettingsPage`、`CommandPalette`（模糊搜索 `palette-search.ts` 原样复用） |
| **19. `shared/i18n` & `notices`** | 多文件 | 中英双语词典、`api-errors.ts` 错误翻译、Toast 通知队列 | 100% 原样复用到 `nsh-app/src/domain/i18n/` |

---

## 9. 分阶段实施路线图（Phase 0 → Phase 5）与交付门禁

每个阶段独立成闭环、可编译、可验证，绝不出现长时间无法运行的半成品状态。

```mermaid
flowchart LR
  P0["Phase 0: Core 库化与大仓 I/O 根治"] --> P1["Phase 1: GPUI+NSH 宿主与三大重组件原型"]
  P1 --> P2["Phase 2: nshm 零拷贝句柄与 Signal 状态层"]
  P2 --> P3["Phase 3: 主工作区迁移 (Welcome/Changes/History)"]
  P3 --> P4["Phase 4: 三栏冲突器、高级工作流与设置全对齐"]
  P4 --> P5["Phase 5: 三端安装包、签名更新器与退役 Electron"]
```

### Phase 0：`gitcrest-core` 进程内门面拆分 + 大仓 I/O 手术 + 原生语法 crate（预计 5–7 天）
1. **建立根 `Cargo.toml` Workspace**，保留 `crates/gitcrest-core` 全部现有单元测试与集成测试绿灯。
2. **新增 `crates/gitcrest-core/src/engine.rs`**：将原本耦合在 Axum Handler 中的调用提炼为纯 Rust 异步方法（`CoreEngine`），`api/router.rs` 退化为薄 HTTP 转发层（保证现有 `pnpm test:e2e` 在过渡期仍能跑通）。
3. **修复 B-01 ~ B-04 大仓瓶颈**：
   - `status_snapshot.rs`：剥离首屏 `include_ignored(true)`，提供按需 `read_ignored_status`；修复单文件 `Added/Untracked` 触发全仓重扫 Bug；大脏树阈值降级保护；
   - `refs.rs`：砍掉开仓全量分支逐个读磁盘 `reflog`，采用单次 `for-each-ref` + SQLite `branch_activity` 两阶段加载；
   - `watcher.rs`：顶层 `.gitignore` 重型忽略目录剪枝、消除开仓 `2s` 内 `watcherAttached` 二次全量重刷、补齐所有 `Command::new("git")` 的 `CREATE_NO_WINDOW` 与 `GIT_OPTIONAL_LOCKS=0`。
4. **实现 `crates/gitcrest-core/src/features/commits` 的 `SelectionCommitIntent` 单任务选择性提交**（通过隔离临时 Index 提交路径与 A/B/C/D 真仓保护测试）。
5. **创建 `crates/gitcrest-syntax`**：完成原生 Rust Tree-sitter 9 语言高亮器与 `ReviewStructure` AST 结构化 Diff 提取，附与原 TS 版本的等价性单测。
- **Phase 0 门禁**：`cargo test --workspace` 全绿；50,000 文件 + 2,000 分支模拟大仓下 `CoreEngine` 开仓首快照（Status + Branches + HEAD）耗时 **P95 `< 80ms`**；`pnpm website:check` 绿灯。

### Phase 1：`crates/gitcrest-desktop` + `nsh-app` 脚手架与重型原生组件基准验证（预计 7–10 天）
1. **搭建 `crates/gitcrest-desktop` 与 `ext/gitcrest-nshm` + `nsh-app/`**：
   - 打通 `nsh-platform-gpui` 渲染窗口、无边框自定义标题栏/macOS 红绿灯、暗/亮色主题 Token、`GITCREST_GIT_ASKPASS=1` 首行拦截。
2. **率先攻克三大 `gpui-component` 原生自定义视图并做真机压测**：
   - 完成 `<NativeDiffView />`（10k/50k 行双栏/单栏切换、语法高亮、行内 Diff、行勾选）；
   - 完成 `<NativeCommitGraph />`（Rust 增量泳道布局 + 100k 提交 GPU 贝塞尔曲线滚动，通过原 TS 布局算法 Golden Oracle 测试）；
   - 完成 `<NativeConflictView />` 核心三栏 `Rope` 同步滚动、IME 输入、合并箭头与 `CRLF/LF` 保真写回原型。
- **Phase 1 门禁（体感一票否决门禁）**：在主力开发机上直接用 `gitcrest-desktop` 打开真实大项目，实测：
  - 冷启动窗口可交互 **`< 250ms`**；
  - 拖拽分栏分割线、快速连点切换大文件 Diff、滚动 100k 提交图全程稳定 **满帧（`60 / 120 / 144 fps`）零掉帧**；
  - 空载/加载 Private Working Set **`< 50 / 120 MiB`**。

### Phase 2：`ext/gitcrest-nshm` 全量句柄桥接与 NSH Signal 状态层（预计 5–7 天）
1. 封装完整的 `ScopedCoreHandle`（`MainReadWrite` / `DiffReadOnly` / `ConflictSession`）与 `EventBus` → NSH Signal 实时桥接（按 `repoId` 细粒度分发，不再触发全局 `listTasks` 风暴）。
2. 在 `nsh-app/src/domain/` 中接入复用的纯 TS 领域模块（`i18n`、快捷键映射、`palette-commands`、`commit-action-policy` 等），建立 §6.1 的六大 Signal Store。
3. 构建基于 `nsh/base` 的基础 UI 组件库（`Dialog`, `ContextMenu`, `Popover`, `SearchableSelect`, `MenuButton`, `Toast`, `WindowControls`, `ShortcutRecorder`）。

### Phase 3：核心高频工作区（Welcome + Titlebar + Changes + History）完整迁移（预计 12–15 天）
1. 完成 `WelcomePage`、`AppTitlebar`（多仓库 Tab 切换/关闭/拖拽打开）、`CommandPalette` 与全局快捷键系统。
2. 完成 `ChangesWorkbench`：Rust 视口切片虚拟文件树（零延迟勾选、分组全选、目录折叠、右键菜单 Stage/Discard/Ignore/Shelve/Reveal）、`CommitWorkbench`（含 AI 提交摘要助手、Amend、Sign-off、Commit & Push 变体）、`<NativeDiffView />` 集成、`StructureOutline`、`ImageDiff` 及独立可复用的 `DiffWindow`。
3. 完成 `HistoryWorkbench`：`BranchesSidebar`（本地/远端/收藏/Worktree 切换与管理）、`<NativeCommitGraph />`、历史全文/路径/作者搜索（对接 SQLite FTS 增量索引）、`CommitInspector` 及完整右键菜单动作（含 `Create Patch`、`Reflog`、`Submodules`、`Compare`）。

### Phase 4：三栏冲突解决窗口、工作流对话框、Shelves/Stash、Pipelines 与设置中心（预计 10–12 天）
1. 完成独立 `ConflictWindow`（对接 `<NativeConflictView />`、`ConflictSuggestionPanel`、未保存切换提醒、二进制冲突选择、一键解决并继续 Rebase/Merge/Cherry-pick/Revert、回跳任务中心）。
2. 完成 `WorkflowDialog`（含 Merge Commit 主线父提交选择）、`InteractiveRebaseDialog`、`ResetDialog`、`OperationRecoveryList`（持久化操作崩溃恢复）、`PullDialog` / `PushDialog` / `RemoteManager` / `CloneDialog`。
3. 完成 `ShelfCenter`、`StashList`、`CreateStashDialog`、`AutomationsSection`（Hook/Pipeline 规则与 `<NativeLogConsole />` 实时终端日志）及 `SettingsPage` 全部分区（外观、快捷键、Git 身份与签名、托管账号与凭据、外置工具、语言插件、自动更新）。

### Phase 5：三端原生打包、无缝升级迁移与退役 Electron（预计 5 天）
1. **平滑覆盖安装兼容**：
   - Windows 继续生成 NSIS 安装包（复用 [`build/installer.nsh`](../build/installer.nsh)、相同的 `appId: com.lewis.gitcrest` 与 `%APPDATA%/GitCrest` SQLite 数据库存储路径），老用户从 Electron 版 `v0.1.13` 升级到 NSH 版 `v0.2.0` 时自动清理旧 `resources/app.asar` 并无损保留全部已打开仓库、收藏分支、凭据、Shelves 与 Pipeline 规则；
   - macOS 产出签名 & 公证 `.dmg` / `.zip`；Linux 产出 `.AppImage` + Ed25519 签名更新清单。
2. 更新 CI 工作流（GitHub Actions 三平台构建、Rust 全量测试、NSH 桌面端冒烟测试与 `pnpm website:check` 回归）。
3. 移除 `electron/`、`electron-vite`、`electron-builder`、`electron-updater`、`monaco-editor`、`@monaco-editor/react`、`@willbooster/web-tree-sitter` 及各语言 WASM npm 依赖。

---

## 10. 最终性能与正确性发布门禁（Acceptance Gates）

| 验收项 | 量化硬门禁（Release 构建实测） | 验证方式 |
| :--- | :--- | :--- |
| **冷启动时间** | P50 `≤ 180ms`，P95 `≤ 280ms`（较 Electron `1.47s` 提速 **5x+**） | 20 次独立冷启动进程计时（启动至首帧可交互） |
| **50k 文件 / 2k 分支大仓开仓首屏** | P50 `≤ 70ms`，P95 `≤ 120ms`，UI 主线程零帧卡顿 | 大型真实仓库/合成大仓基准脚本 20 轮测试 |
| **文件勾选与提交按钮响应** | 单文件/目录批量勾选到下一呈现帧 P95 `≤ 16ms`（120Hz 下目标 `≤ 8.3ms`），Git/磁盘/SQLite 副作用为 **0** | 10,000 变更文件压力集连续 50 次勾选采样 |
| **10,000 行 Diff 首屏与滚动** | 打开文件至语法着色首帧 P95 `≤ 25ms`；连续滚动合成帧率 P5 `≥ 97%` 显示器物理刷新率（60/120/144Hz） | GPUI 帧时间采样器（Frame Time Histogram） |
| **100,000 提交历史图滚动** | 增量分页无卡顿，连续滚动帧耗时 P99 `≤ 8.3ms`；泳道布局与原算法 100% 一致 | Golden Layout Oracle 单测 + 30 秒高速滚动采样 |
| **内存预算（Windows Private WS）** | 空闲 P95 `≤ 55 MiB`；打开大仓 + 10k Diff + 100k History 加载态 P95 `≤ 140 MiB`；开关 20 仓库 50 轮无单调增长 | 无 Trace 纯内存模式进程采样 |
| **安装包体积** | Windows NSIS / macOS DMG P95 `≤ 20 MiB`（较 `89 MiB` 缩减 **78%+**） | CI 打包产物校验 |
| **Git 写入与数据安全** | 选择性提交未选 Staged/Worktree 字节 100% 保护；三栏冲突混合 `CRLF/LF` 字节 100% 保真；Hooks/GPG 签名/异常恢复测试全过 | `cargo test --workspace` 真仓集成测试矩阵 |
| **官网在线演示兼容性** | `pnpm website:check && pnpm website:build && pnpm website:smoke` 100% 通过 | CI 独立 Job 门禁 |
