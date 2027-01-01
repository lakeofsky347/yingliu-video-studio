# 映流 3.0.3 本地构建

本版在 3.0.2 的基础上核查了 15 种已登记协议。完整限制见[按型号列出的能力表](MODEL-CAPABILITIES.md)。工程格式仍为 v3，保留原工程、模型绑定和已有服务地址。

## 使用变化

1. 在模型中心选接口并填写服务端型号。OpenAI 兼容目录在返回 `has_more` 和有效 `last_id` 时自动翻页。缺少游标、游标重复或达到上限会标记结果不完整。可继续手填私有部署名。目录建议不等同于账号已开通该型号。
2. 单图改图也从“图片编辑与多图融合”进入。确认已为模型启用图片输入，选择一张图即可编辑。支持多图的型号最多三张。先核对上传目标，确认后再提交。
3. Seedance 2.x 可在“参考图片生成视频”中选首帧或按顺序选择参考图。首尾帧用独立操作。先选时长再选分辨率，工作台会隐藏部分不兼容组合。可灵 2.6 首尾帧只能无声，普通原声任务使用 `pro`。
4. `video_director` 的 `segments` 可提供已注册的 `modelId` 和 `operation`，以镜头边界和允许的整秒数规划生成片段。默认操作是 `text-to-video`，也可选 `image-to-video` 或 `first-last-frame-video`。省略模型时保留通用分段。分段不提交任务，也不会替你修改镜头。
5. 协作制作先检查待提交批次。识别出型号后按实际帧数换算时长，尽量匹配工程画幅与分辨率。若某组合超出模型限制，先改镜头或模型默认参数。例如 Veo 的 1080p 视频需 8 秒，无法直接用 6 秒的 1080p 请求代替。首尾帧上传仍逐次确认。
6. 口型同步选 MP4 和 WAV，合计最多 32 MiB。表单可以选择同步模式。`temperature` 和 `activeSpeaker` 可经本次参数 JSON 设置。
7. 任务区区分取消本地待提交任务、停止等待、请求远端取消。远端取消仅用于已取得任务 ID 且允许取消的网关、方舟视频和 Replicate 任务。停止等待后云端可能继续执行和计费。回执不明时先恢复查单，避免重复提交。

## 升级须知

- 旧模型参数照原样保留。如预检提示不支持字段，检查默认参数中是否留有 Veo 的 `generateAudio`、万相 2.7 图像的 `promptExtend` 或 MiMo 的独立语速。插件不会私自清除这些参数或切换服务商。
- 模型中心不保存克隆参考音频。已存在的内嵌音频在返回目录时被隐藏，原配置不会被自动删除。文本与视觉创作仍使用用户在 DSH 中明确选择的模型。
- 已退役型号仅保留兼容端点的历史请求格式。未新增独立 Wan3、Z-Image、MiniMax H3 或实时语音协议。Seedance 多参考限静态图片，未接入视频或音频参考。
- 本次使用模拟供应商响应、临时项目、离线任务服务和构建检查。未提交云端生成、上传用户素材、测试账户权限与地区、实测供应商取消或成片质量。真实桌面视觉主题、浏览器渲染和全片导出未纳入这次测试。

## 公开接口依据

| 接口 | 资料 |
|---|---|
| OpenAI | [模型目录](https://developers.openai.com/api/reference/resources/models/methods/list) · [生图](https://developers.openai.com/api/reference/resources/images/methods/generate) · [编辑](https://developers.openai.com/api/reference/resources/images/methods/edit) · [视频](https://developers.openai.com/api/reference/resources/videos/methods/create) · [停用信息](https://developers.openai.com/api/docs/deprecations) |
| Google | [图像](https://ai.google.dev/gemini-api/docs/generate-content/image-generation) · [Flash Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite-image) · [Veo](https://ai.google.dev/gemini-api/docs/veo?hl=en) · [Omni](https://ai.google.dev/gemini-api/docs/omni) · [Interactions](https://ai.google.dev/api/interactions) |
| 火山方舟与 BytePlus | [Seedance](https://www.volcengine.com/docs/82379/1520757) · [Seedream](https://www.volcengine.com/docs/82379/1541523) · [BytePlus 型号](https://docs.byteplus.com/en/docs/ModelArk/1330310) |
| 可灵与 MiniMax | [可灵视频能力](https://app.klingai.com/cn/dev/document-api/guides/capability-map/video) · [首尾帧](https://platform.minimax.io/docs/api-reference/video-generation-fl2v) · [主体参考](https://platform.minimax.io/docs/api-reference/video-generation-s2v) · [任务查询](https://platform.minimax.io/docs/api-reference/video-generation-query) |
| 百炼图像 | [万相](https://help.aliyun.com/en/model-studio/wan-image-generation-and-editing-api-reference) · [千问](https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference) · [万相 2.6](https://help.aliyun.com/en/model-studio/wan-image-generation-api-reference) |
| 百炼视频 | [文生视频](https://help.aliyun.com/en/model-studio/legacy-wan-text-to-video-api-reference) · [图生视频](https://help.aliyun.com/en/model-studio/image-to-video-api-reference) · [首尾帧](https://help.aliyun.com/zh/model-studio/legacy-image-to-video-by-first-and-last-frame-api-reference) · [HappyWan](https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference) |
| 语音与文本 | [OpenAI Speech](https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create) · [MiMo](https://mimo.mi.com/docs/zh-CN/api/audio/tts-post) · [MiMo 2.5](https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/speech-synthesis-v2.5) · [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) |
| 口型与网关 | [sync/lipsync-2](https://replicate.com/sync/lipsync-2/api/schema) · [Replicate HTTP](https://replicate.com/docs/reference/http) · [映流网关](media-gateway-v1/README.md) |

## English summary

This local update aligns the studio, canvas, and host with model-specific request formats. It covers single-image edits, ordered references, video duration and sound restrictions, speech, lip sync, model discovery, and job recovery. Existing projects and model settings stay in place. Check saved defaults if preflight rejects a parameter. Tests use local fixtures and simulated responses. Live provider access, rendered output quality and desktop appearance remain unverified.
