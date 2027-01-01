# 映流 DSH 视频工作台 v4.0.0

本版汇集 3.0.2 和 3.0.3 的本地更新，相比上一公开版 v3.0.1，扩展了从导演分镜到影片工程的制作流程，并核查了 15 种已登记模型接口。

## 主要更新

- **分镜与工程**。可从空白模型视频工程开始，按镜头 ID 回写分镜。在编排导演分段时，可指定注册模型与生成操作，沿镜头边界使用模型支持的整秒时长。候选素材可在采用时选择镜头。
- **HappyWan 与配音**。支持单首帧、单尾帧、首尾帧和一至三张有序参考图，按需保留返回的尾帧。保留视频原声时，可随旁白自动压低原声。
- **模型适配**。支持按型号使用单图编辑和多图融合，并检查时长、分辨率、画幅及原声限制。调整 Gemini Omni、Seedance、可灵、海螺、万相等接口的请求和查单，完善 OpenAI Speech、MiMo 及 Replicate 口型同步参数。
- **工作台与任务**。模型目录支持翻页和筛选，工作台与画布按操作显示可用选项。批量任务先检查所有待提交镜头，任务列表区分停止等待、取消待提交任务和请求远端取消。

## 安装与兼容性

在 DSH Desktop 的 **插件管理 → 添加插件** 中输入 `yingliu-video-studio@4.0.0`，或填写 [GitHub Release](https://github.com/lakeofsky347/yingliu-video-studio/releases/tag/v4.0.0) 提供的 `.tgz` 文件的本机绝对路径。工程格式为 v3，可读取 v1、v2、v3 工程。升级保留已保存的模型配置，参数校验会指出旧默认值与当前型号的冲突。

供应商请求使用官方文档和模拟接口验证。真实账号权限、地区可用性和生成质量需在各自的服务环境中确认。

[模型能力表](MODEL-CAPABILITIES.md) · [模型适配及官方接口依据](RELEASE-3.0.3.md) · [分镜、HappyWan 与音频操作说明](RELEASE-3.0.2.md) · [宿主兼容说明](COMPATIBILITY.md)

## English

Yingliu v4.0.0 brings the two local updates since v3.0.1 into a public release. It adds blank model-video projects, storyboard round-tripping, model-aware shot segmentation, batch preflight, and more control over when and where to apply candidates. HappyWan supports ordered reference images and optional last-frame output. Narration can duck retained video audio. The release also aligns image, video, speech, and lip-sync options with the supported model operations and makes task recovery easier to follow.

Install `yingliu-video-studio@4.0.0` from the DSH Desktop plugin manager, or use the release archive. Project schema v3 reads v1, v2, and v3 projects. Provider requests were checked against documentation and simulated responses. Live account access and generated output quality depend on the provider.
