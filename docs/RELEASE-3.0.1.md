# yingliu-video-studio 3.0.1

## 中文

3.0.1 针对全部 12 种多模态模型协议对照官方文档完成核查，修复了 9 个协议适配器与能力矩阵中的错配项（`speech`、`chat-completions` 与 `video-gateway` 无错配保持不变），同时包含 v3.0 中文 README 更新以及画布与 CI 测试稳定性修复。

- **OpenAI Images / Videos**：`gpt-image-1*` 拒绝官方不支持的 `response_format` 与 `style`；`dall-e-3` 约束 `n=1`、尺寸并拒绝 `output_format`/`background`；`dall-e-2` 仅允许 `size`/`response_format`/`n`；修复 `b64_json` MIME 判定同时检查响应与请求中的 `output_format`（含 `jpeg`/`jpg`/`webp`）。`openai-videos` 移除官方不存在的 `POST /videos/{id}/cancel` 调用。
- **Google Gemini 图像 / Veo**：补全 Nano Banana 现行多图融合 GA 型号（`gemini-nano-banana-3`、`gemini-nano-banana-2.1`、`gemini-3-pro-image`、`gemini-3.1-flash-image`、`gemini-2.5-flash-image`），`gemini-3.1-flash-lite-image` 仅文生图，`imagen-*` 明确拒绝；跳过 `thought: true` 预览分片、兼容 `inline_data.mime_type`，并在模型目录发现中过滤非图像 `generateContent` 模型。Veo 补全 `veo-3.1-*-001`、`veo-3.0-*`（标停用）与 `veo-2.0-generate-001`（5–8 秒、单首帧、无原生音频、标停用）；`gemini-omni-*` 明确拒绝；提交支持 `instances[0].lastFrame`，轮询兼容 `bytesBase64Encoded` 并透传 `raiMediaFilteredReasons`。
- **阿里云百炼万相（DashScope）**：`wan2.7-t2v` 改用 `parameters.ratio`（不再传 `size`）；`wan2.7-i2v` 改用 `input.media`（支持 `first_frame` 与 `last_frame`）；补全旧版 I2V 型号时长与纯 I2V 校验；`kf2v`（`wan2.2-kf2v-flash`、`wanx2.1-kf2v-plus`）路由到 `/services/aigc/image2video/video-synthesis` 并传 `first_frame_url`/`last_frame_url`；`r2v`/`videoedit`/`s2v`/`vace` 明确拒绝；轮询将 `UNKNOWN` 映射为 `failed`。
- **火山方舟 / BytePlus Seedance**：补全 Seedance 1.0 Lite T2V/I2V、1.0 Pro/Pro Fast、1.5 Pro、2.0（含 fast/mini）、2.5（含 flash）、2.6 及 BytePlus 别名；为 2.0/2.5/2.6 图生与首尾帧强制 `adaptive` 画幅；`expired` 状态映射为 `failed` 并附原因；接入 `DELETE /contents/generations/tasks/{id}` 取消（支持 HTTP 204/空响应）。
- **可灵 Kling / MiniMax / Replicate**：可灵补全 `kling-v1`–`kling-v3` 矩阵（`kling-v2-1` 仅图生/首尾帧，`kling-v3` 3–15 秒，Omni 型号明确拒绝），支持 `image_tail`（`v1-5`/`v1-6`/`v2-1` 自动附 `mode: 'pro'`），图生与首尾帧拒绝显式 `aspectRatio`，提交与轮询校验 `code !== 0` 并规范化 Base URL 末尾 `/v1`。MiniMax 补全 `T2V-01*`、`I2V-01*`、`MiniMax-Hailuo-2.3`、`MiniMax-Hailuo-2.3-Fast`（仅 I2V）、`MiniMax-Hailuo-02`（支持 `last_frame_image`），`S2V-01` 明确拒绝，规范化 `/v1`，查询与取文件均校验 `base_resp.status_code !== 0` 并在 `Fail` 时透传 `status_msg`。Replicate `sync/lipsync-2` 兼容数组/字符串 `output` 并透传 `data.error`。
- **文档与测试稳定性**：补充新增诊断与说明的英文词条，更新 [模型能力契约](MODEL-CAPABILITIES.md)，更新中文 README 并附 v3.0 截图，同时修复画布编辑锁、环境动效、持久化轮询与便签保存等待相关测试稳定性问题。

### 安装与验收范围

在 DSH Desktop 的 **插件管理 → 添加插件** 中输入 `yingliu-video-studio@3.0.1`，或填写本机 `yingliu-video-studio-3.0.1.tgz` 的绝对路径。项目 schema 仍为 v3，向后兼容读取 v1/v2/v3 工程。打开旧工程前，建议备份工程目录及其 `.studio/` 历史。[模型能力契约](MODEL-CAPABILITIES.md) · [宿主兼容说明](COMPATIBILITY.md)

验收覆盖全量 `npm run verify:compat`（类型检查、单元与 Playwright 交互测试、双构建及宿主兼容性策略）。外部厂商协议校验与请求编码使用官方文档核查及本地模拟服务测试；`realProviderTested` 仍为 `false`，真实供应商账号、地区权限与生成效果需在实际凭据环境下独立验收。

## English

3.0.1 audits all 12 multimodal model protocols against official provider documentation and fixes mismatches across 9 adapters and capability matrices (`speech`, `chat-completions`, and `video-gateway` had no mismatches and remain unchanged). It also includes the refreshed Chinese v3.0 README and canvas/CI test stabilization fixes since `v3.0.0`.

- **OpenAI Images / Videos.** `gpt-image-1*` rejects unsupported `response_format` and `style`; `dall-e-3` enforces `n=1`, supported sizes, and rejects `output_format`/`background`; `dall-e-2` allows only `size`/`response_format`/`n`; `b64_json` MIME detection now checks `output_format` in both response and request (including `jpeg`/`jpg`/`webp`). Removed the nonexistent `POST /videos/{id}/cancel` call for `openai-videos`.
- **Google Gemini Image / Veo.** Adds GA Nano Banana compose models (`gemini-nano-banana-3`, `gemini-nano-banana-2.1`, `gemini-3-pro-image`, `gemini-3.1-flash-image`, `gemini-2.5-flash-image`), limits `gemini-3.1-flash-lite-image` to text-to-image, and fails closed for `imagen-*`. Skips `thought: true` preview parts, handles `inline_data.mime_type`, and filters non-image `generateContent` models from discovery. Veo adds `veo-3.1-*-001`, `veo-3.0-*` (deprecation noted), and `veo-2.0-generate-001` (5–8s, single first frame, no native audio, deprecation noted); fails closed for `gemini-omni-*`; adds `instances[0].lastFrame`, handles inline `bytesBase64Encoded` outputs, and surfaces `raiMediaFilteredReasons`.
- **Alibaba Cloud DashScope Wan.** `wan2.7-t2v` sends `parameters.ratio` instead of `size`; `wan2.7-i2v` encodes `input.media` (`first_frame` / `last_frame`); adds legacy I2V duration and operation constraints; routes `kf2v` (`wan2.2-kf2v-flash`, `wanx2.1-kf2v-plus`) to `/services/aigc/image2video/video-synthesis` with `first_frame_url`/`last_frame_url`; fails closed for `r2v`/`videoedit`/`s2v`/`vace`; maps `UNKNOWN` polling status to `failed`.
- **Volcengine Ark / BytePlus Seedance.** Adds Seedance 1.0 Lite T2V/I2V, 1.0 Pro/Pro Fast, 1.5 Pro, 2.0 (incl. fast/mini), 2.5 (incl. flash), 2.6, and BytePlus aliases; enforces `adaptive` ratio for image-to-video and first/last frame on 2.0/2.5/2.6; maps `expired` status to `failed` with a reason; adds `DELETE /contents/generations/tasks/{id}` cancellation (accepts HTTP 204/empty body).
- **Kling / MiniMax / Replicate.** Kling adds the `kling-v1`–`kling-v3` matrix (`kling-v2-1` I2V/first-last-frame only, `kling-v3` 3–15s, Omni models fail closed), encodes `image_tail` (with `mode: 'pro'` for `v1-5`/`v1-6`/`v2-1`), rejects explicit `aspectRatio` for image inputs, checks `code !== 0` on submit/poll, and normalizes trailing `/v1` in `baseUrl`. MiniMax adds `T2V-01*`, `I2V-01*`, `MiniMax-Hailuo-2.3`, `MiniMax-Hailuo-2.3-Fast` (I2V only), and `MiniMax-Hailuo-02` (`last_frame_image`), fails closed for `S2V-01`, normalizes trailing `/v1`, checks `base_resp.status_code !== 0` on query and file retrieve, and surfaces `status_msg` on `Fail`. Replicate `sync/lipsync-2` supports array/string `output` and propagates `data.error`.
- **Docs and test stability.** Adds English translations for all new diagnostics/notes, updates [Model capabilities](MODEL-CAPABILITIES.md), refreshes the Chinese README with v3.0 screenshots, and stabilizes canvas editing-lock, ambient drift, durability polling, and note-save tests.

### Installation and acceptance scope

In DSH Desktop, open **Plugin management → Add plugin** and enter `yingliu-video-studio@3.0.1` or the absolute path to a local `yingliu-video-studio-3.0.1.tgz`. The project schema remains v3 and reads v1/v2/v3 projects. Before opening an older project, back up its folder along with the `.studio/` history. [Model capabilities](MODEL-CAPABILITIES.md) · [Host compatibility](COMPATIBILITY.md)

Acceptance covers the full `npm run verify:compat` gate (typecheck, unit and Playwright interaction tests, dual build, and host compatibility policy). Provider protocol validation and request encoding are verified against official documentation and local fixture servers; `realProviderTested` remains `false`, and real accounts, regional permissions, and output quality require separate live verification.
