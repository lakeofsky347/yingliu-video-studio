# 媒体模型能力契约与验证边界

适用于映流 v4.0.0。本文记录适配器实现、官方文档核查结果与模拟接口测试。真实供应商、账号、地区和生成质量需要独立验收。

## 校验入口

src/models/capabilities.ts 提供两个无副作用函数：

- getMediaCapabilities(resolved)：返回具体协议与模型的有效能力、可编码参数、参考用途和数量、音频证据、验证状态、恢复语义。
- validateMediaRequest(resolved, request)：校验请求并返回相同能力对象，不发网络请求。失败抛出 MediaCapabilityError，code 为 UNSUPPORTED_MEDIA_CAPABILITY，submissionUncertain 为 false。

resolved 是现有 ResolvedModel，即 connection 和 model。request 包含 operation、合并后的 parameters，以及 imageAssetIds 或 adapter inputs；可选 referenceRoles 必须与图片逐项对应，requiresAudio 为本次是否要求模型原生音频。referenceRoles 接受字符串列表，再由校验器检查用途，不能凭类型声明绕过运行时检查。

任务服务应在两个位置调用：创建任务时合并参数后、读取/上传参考图片和持久化待提交任务前；真正发起 HTTP 之前、进入 submitting 状态前。已持久化任务使用其模型和连接快照校验，不能用当前全局模型重解释。适配器 submitGeneration、公开 generateImage 与 submitVideo 也执行校验，防止直接调用绕过任务服务。

输入参数不能先静默过滤再校验。maxDurationSeconds、maxWidth、maxHeight、maxFps 是模型本地限制配置，supportsCancel 是本地取消控制，均不是提交参数；校验器直接从 model.parameters 读取这些上限，且配置不能扩大插件硬上限。其余不在有效能力中的生成参数明确拒绝。校验不会四舍五入时长，不会丢掉第二张图，不会自动切模型。

## 使用与证据范围

先在模型中心选择协议并保存服务端型号，登记模型实际接收的输入。模型目录仅提供建议，私有部署别名仍可手填。目录里可见的型号不保证有权限或适配当前操作。`documentation-checked` 表示已核对协议文档，`adapter-contract` 表示仅按适配器契约处理。`realProviderTested` 保持 `false`。分组资料见[模型适配与官方接口依据](RELEASE-3.0.3.md)。

工作台和画布按能力、操作和本地上限提供选项。`video_media` 的 `capabilities` 查询注册模型，`preflight` 校验一次具体请求。旧模型默认值与本次参数合并后校验，若旧默认项已经不受支持，请检查模型中心的参数 JSON。升级不改已有模型配置。

图片上传使用当次明确选择的 PNG、JPEG 或 WebP。每次最多 3 张不同图片，合计 6 MiB，单边至多 4096 像素。镜头任务还要核实素材关联。编辑图片、首尾帧和口型同步需要工作台对本次请求的上传确认。图生视频需要明确允许上传。

### 图像

| 协议与型号 | 参考输入 | 参数和返回值 |
|---|---|---|
| `images` · GPT Image 1 系列、1.5、2、2.5 / 2.6 Sunburst 与 Flare、已登记快照和 `chatgpt-image-latest` | 1–3 张，依次提交 `image[]` | 文生图走 `/images/generations`，编辑走 `/images/edits`。2 系列支持校验自定义像素尺寸。2.5 / 2.6 另有 `xhigh`、`max`。透明背景不能搭配 JPEG。 |
| `images` · DALL·E 2 / 3 | 仅兼容文生图 | 2 用正方形档位，3 用 1024²、1792×1024 或 1024×1792，每次 1 张。保留 URL 和 Base64 返回。 |
| `gemini-image` · Gemini 2.5 Flash Image、3 Pro Image、3.1 Flash Image、Nano Banana 2.1 / 3 和已适配预览 ID | 1–3 张 | `generateContent` 返回图片，忽略思考过程中的图片。2.5 Flash Image 不传 `imageSize`。3.1 Flash Image 的小档为 `512`，Nano Banana 3 可选 `8K`。 |
| `gemini-image` · `gemini-3.1-flash-lite-image` | 仅可编辑一张 | 支持文生图和单图编辑，尺寸仅 `1K`。独立的 Imagen `:predict` 路线未接入。 |
| `volc-image` · Seedream 4.0 / 4.5 / 5.0 / 5.5 的已识别 ID | 1–3 张 | 5.0 Pro / Flash、5.5 用 1K、1.5K、2K，5 Lite 用 2K、3K、4K。按型号限制像素面积。区分 `response_format` 的 url 或 b64_json 和 `output_format` 的 png 或 jpeg。3.0 T2I 仅文生图。 |
| `dashscope-image` · 万相 2.7 Image / Pro | 1–3 张 | 1K、2K 或合法像素尺寸。4K 仅限 Pro 文生图。拒绝 `negativePrompt` 和 `promptExtend`。 |
| `dashscope-image` · 万相 2.6 | `wan2.6-image` 需 1–3 张 | 编辑用 `enable_interleave=false`。纯文生图选 `wan2.6-t2i`。 |
| `dashscope-image` · 千问 Image 2.0 / 2.1 / 3.0 / 3.5 已登记型号 | 1–3 张 | 先图后文，像素尺寸 `宽x高` 转 `宽*高`。一次可请求 1–6 张结果。负向提示限 2.0、3.0 系列的已适配型号。 |

### 视频

`image-to-video` 默认采用各型号的单图用途。`first-last-frame-video` 需要按顺序传入首帧、尾帧。可选 `referenceRoles` 的长度和顺序必须与图片一致。`requiresAudio=true` 要求取得实际音轨，只有明确支持开关的型号才能传 `generateAudio`。关闭后期片段的声音不会改变供应商生成能力。

| 协议与型号 | 时长与输入 | 限制和映射 |
|---|---|---|
| `openai-videos` · Sora 2 / Pro | 4、8、12 秒，文生或单首帧 | 720×1280、1280×720，Pro 另有 1024×1792、1792×1024。保留历史协议和同源内容下载。官方服务已退役。 |
| `gemini-video` · Veo 3.0 / 3.1 已识别型号 | 4、6、8 秒，支持首尾帧 | Gemini API 路由下原声不可开关。1080p 和可选的 4k 限 8 秒，Lite 无 4k。3.1 GA 需要确认端点提供对应路由。旧预览 ID 请检查停用提示。Veo 2 的兼容分支为 5–8 秒和单首帧。 |
| `gemini-video` · `gemini-omni-1.2-flash`、`1.1-flash` 兼容 ID | 文生或首帧 3–15 秒，首尾帧 3–10 秒 | 使用 `/interactions`，按顺序提交图片和文本，读取 `model_output` 内的视频。其他 Omni ID 不自动替换。 |
| `volc-video` · Seedance 1.0 / 1.5 | 1.0 为 2–12 秒，1.5 Pro 为 4–12 秒 | 1.0 Lite 的 T2V 和 I2V 分开。Pro Fast 仅文生或首帧，1.5 Pro 可控音频。 |
| `volc-video` · Seedance 2.0 | 4–15 秒 | 文生、首帧、首尾帧可选画幅。标准版可选 4k，Fast 和 Mini 限 480p / 720p。 |
| `volc-video` · Seedance 2.5 / 2.6 | 4–30 秒 | 首帧和首尾帧只用 `adaptive`。2.5 Flash 限 480p / 720p，2.6 标准版从 720p 起，2.6 Flash 最高 1080p。 |
| `kling-video` · 1.x / 2.x 已识别型号 | 5 或 10 秒，2.1 普通版仅图生 | 常规图生由首帧决定画幅。1.5、1.6、2.1、2.5 Turbo、2.6 首尾帧需要 `pro`。2.6 原声也需要 `pro`，首尾帧仅无声。 |
| `kling-video` · O1、3、3 Omni | O1 为 3–10 秒，3 / 3 Omni 为 3–15 秒 | `kling-video-o1` 和 `kling-v3-omni` 走 `/v1/videos/omni-video`，可选画幅。3 和 3 Omni 还提供 `4k` 模式及声音开关。 |
| `minimax-video` · T2V-01 / I2V-01 系列 | 6 秒 | T2V 仅文生，I2V 仅单首帧。`S2V-01` 需要一张 `character` 主体图，编码为 `subject_reference`，不发送时长、分辨率。 |
| `minimax-video` · Hailuo-02 / 2.3 | 6 或 10 秒，10 秒不可选 1080P | 02 仅单首帧可用 512P，首尾帧不传 `fastPretreatment`。2.3 支持文生或单首帧，Fast 仅单首帧。查单 1026 / 1027 为内容审核失败。 |
| `dashscope-video` · HappyWan / Prime / Prime US | 2–45 秒及条件允许时的智能时长 | 必须使用工作空间域名。单首帧、单尾帧或 1–3 张参考图，另支持首尾帧操作。可选原声、尾帧，Prime 支持 4K。 |
| `dashscope-video` · 万相 2.7 T2V / I2V | 2–15 秒，720P 或 1080P | T2V 用 `parameters.ratio`，I2V 用 `input.media`，支持首尾帧。原生音轨不可用通用开关关闭。 |
| `dashscope-video` · 万相 2.6 / 2.5 | 2.6 为 2–15 秒，2.5 Preview 为 5 或 10 秒 | T2V 用像素尺寸，I2V 用 `img_url` 和分辨率。已识别旧型号中只有 2.6 I2V Flash 暴露 `audio` 开关。 |
| `dashscope-video` · 万相 2.2 / 2.1 | 通常 5 秒，2.1 I2V Turbo 另支持 3、4 秒 | `wan2.2-kf2v-flash` 和 `wanx2.1-kf2v-plus` 用独立 `image2video` 首尾帧接口，后者固定 720P。独立 R2V、S2V、VACE、视频编辑协议未实现。 |
| `video-gateway` · 网关 v1 | 支持一般图片参考和小数秒 | 传递画面像素、帧率等协议字段。核对回执任务 ID、进度、用量与无内嵌凭据的 MP4 / WebM 下载地址。详见[网关契约](media-gateway-v1/README.md)。 |

在已识别的 Seedance 2.x 上，`image-to-video` 可把 1–3 张图逐一标成 `reference`，编码为有序 `reference_image`。不能与首帧或尾帧混用。`returnLastFrame` 请求的 JPEG 尾帧是可选产物。BytePlus 的 `dreamina-`、`dola-` 等已列型号沿用其原始服务端 ID。

### 配音、口型与文本

| 协议 | 输入和输出 |
|---|---|
| `replicate-lipsync` | `sync/lipsync-2` 接收 MP4 和 WAV，合计至多 32 MiB。`syncMode` 可用 `loop`、`bounce`、`cut_off`、`silence`、`remap`。`temperature` 在 0–1 之间，`activeSpeaker` 为布尔值。 |
| `speech` | `/audio/speech` 使用 `voice`、`speed` 和受支持的 `instructions`。已识别的 OpenAI 语音模型限制 4096 字符。`tts-1` 和 `tts-1-hd` 不支持风格指令。可选 WAV、MP3、Opus、AAC、FLAC。 |
| `mimo-speech` | 通过 `/chat/completions` 返回音频。2.5 预设音色按名单校验，音色设计使用文字描述，格式为 WAV 或 MP3。没有独立变速参数。模型中心不允许把参考音频写入通用参数，也不回显历史内嵌样本。 |
| `chat-completions` | 仅登记文本与视觉模型。创作与审查沿用明确选择的 DSH 路由。视觉检查须有上传许可、模型图片输入能力和有效关键帧，最多 3 张、合计 6 MiB。 |

## 提交可靠性

预提交能力错误标记 submissionUncertain=false，任务服务可将其归为未发请求的失败；发出 HTTP 后的超时、断连、无效响应不能标为安全未提交。适配器没有自动重试生成请求。

网关沿用 clientRequestId 查询。原生视频协议缺少 remoteJobId 时，pollGeneration 返回 null，不用请求 ID 猜远端任务，不重新 POST。远端任务 ID 已知时只查单；下载失败由任务服务恢复下载，不重新付费生成。可灵缺少 task_id 时会报错，不再制造 image2video: 或 text2video: 这种虚假任务 ID。

## 本地验证与仍需验收的事项

`tests/provider-*.test.ts` 和 `tests/model-capabilities.test.ts` 覆盖多图参考与非法组合的零网络拒绝、用途和模态拒绝、音频要求、非法参数、整数时长、具体型号范围、OpenAI JSON/单图 multipart、火山字段、万相字段、网关三图及参数兼容、公开适配器绕过、未知提交不重投和缺失任务 ID。所有请求使用本地模拟 fetch 或已有测试网关。

tests/media-capability-boundary.test.ts 使用真实任务服务与假 registry/project port，覆盖创建任务前的零读取/零请求拒绝、模型默认参数不能被过滤、实际音轨检查、恢复 pending 时重新校验、stable request 不能改变音频/参考用途，以及质检重试不重新生成。模拟视频头只用于下载协议检查，媒体元数据由假 port 提供，不代表真实视频质量验收。

真实供应商任务创建与轮询、账号权限和地区限制、参考图尺寸要求、实际输出音轨、视频质量、用量与取消行为仍需独立验收。文档核查和模拟请求通过不能替代这些验证。
