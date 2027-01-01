# 映流 3.0.2 · 本地构建

## 从导演分镜到工程

1. 新工程可用 `video_project` 的 `action: "create"`、`productionMode: "model_video"` 和 `blank: true` 从空时间线开始。已有工程请先读取当前版本。
2. `video_director` 的 `validate` 单独检查计划。带 `projectId` 时也检查镜头和素材是否属于该工程。叙事镜头还没绑定时，可先传入计划和工程 ID 调用 `segments`。
3. `segments` 只读，使用工程帧率，沿镜头边界编排连续的整秒片段。`maxSegmentSeconds` 默认 15，范围 2–45。结果中 `segments` 保留每镜的全片时间与帧范围，右端不含。无法完整分段时会报错。
4. 检查草案后，将返回的 `shots` 和 `revision` 分别交给 `video_update` 的 `update.shots` 与 `expectedRevision`。**这是全量替换**。已有镜头按 `id` 继承，省略 ID 会创建新镜头。局部编辑用 `shotPatches`。分段草案不会改写原导演计划、自动提交任务或批准上传。
5. `video_media` 的 `preflight` 使用与 `generate` 相同的请求字段，按当前工程版本检查本地参数和素材。不会预留任务、上传素材或提交模型。上传许可、报价和供应商可用性仍需单独确认。自动视频工作流在投递本批视频前检查所有待提交镜头。
6. `ready` 表示已取得候选。独立候选可在 `apply` 时用 `shotId` 选择镜头，省略则加入素材库。已有目标不可改投。工程版本冲突时重新读取，再决定采用。工作台会提示替换现有主视频。

## HappyWan

- `image-to-video` 可用默认单首帧、`referenceRoles: ["last_frame"]` 或 1–3 张有序参考图片，每张用途均为 `reference`。首尾帧组合仍用 `first-last-frame-video`。多图按选择顺序编号，不能混入首尾帧。
- 时长可选 2–45 整秒。若模型上限允许完整的 45 秒范围，可省略或填 `-1`。提示词上限为 25,000 个 Unicode 码点。标准版不支持 4K。旧默认参数若含 `seed`、`promptExtend`、`negativePrompt`，请先从该模型的默认参数中移除。
- 按需指定 `parameters.returnLastFrame: true`。在媒体面板或 `video_media apply` 采用时，返回的末帧作为仅参考图片加入素材库。可将其关联到下一镜再明确授权上传。末帧缺失或下载失败时保留主视频。
- 任务记录展示供应商返回的输出秒数。未提供价格时显示费用未知。没有进度百分比时显示已用时间。详见[模型能力表](MODEL-CAPABILITIES.md)和[百炼接口文档](https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference)。

## 声音与预览

- 模型镜头缺片时可继续编辑。`video_project get` 返回待采用镜头数和最多 20 个 ID，以及已绑定的配音模型就绪信息。缺片或素材比镜头短时仍会阻止导出。
- 要保留环境声并叠加旁白，请保留视频原声，添加 `voice` 轨道，在总混音中启用自动压低和视频原声选项。会话可写 `update.audioMix`，例如 `{"autoDucking":true,"duckVideoAudio":true,"duckingDb":8}`。更新时请合并已有混音设置。独立音效不受影响。
- 自动工作流中 `external` 继续静音视频原声。需要两种声音时先采用带声候选，再添加配音。

## English

This local build adds blank model-video projects, round-trip storyboard edits, read-only director segmentation, media preflight and shot selection for unbound candidates. A full `shots` update replaces the timeline. Use existing IDs to keep shot data and `shotPatches` for small changes. Missing footage waits for adoption. Export still requires complete clips.

HappyWan accepts a first frame, a last frame, a first/last pair or up to three ordered image references. Optional last frames become reference-only assets on direct adoption. Automatic duration requires a model ceiling of at least 45 seconds. Remove any old `seed`, `negativePrompt` or `promptExtend` defaults from HappyWan models.

To mix narration with retained video audio, apply a video with audio, add a voice track and enable both ducking options in the master mix. The automated external narration workflow still mutes the native track.
