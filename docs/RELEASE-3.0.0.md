# yingliu-video-studio 3.0.0

## 中文

3.0.0 将分镜画布升级为可扩展的插件式无限画布内核，并推出**现代液态玻璃**与**经典工作台**双前端界面体系，同时开放智能体空间画布工具与对话内基础制作模式确认。

- **插件式无限画布与六大内置节点包**：采用 `CanvasDocumentV1` 内核、空间索引、小地图、多选对齐、分组与子图封装、布局与内容保存解耦（拖动节点不触发预览重建）及 `⌘K` 命令面板。内置分镜与成片、媒体资产、AI 生成、代码与 3D、审片与质检、空间协作六组节点包。
- **插件 SDK 与智能体协同**：公开 `CanvasPluginSDK`（详见 [画布插件 SDK 文档](CANVAS-PLUGIN-SDK.md)），支持外部注册自定义节点、工具与命令。新增 `canvas.inspect`、`canvas.mutate`、`canvas.layout` RPC、`video_canvas` 会话工具与画布实时 `activeAgents` 在线状态指示。
- **双前端界面（现代 / 经典）**：默认启用**现代液态玻璃**界面（宽屏浮岛布局、光学磨砂材质、内联微磨砂噪点与慢速光影微粒动效），同时保留**经典工作台**布局。提供首页顶栏分段开关、舞台工具栏快捷按钮、`•••` 更多菜单及 `⌘K` 命令面板四个切换入口，跨主窗口与右侧边栏实时同步，并完整适配宽屏、分栏及窄栏。
- **对话模式确认与任务恢复加固**：支持在 DSH 会话中确认基础制作模式（代码动画或模型视频；混合、生图与导入未知视频仍须在工作台确认）。加固画布 AI 生成卡片的任务回执恢复与去重保护，避免重复计费提交。

### 安装与验收范围

在 DSH Desktop 的 **插件管理 → 添加插件** 中输入 `yingliu-video-studio@3.0.0`，或填写本机 `yingliu-video-studio-3.0.0.tgz` 的绝对路径。项目 schema 仍为 v3，向后兼容读取 v1/v2/v3 工程。打开旧工程前，可备份工程目录及其 `.studio/` 历史。[宿主兼容说明](COMPATIBILITY.md) · [画布插件 SDK](CANVAS-PLUGIN-SDK.md)

验收覆盖全量 `npm run verify:compat`（类型检查、单元与 Playwright 交互测试、双构建及宿主兼容性策略）、多分辨率与明暗双主题视觉截图审查、跨主/右栏风格切换同步与 `canvas.inspect`/`mutate`/`layout` 空间工具测试。外部模型协议与上传授权使用模拟服务验证。

## English

3.0.0 upgrades the storyboard graph into an extensible plugin-based infinite canvas kernel, introduces dual **Modern Spatial Liquid Glass** and **Classic Workbench** frontends, and adds agent spatial canvas tools plus in-conversation base production mode confirmation.

- **Plugin-based infinite canvas and six built-in node packs.** Built on `CanvasDocumentV1` with a spatial index, minimap, multi-select alignment, framing and subgraph packing, layout-only saves (spatial drags never rebuild the live preview), and a `⌘K` command palette. Ships with six built-in packs: Storyboard & Output, Media Assets, AI Generation, Code & 3D, Review & QA, and Spatial Collaboration.
- **Plugin SDK and agent collaboration.** Publishes `CanvasPluginSDK` (see [Canvas Plugin SDK](CANVAS-PLUGIN-SDK.md)) for registering custom node types, tools, and commands. Adds `canvas.inspect`, `canvas.mutate`, and `canvas.layout` RPCs, the `video_canvas` session tool, and live `activeAgents` canvas presence.
- **Dual frontend UI (Modern / Classic).** Defaults to the **Modern Spatial Liquid Glass** frontend (wide floating glass islands, optical frosting, micro-frost SVG grain, and ambient bit-particle motion) while keeping the **Classic** docked workbench layout. Switch seamlessly via four entries — Home top-bar pill, Stage toolbar chip, `•••` More menu, and `⌘K` command palette — synced live across main and right-sidebar surfaces in wide, split, and narrow layouts.
- **Conversation mode confirmation and media recovery hardening.** Allows DSH conversations to confirm the base production mode (code animation or model video; hybrid scope, generated images, and imported videos still require the workbench). Hardens canvas AI task receipt lookup and recovery to prevent duplicate paid submissions.

### Installation and acceptance scope

In DSH Desktop, open **Plugin management → Add plugin** and enter `yingliu-video-studio@3.0.0` or the absolute path to a local `yingliu-video-studio-3.0.0.tgz`. The project schema remains v3 and reads v1/v2/v3 projects. Before opening an older project, you can back up its folder along with the `.studio/` history. [Host compatibility](COMPATIBILITY.md) · [Canvas Plugin SDK](CANVAS-PLUGIN-SDK.md)

Acceptance covers the full `npm run verify:compat` gate (typecheck, unit and Playwright interaction tests, dual build, and host compatibility policy), dark/light multi-viewport visual reviews, live cross-surface style switching, and `canvas.inspect`/`mutate`/`layout` spatial tool tests. External model protocols and upload consent were tested against fixture services.
