<div align="center">

<h1>映流 · yingliu-video-studio</h1>

<p><strong>让 AI 视频告别整段抽盲盒——在 DSH 对话里排分镜，在无限画布里逐镜精修源码与视频，100% 本地导出 MP4。</strong></p>

<p>
  <a href="https://github.com/lakeofsky347/yingliu-video-studio/releases"><img src="https://img.shields.io/github/v/release/lakeofsky347/yingliu-video-studio?style=flat-square" alt="Release" /></a>
  <a href="https://github.com/lakeofsky347/yingliu-video-studio/actions/workflows/platform-checks.yml"><img src="https://img.shields.io/github/actions/workflow/status/lakeofsky347/yingliu-video-studio/platform-checks.yml?branch=main&amp;style=flat-square" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--only-blue?style=flat-square" alt="License: GPL-3.0-only" /></a>
  <a href="https://github.com/lakeofsky347/yingliu-video-studio/stargazers"><img src="https://img.shields.io/github/stars/lakeofsky347/yingliu-video-studio?style=flat-square" alt="Stars" /></a>
</p>

<p>
  <a href="#-快速开始">快速开始</a> ·
  <a href="#-为什么选映流">为什么选映流</a> ·
  <a href="#-核心功能">核心功能</a> ·
  <a href="#-工作原理">工作原理</a> ·
  <a href="#-配置">配置</a> ·
  <a href="#-路线图">路线图</a> ·
  <a href="./README.en.md">English</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/studio-3-dark.jpg" />
  <img src="./docs/images/readme/studio-3-light.jpg" alt="映流 3.0 工作台界面：左侧资产库、中间预览与无限画布、右侧镜头属性、底部时间线" width="820" />
</picture>

<p><sub>映流 v3.0 现代工作台（自动适配明暗主题）：<a href="./docs/images/readme/studio-3-dark.jpg">深色监视器</a> · <a href="./docs/images/readme/studio-3-light.jpg">浅色分栏视图</a> · <a href="./docs/images/readme/SOURCES.md">截图来源</a></sub></p>

</div>

---

## ⚡ 快速开始

在 **DSH Desktop** 中完成安装与环境配置，全程不到 1 分钟、100% 本地运行：

### 1. 准备本地渲染工具

插件会自动探测本机已安装的 **Chrome / Chromium / Edge** 与 **FFmpeg / ffprobe**（仅渲染与导出需要，缺少时仍可编排分镜）。如尚未安装 FFmpeg：

```bash
# macOS
brew install ffmpeg

# Ubuntu / Debian
sudo apt install -y ffmpeg chromium

# Windows (winget)
winget install Gyan.FFmpeg
```

### 2. 安装并启用插件

在 **DSH Desktop → 插件管理 → 添加插件** 中输入 `yingliu-video-studio@4.0.0` 并启用。也可以下载 [v4.0.0 安装包](https://github.com/lakeofsky347/yingliu-video-studio/releases/tag/v4.0.0)，填写本机 `.tgz` 的绝对路径。

### 3. 完成首次环境检查与模型配置

1. **打开工作台：** 点击会话顶部 **映流** 标签、右上角 **在右侧打开映流**，或左侧导航胶片图标进入插件首页。
2. **确认运行环境：** 打开 **环境设置**，检查 Chrome / Chromium、FFmpeg 与 ffprobe 是否已自动识别；未识别时填入可执行文件绝对路径，点击 **保存并检查环境**。
3. **配置创作模型：** 在 DSH 中配置任意文本模型，即可零视频模型使用**代码动画**出片；如需生图、生视频或外部配音，再按需在首页 **媒体模型** 中添加服务商连接。

### 4. 验证安装：跑通第一部短片

回到 DSH 对话发送下面这段指令，即可验证分镜、代码动画生成与本地预览全链路：

```text
用映流新建《城市漫步》，代码动画模式，1280×720 24fps，12 秒无声短片，三个 4 秒镜头：
1) 「在清晨出发」青绿背景 + 右上角暖黄太阳；
2) 「街角的一杯咖啡」咖啡棕，太阳原位变成咖啡杯口；
3) 「把落日带回家」暮紫色，圆形变回夕阳缓缓落下。
先排分镜，再生成画面并准备预览。
```

**预期效果：**

```text
✓ 工程已创建：城市漫步 (Schema v3 · code_animation · 1280×720 @ 24 fps)
✓ 分镜与源码就绪：3 镜 × 4.0s（共 288 帧，本地预览已刷新）
  ├─ 01 在清晨出发      [0–96]    shots/shot-01/{index.html,style.css,scene.js}
  ├─ 02 街角的一杯咖啡  [96–192]  shots/shot-02/{index.html,style.css,scene.js}
  └─ 03 把落日带回家    [192–288] shots/shot-03/{index.html,style.css,scene.js}

→ 打开工作台选中 02 镜点「用文字修改」（如“让杯口升起两缕白色蒸汽”）或直接改源码，
  其余镜头零改动，确认监视器后一键导出本地 MP4。
```

---

## 🎯 为什么选映流？

用 AI 做短片最耗时的从来不是“生成第一版”，而是**把第二镜的标题改两个字、把节奏多停半秒，结果被迫整段重抽**。

- **痛点（Problem）：** 云端 AI 视频工具像抽盲盒，微调单镜细节往往要重生成全片、反复烧算力；而传统剪辑软件缺少对话式分镜与多模型编排。
- **缺口（Gap）：** 生成式平台把工程锁在云端、不可控源码与帧级节奏；纯代码视频框架（如 Remotion）又缺乏可视化无限画布、原生智能体协作与多模态媒体管线。
- **解法（Fix）：** `yingliu-video-studio` 把**对话式分镜 + 插件式无限画布 + 逐镜可编辑源码/视频双引擎 + 离线 Chromium/FFmpeg 渲染**装进同一个本地工程目录，真正做到**改哪一镜就只动哪一镜**。

| 能力 | 云端 AI 视频平台 | 传统 NLE / 代码视频框架 | **映流 (`yingliu-video-studio`)** |
| :--- | :---: | :---: | :---: |
| 逐镜手术级修改（不重抽全片） | ❌ | ✅ | ✅ |
| 对话排分镜 + DSH 多子代理协作 | ⚠️ | ❌ | ✅ |
| 代码动画 / 模型视频 / 明确混合三模式 | ❌ | ⚠️ | ✅ |
| 插件式无限画布 + 自定义节点 SDK | ❌ | ❌ | ✅ |
| 100% 本地工程与离线 MP4 / NLE 交付 | ❌ | ✅ | ✅ |

> **映流家族按需选用：** 在 DSH 内边聊边做用本仓库 **`yingliu-video-studio`**；需要独立桌面应用见 [yingliu-studio](https://github.com/lakeofsky347/yingliu-studio)；需要导演智能体全自动或无头 CLI 批量出片见 [yingliu-agent](https://github.com/lakeofsky347/yingliu-agent)。

---

## ✨ 核心功能

- **插件式无限画布 & 双前端界面（v3.0）** — 内置六大节点包、小地图、`⌘K` 命令面板与开放的 [CanvasPluginSDK](./docs/CANVAS-PLUGIN-SDK.md)；默认提供**现代液态玻璃**与**经典工作台**双界面实时切换，拖拽排版与内容保存解耦，绝不触发无谓重渲染。
- **三种制作模式，零视频模型也能出片** — 支持**代码动画**（纯 HTML/CSS/JS 驱动图文与数据动效）、**模型视频**（接入自有视频或外部生图/生视频模型）与**明确混合**（在视频底图上精准叠加可控代码图形），生成结果先入待采用区，绝不静默覆盖镜头。
- **手术级单镜精修 & 多代理协作** — 支持自然语言「用文字修改」或直接编辑单镜 HTML/CSS/JS 源码，配合 1.2s 防抖后台自动预览、草稿隔离与一键回滚；可在 DSH 主会话、子代理与团队任务间按镜头、声音、审片并发分工。
- **导演计划、白模预演与声音混音** — 最高支持 120 镜长片导演计划与可选 Blender 白模机位预演；内置零成本本地音效合成、多服务商配音（含 macOS 系统语音 `local:say`）、对白自动避让与响度归一化。
- **确定性本地渲染与专业交付** — 本地 Chromium + FFmpeg 离线导出 MP4，支持帧号跳转、五帧宫格审片与导出前自检；可直接打包 `.yingliu` 工程、导出 SRT/ASS 字幕，以及面向 DaVinci Resolve 等软件的 OTIO / FCPXML / CMX3600 EDL 剪辑交换。

---

## 🏗 工作原理

```mermaid
flowchart LR
    A[DSH 会话 / 无限画布] --> B[本地工程内核 · Schema v3]
    B --> C[代码动画引擎 · HTML/CSS/JS]
    B --> D[媒体网关 · 生图/视频/配音]
    C --> E[Chromium + FFmpeg 本地渲染]
    D --> E
    E --> F[MP4 / 字幕 / OTIO·FCPXML·EDL]
```

所有分镜、源码、素材与 `.studio/` 历史都保存在本地工程目录；导出时自动锁定不可变快照并逐帧校验，继续编辑不影响正在渲染的成片。  
深入文档：[本地渲染与性能基准](./docs/RENDERING.md) · [会话与多代理协作](./docs/SESSION-WORKFLOW.md) · [画布插件 SDK](./docs/CANVAS-PLUGIN-SDK.md) · [多模型制作](./docs/MULTIMODAL.md) · [开发者 API](./docs/API.md)

---

## ⚙️ 配置

| 配置项 / 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `DSH_VIDEO_PROJECTS` | `~/Documents/DSHVideoProjects` | 本地影片工程目录与会话索引根路径 |
| 本地渲染工具（首页 → 环境设置） | 自动探测 `PATH` | 配置 Chrome / Chromium、FFmpeg、ffprobe（及可选 Blender）路径 |
| 创作模型（工作台顶栏） | DSH 当前文本模型 | 驱动分镜编排、代码动画生成与「用文字修改」 |
| 媒体模型（首页 → 媒体模型） | 按需配置 | 接入外部生图、生视频、配音服务；macOS 本地语音可用 `local:say` |
| 单个视频上限（环境设置） | `512 MiB` | 控制导入或生成单段视频的体积上限 |
| `DSH_HOST_NODE_MODULES` | — | 本地开发联调时指向 DSH 宿主 `node_modules` 的路径 |

---

## 🗺 路线图

- [x] [v1.0](./docs/RELEASE-1.0.0.md) — 监视器逐帧预览、时间线排序、属性检查器与本地确定性渲染
- [x] [v2.0](./docs/RELEASE-2.0.0.md) — 120 镜导演计划、Blender 白模预演、字幕与 OTIO / FCPXML / EDL 剪辑交换
- [x] [v3.0](./docs/RELEASE-3.0.0.md) — 插件式无限画布内核、`CanvasPluginSDK`、现代液态玻璃 / 经典双前端与对话模式确认
- [x] [v4.0.0](./docs/RELEASE-4.0.0.md) — 汇集两轮本地更新，改进分镜制作、HappyWan、多模型参数校验与任务恢复
- [x] [v3.0.3 本地构建](./docs/RELEASE-3.0.3.md) — 按型号校验图像、视频、语音和口型同步，统一分段、画布与工作台限制
- [x] [v3.0.2 本地构建](./docs/RELEASE-3.0.2.md) — 分镜回写、导演分段、候选入轨、HappyWan 参考图与尾帧、旁白压低原声
- [x] [v3.0.1](./docs/RELEASE-3.0.1.md) — 对齐 9 个多模态模型协议与官方文档能力矩阵，修复发现过滤、参数校验与状态/取消处理
- [ ] v3.1 — 大规模画布视口裁剪优化（100–1000 节点）与更多第三方画布节点包示例 *(欢迎 PR!)*
- [ ] v3.2 — 更多开箱风格模板、社区媒体协议适配器与跨平台渲染基准扩展

---

## 🤝 参与贡献

欢迎提交 Issue 和 Pull Request！本地开发需要 Node.js 24 与本机渲染工具：

1. Fork 本仓库并从 `main` 创建分支。
2. 安装依赖、链接 DSH 宿主并运行全量测试与宿主兼容性检查（Windows 步骤见 [platform-checks.yml](./.github/workflows/platform-checks.yml)）：
   ```bash
   npm ci --legacy-peer-deps --ignore-scripts
   npm install --prefix "$PWD/.local/dsh-dev" --ignore-scripts @deepseek-ai/dsh@latest
   node scripts/link-host-dependencies.mjs "$PWD/.local/dsh-dev/node_modules"
   npm run verify:compat
   ```
3. 提交 Pull Request，附上清晰的改动说明、验证输出以及界面改动的前后对比截图。

<sub>更多技术参考：[宿主兼容](./docs/COMPATIBILITY.md) · [平台支持](./docs/PLATFORM-SUPPORT.md) · [语言与本地化](./docs/LOCALIZATION.md) · [项目来源](./docs/ORIGIN.md)</sub>

---

## 📄 许可证

[GPL-3.0-only](./LICENSE) © 2026 [SkyLake (lakeofsky347)](https://github.com/lakeofsky347) & DSH Video Studio contributors · [版权声明](./NOTICE) · [第三方许可](./THIRD_PARTY_NOTICES.md)

---

<p align="center">
  如果映流帮你省下了反复重抽视频的时间或成本，欢迎点一颗 ⭐ ——这对项目很有帮助！
</p>
