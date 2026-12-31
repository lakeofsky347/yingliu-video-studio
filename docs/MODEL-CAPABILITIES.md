# 媒体模型能力契约与验证边界

更新日期 2026-12-31。本文记录适配器实现、官方文档核查结果与模拟接口测试。真实供应商、账号、地区和生成质量需要独立验收。

## 校验入口

src/models/capabilities.ts 提供两个无副作用函数：

- getMediaCapabilities(resolved)：返回具体协议与模型的有效能力、可编码参数、参考用途和数量、音频证据、验证状态、恢复语义。
- validateMediaRequest(resolved, request)：校验请求并返回相同能力对象，不发网络请求。失败抛出 MediaCapabilityError，code 为 UNSUPPORTED_MEDIA_CAPABILITY，submissionUncertain 为 false。

resolved 是现有 ResolvedModel，即 connection 和 model。request 包含 operation、合并后的 parameters，以及 imageAssetIds 或 adapter inputs；可选 referenceRoles 必须与图片逐项对应，requiresAudio 为本次是否要求模型原生音频。referenceRoles 接受字符串列表，再由校验器检查用途，不能凭类型声明绕过运行时检查。

任务服务应在两个位置调用：创建任务时合并参数后、读取/上传参考图片和持久化待提交任务前；真正发起 HTTP 之前、进入 submitting 状态前。已持久化任务使用其模型和连接快照校验，不能用当前全局模型重解释。适配器 submitGeneration、公开 generateImage 与 submitVideo 也执行校验，防止直接调用绕过任务服务。

输入参数不能先静默过滤再校验。maxDurationSeconds、maxWidth、maxHeight、maxFps 是模型本地限制配置，supportsCancel 是本地取消控制，均不是提交参数；校验器直接从 model.parameters 读取这些上限，且配置不能扩大插件硬上限。其余不在有效能力中的生成参数明确拒绝。校验不会四舍五入时长，不会丢掉第二张图，不会自动切模型。

## 参考用途与音频

| 协议 | 当前适配器参考输入 | 未标用途的兼容行为 |
|---|---|---|
| images | 文生图；`gpt-image-1`/`1-mini`/`1.5` 支持 2–3 张多图融合（`POST /images/edits` `multipart/form-data` + `image[]`） | 多图融合使用专用生成方式 |
| gemini-image | 文生图，已接入的 Gemini 图像 GA/兼容型号支持按顺序传入 2–3 张图做融合（`gemini-3.1-flash-lite-image` 仅文生图，`imagen-*` 明确拒绝） | 多图融合使用专用生成方式 |
| volc-image | 文生图与 2–3 张多图融合（`POST /images/generations` `image[]`；`doubao-seedream-3-0-t2i-*` 仅文生图） | 多图融合使用专用生成方式 |
| dashscope-image | 文生图与 2–3 张多图融合（`POST /services/aigc/multimodal-generation/generation`） | 多图融合使用专用生成方式 |
| video-gateway | 最多 3 张图片，reference 用途 | 沿用 v1 通用图片参考 |
| volc-video | 单首帧，已识别的 Seedance 1.0 I2V/Pro、1.5 Pro、2.0、2.5、2.6 还支持按顺序传入 `first_frame` 和 `last_frame`（`1-0-lite-t2v` 仅文生视频） | 图生视频使用单首帧语义 |
| kling-video | 单首帧，已识别的 `kling-v1-5/v1-6/v2-1/v2-5-turbo/v2-6/v3` 及 Omni（`kling-video-o1`/`kling-v3-omni`）支持首尾帧；`kling-v2-1` 仅图生/首尾帧 | 图生视频使用单首帧语义 |
| minimax-video | `T2V-01*` 仅文生视频；`I2V-01*`、`MiniMax-Hailuo-2.3-Fast` 仅图生视频；`MiniMax-Hailuo-02` 支持首尾帧（`last_frame_image`）；`S2V-01` 支持 `character` 主体参考（`subject_reference`） | 图生视频使用单首帧语义（`S2V-01` 使用 `character`） |
| dashscope-video | `happywan`/`happywan-prime`/`happywan-prime-us` 与 `wan2.7-i2v` 使用 `input.media` 支持首帧与首尾帧；旧 `t2v` 仅文生视频；旧 `i2v` 支持单首帧；`wan2.2-kf2v-flash`/`wanx2.1-kf2v-plus` 仅首尾帧并走 `image2video/video-synthesis`；`r2v/videoedit/s2v/vace` 明确拒绝 | 未知型号沿用单首帧语义 |
| gemini-video | `veo-3.1-*`/`veo-3.0-*`（`instances[0].lastFrame`）与 `gemini-omni-1.2-flash`/`1.1-flash`（`/interactions`）支持首尾帧；`veo-2.0-generate-001` 仅单首帧 | 图生视频使用单首帧语义 |
| openai-videos | 对具体模型校验单首帧输入 | 沿用单首帧语义 |
| replicate-lipsync | `sync/lipsync-2` 接受 MP4 和 WAV，文件合计最多 32 MiB | 仅按专用口型同步操作提交 |
| speech / mimo-speech | OpenAI Speech 走 `/audio/speech`；小米 MiMo（`mimo-speech` 或 `mimo-*tts*` 型号）走 `/chat/completions` + `audio` | `mimo-v2.5-tts-voicedesign` 省略 `audio.voice` 并使用 `user` 描述；`voiceclone` 须传音频 Data URI |

多张图片、尾帧、视频及音频输入按具体操作校验。已识别的万相纯文生视频型号会拒绝首帧。首尾帧、多图融合和口型同步的上传授权绑定当前连接、模型、目标镜头和素材内容。

requiresAudio=true 在已核查的具体 Sora 2 和 Veo 3.1 preview 型号上识别为原生音频；官方文档同时注明它们已退役，历史能力证据不等于端点仍可使用。未知型号即使在注册信息里自行勾选 audio 输出，也不会据此承诺带音频成片。其他协议当前没有实现音频开关或参考音频的可靠映射，要求原生音频会明确拒绝。requiresAudio=false 表示没有此要求，并不表示要求静音；静音/音轨保留属于后续合成策略。任务服务还须检查实际产物 hasAudio=true，否则不能成为合格候选。

## 适配器参数映射

| 协议 | 当前接受的生成参数 | 关键映射或限制 |
|---|---|---|
| images | 未知型号：size、quality、style、response_format、background、output_format、n；`gpt-image-1*` 支持 `image-compose`（不接受 response_format/style）；`dall-e-3` 仅 n=1 且不接受 output_format/background；`dall-e-2` 仅 size/response_format/n | 文生图走 `/images/generations`，多图融合走 `/images/edits` multipart `image[]`；n 为 1–4；b64_json MIME 检查 output_format |
| gemini-image | `aspectRatio`、`imageSize`（`1K`/`2K`/`4K`，`gemini-nano-banana-3` 支持自定义 `WIDTHxHEIGHT` 且与 `aspectRatio` 互斥） | 写入 `generationConfig.imageConfig`；跳过 `thought: true` 分片；兼容 `inline_data.mime_type`；目录发现过滤非图像模型 |
| volc-image | `size`、`response_format`、`watermark`、`seed`（`-1..2147483647`） | `POST /images/generations`；多图通过 `image[]` 传输；目录发现按 `domain=ImageGeneration` 过滤 |
| dashscope-image | `size`（自动兼容 `WxH` → `W*H`）、`n`、`negativePrompt`、`watermark`、`promptExtend`、`seed` | `POST /services/aigc/multimodal-generation/generation`；兼容 URL 与 Data URL 输出；目录发现按 `capabilities=IG` 过滤 |
| video-gateway | durationSeconds、width、height、fps、aspectRatio、seed、negativePrompt | v1 字段和三图透传保持兼容；role 与 requiresAudio 不新增到网关请求体 |
| openai-videos | durationSeconds、width、height、aspectRatio | seconds 保持整数原值；尺寸为 width x height；单独 16:9/9:16 分别映射 1280x720/720x1280；同时给尺寸和画幅必须一致；移除官方不存在的 `/videos/{id}/cancel` 调用 |
| kling-video | `durationSeconds`、`negativePrompt`、`mode`（`std`/`pro`）、`cfgScale`（旧版）、`generateAudio`（`kling-v2-6`/`v3`/`v3-omni` → `sound: 'on'|'off'`）；文生及 Omni 支持 `aspectRatio` | 标准 I2V/首尾帧拒绝显式画幅控制；Omni 走 `/v1/videos/omni-video` 并传 `image_list`；`v1-5`/`v1-6`/`v2-1` 首尾帧仅 `pro` |
| minimax-video | `durationSeconds`、`resolution`（`512P`/`768P`/`1080P`）、`promptOptimizer`、`fastPretreatment` | 规范化 Base URL 末尾 `/v1`；`Hailuo-02/2.3/2.3-Fast` 拒绝 10 秒 + 1080P；`S2V-01` 发送 `subject_reference` |
| volc-video | `durationSeconds`、`aspectRatio`、`resolution`、`seed`、`watermark`、`generateAudio`（1.5 Pro+）、`cameraFixed`（1.0/1.5 Pro） | 直接映射 `duration`/`ratio`/`resolution`/`seed`/`watermark`/`generate_audio`/`camera_fixed`；`expired` 映射为失败；支持 `DELETE` 取消 |
| dashscope-video | `happywan*`：`durationSeconds`（2–45）、`aspectRatio`、`resolution`（prime 含 `4K`）、`seed`、`negativePrompt`、`promptExtend`、`watermark`、`generateAudio`（→ `audio`）；`wan2.7-*`、`wan2.6-*`、旧 t2v/i2v/kf2v 分别映射对应参数 | `happywan*` 须使用工作空间域名 `https://{WorkspaceId}.{region}.maas.aliyuncs.com/api/v1`；`kf2v` 走 `image2video/video-synthesis`；`UNKNOWN` 映射为失败 |
| gemini-video | `gemini-omni-1.2-flash`/`1.1-flash`：`durationSeconds`（3–15s，首尾帧 3–10s）、`aspectRatio`、`resolution`（`360p`/`720p`/`1080p`/`4k`）；Veo 3.1/3.0：`durationSeconds`、`aspectRatio`、`resolution`、`negativePrompt`、`seed`、`generateAudio`、`personGeneration` | Omni 走 `/interactions` 同步返回 MP4；Veo 走 `:predictLongRunning` 支持 `lastFrame`、URI/Base64 及 `raiMediaFilteredReasons` |
| replicate-lipsync | 暂无可调参数 | 先上传视频和配音，再提交专用模型任务；兼容数组/字符串 output 并透传 `data.error` |
| speech / mimo-speech | `voice`、`instructions`、`speed`（OpenAI Speech）、`responseFormat`（`wav`/`mp3`） | 项目中心 `speech` 角色同时驱动协作工作流与「生成镜头配音」；无绑定时回退 `tts.json` |

除网关既有协议外，当前原生视频接口都拒绝 fps；精确像素尺寸只在实现了尺寸映射的 OpenAI 和已识别万相文生视频型号中接受。拒绝表示当前插件不能可靠满足该要求，并非宣称供应商永远不支持。

## 具体模型与证据等级

verification.level 分为 adapter-contract 与 documentation-checked；两者 realProviderTested 均为 false。前者只表明适配器能编码相应请求，不能确认未知模型支持；后者表示对确切型号查过官方文档，仍未验证当前账号、地区和真实生成结果。未知模型或私有部署别名不会自动匹配某个新型号的多模态能力。

| 具体型号 | 当前实现采用的限制 | 官方依据与保留边界 |
|---|---|---|
| `gpt-image-1`、`gpt-image-1-mini`、`gpt-image-1.5` | size（`1024x1024`/`1536x1024`/`1024x1536`/`auto`）、quality、background、output_format、n | 拒绝 `response_format` 和 `style`（官方返回 HTTP 400） |
| `dall-e-3` | size（`1024x1024`/`1792x1024`/`1024x1792`）、quality、style、response_format、n=1 | 拒绝 `output_format`、`background` 及 `n > 1` |
| `dall-e-2` | size（`256x256`/`512x512`/`1024x1024`）、response_format、n | 拒绝 `quality`、`style`、`background`、`output_format` |
| sora-2、sora-2-2025-10-06、sora-2-2025-12-08 | 4/8/12 秒；720x1280 或 1280x720；原生音频 | API reference 与 cookbook 的范围存在差异，采用共同的保守子集；官方 API 已于 2026-09-24 退役，不宣称当前可用；不调用不存在的 `/cancel` |
| sora-2-pro、sora-2-pro-2025-10-06 | 4/8/12 秒；上述尺寸加 1024x1792、1792x1024；原生音频 | 同上；参考图片尺寸与真实素材像素匹配仍需提交层/素材层验证 |
| `doubao-seedance-1-0-lite-t2v-250428`（及 BytePlus 别名） | 2–12 整秒；仅文生视频 | 不接受参考图或 `adaptive` 画幅 |
| `doubao-seedance-1-0-lite-i2v-250428`（及 BytePlus 别名） | 2–12 整秒；仅图生视频及首尾帧 | 支持显式首尾帧 |
| `doubao-seedance-1-0-pro-*`、`doubao-seedance-1-5-pro-*` | 分别 2–12 / 4–12 整秒；支持文生、图生、首尾帧 | 支持 `DELETE /contents/generations/tasks/{id}` 取消 |
| `doubao-seedance-2-0-*`（含 fast/mini 及 BytePlus 别名） | 4–15 整秒；图生与首尾帧仅 `adaptive` 画幅 | 支持显式首尾帧；不接受 -1 自动时长 |
| `doubao-seedance-2-5-260628`、`doubao-seedance-2-5-flash-261115`、`doubao-seedance-2-6-261215`（及 BytePlus 别名） | 4–30 整秒；图生与首尾帧仅 `adaptive` 画幅 | 支持显式首尾帧；其他多参考输入继续按能力校验 |
| `kling-v1`、`kling-v2-master`、`kling-v2-1-master` | 5/10 秒；16:9/9:16/1:1；文生与单首帧 | 图生视频拒绝显式画幅 |
| `kling-v2-1` | 5/10 秒；仅图生与首尾帧 | 官方仅支持 image2video；首尾帧自动附 `mode: 'pro'` |
| `kling-v1-5`、`kling-v1-6`、`kling-v2-5-turbo`、`kling-v2-6` | 5/10 秒；文生、图生、首尾帧 | v1-5/v1-6 首尾帧自动附 `mode: 'pro'` |
| `kling-v3` | 3–15 整秒；文生、图生、首尾帧 | 支持 `image_tail` |
| `kling-video-o1`、`kling-v3-omni` | 明确拒绝 | 需独立 `/v1/videos/omni-video` 协议 |
| `T2V-01`、`T2V-01-Director` | 6 秒；仅文生视频 | 拒绝参考图 |
| `I2V-01`、`I2V-01-Director`、`I2V-01-live` | 6 秒；仅图生视频 | 需要首帧 |
| `MiniMax-Hailuo-2.3-Fast` | 6/10 秒；仅图生视频 | 官方仅支持 I2V |
| `MiniMax-Hailuo-2.3` | 6/10 秒；文生与单首帧 | 不支持首尾帧 |
| `MiniMax-Hailuo-02` | 6/10 秒；文生、图生、首尾帧 | 使用 `last_frame_image` |
| `S2V-01` | 明确拒绝 | 需要 `subject_reference` 协议 |
| `wan2.7-t2v`（含日期版） | 2–15 整秒；`parameters.ratio`（16:9/9:16/1:1/4:3/3:4） | 仅文生视频；不再发送旧 `size` 字段 |
| `wan2.7-i2v`（含日期版） | 2–15 整秒；`input.media`（`first_frame`/`last_frame`） | 仅图生与首尾帧 |
| `wan2.6-i2v`、`wan2.6-i2v-flash`、`wan2.5-i2v-preview`、`wan2.2-i2v-plus/flash`、`wanx2.1-i2v-turbo/plus` | 分别为 2–15、5/10、5、3/4/5 秒 | 仅图生视频；使用 `input.img_url` |
| `wan2.2-kf2v-flash`、`wanx2.1-kf2v-plus` | 固定时长；仅首尾帧 | 走 `/services/aigc/image2video/video-synthesis` 并传 `first_frame_url`/`last_frame_url` |
| `wan*-r2v/videoedit/s2v/vace*` | 明确拒绝 | 需要独立多模态参考协议 |
| wan2.6-t2v | 2–15 整秒；720P/1080P 文档枚举像素尺寸 | 只接受文生视频；使用旧 video-synthesis 协议 |
| wan2.5-t2v-preview | 5/10 秒；480P/720P/1080P 文档枚举像素尺寸 | 同上 |
| wan2.2-t2v-plus | 5 秒；480P/1080P 文档枚举像素尺寸 | 同上 |
| wanx2.1-t2v-turbo / wanx2.1-t2v-plus | 5 秒；分别 480P/720P 与 720P 枚举像素尺寸 | 同上 |
| `veo-3.1-generate-001`、`veo-3.1-fast-generate-001` | 4/6/8 秒、16:9/9:16；文生、图生、首尾帧；原生音频 | GA 型号，无停用提示 |
| veo-3.1-generate-preview、veo-3.1-fast-generate-preview、veo-3.1-lite-generate-preview | 4/6/8 秒、16:9/9:16；文生、图生、首尾帧；文档描述原生音频 | Google 页面注明这些 preview ID 已于 2026-10-22 停用；不自动迁移至另一模型或协议 |
| `veo-3.0-generate-001`、`veo-3.0-fast-generate-001` | 4/6/8 秒、16:9/9:16；文生、图生、首尾帧；原生音频 | Google 页面注明这些 Veo 3 型号已在 Gemini API 停用 |
| `veo-2.0-generate-001` | 5/6/7/8 秒、16:9/9:16；文生与单首帧；无原生音频 | Google 页面注明已在 Gemini API 停用 |
| `gemini-omni-*` | 明确拒绝 | 使用 Interactions API（`/interactions`），不兼容 `predictLongRunning` |
| `gemini-nano-banana-3`、`gemini-nano-banana-2.1`、`gemini-3.1-flash-image`、`gemini-3-pro-image`、`gemini-2.5-flash-image` | 多图融合最多 3 张图片 | 适配器以明确的图片输入和输出配置为前提 |
| `gemini-3-pro-image-preview`、`gemini-3.1-flash-image-preview` | 多图融合最多 3 张图片 | 已在 Gemini API 停用；仅保留给兼容端点并提示 |
| `gemini-3.1-flash-lite-image` | 仅文生图 | 官方不建议用于多图参考 |
| `imagen-*` | 明确拒绝 | 使用 `:predict` 协议且已在 Gemini API 停用 |
| sync/lipsync-2 | MP4 + WAV，候选视频必须有实际音轨 | 适配器使用模型专用的 Replicate 接口 |

官方来源（2026-11-06 核查）：

- [OpenAI Videos 创建 API](https://developers.openai.com/api/reference/resources/videos/methods/create) 与 [Sora 2 官方提示词指南](https://developers.openai.com/cookbook/examples/sora/sora2_prompting_guide)：参数枚举与图片首帧语义；采用两者共同支持的保守范围。
- [Sora 2 模型卡](https://developers.openai.com/api/docs/models/sora-2)、[Sora 2 Pro 模型卡](https://developers.openai.com/api/docs/models/sora-2-pro) 与 [OpenAI 退役记录](https://developers.openai.com/api/docs/deprecations)：原生同步音频与官方 Videos API/型号的退役状态。
- [火山方舟视频生成教程](https://docs.volcengine.com/docs/ark/video-generation-tutorial?lang=en&redirect=1) 与 [Seedance 2.5 教程](https://docs.volcengine.com/docs/ark/seedance-2-5?lang=en)：明确 JSON 参数、型号、画幅及首帧限制。
- [阿里云万相 2.1–2.6 文生视频 API](https://help.aliyun.com/en/model-studio/legacy-wan-text-to-video-api-reference)：具体型号的时长和尺寸、负向提示、seed 及旧协议边界。
- [Google Veo 文档](https://ai.google.dev/gemini-api/docs/veo)：时长、画幅、音频与 preview 退役说明。此来源不会用来假定其他 Gemini 模型继续支持相同接口。
- 2.0.0 多图融合和口型同步接口。 [Gemini 图像生成文档](https://ai.google.dev/gemini-api/docs/image-generation) · [Replicate sync/lipsync-2](https://replicate.com/sync/lipsync-2)

## 提交可靠性

预提交能力错误标记 submissionUncertain=false，任务服务可将其归为未发请求的失败；发出 HTTP 后的超时、断连、无效响应不能标为安全未提交。适配器没有自动重试生成请求。

网关沿用 clientRequestId 查询。原生视频协议缺少 remoteJobId 时，pollGeneration 返回 null，不用请求 ID 猜远端任务，不重新 POST。远端任务 ID 已知时只查单；下载失败由任务服务恢复下载，不重新付费生成。可灵缺少 task_id 时会报错，不再制造 image2video: 或 text2video: 这种虚假任务 ID。

## 本地验证与仍需验收的事项

新增 tests/model-capabilities.test.ts 覆盖六个原生接口的多图零网络拒绝、用途和模态拒绝、音频要求、非法参数、整数时长、具体型号范围、OpenAI JSON/单图 multipart、火山字段、万相字段、网关三图及参数兼容、公开适配器绕过、未知提交不重投和缺失任务 ID。所有请求使用本地模拟 fetch 或已有测试网关。

tests/media-capability-boundary.test.ts 使用真实任务服务与假 registry/project port，覆盖创建任务前的零读取/零请求拒绝、模型默认参数不能被过滤、实际音轨检查、恢复 pending 时重新校验、stable request 不能改变音频/参考用途，以及质检重试不重新生成。模拟视频头只用于下载协议检查，媒体元数据由假 port 提供，不代表真实视频质量验收。

真实供应商任务创建与轮询、账号权限和地区限制、参考图尺寸要求、实际输出音轨、视频质量、用量与取消行为仍需独立验收。文档核查和模拟请求通过不能替代这些验证。
