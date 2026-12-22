import { CANVAS_NODE_TYPES } from '../../../shared/canvas-types.ts';
import type { CanvasNodePlugin, CanvasPluginPack } from '../../../shared/canvas-plugin-sdk.ts';
import { t } from '../../i18n.ts';
import { Icon } from '../../icons.tsx';

const WAVE_BARS = [24, 52, 78, 36, 92, 64, 48, 86, 40, 72, 30, 58, 82, 46, 66, 38];

const assetImagePlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.assetImage,
  category: 'asset',
  title: () => t('图片资产'),
  description: () => t('引用项目图片作为镜头主素材或参考图'),
  icon: 'image',
  defaultSize: { width: 212, height: 158 },
  creatable: false,
  searchKeywords: ['image', 'asset', 'photo', '图片', '素材'],
  ports: () => [
    { id: 'image-out', label: t('图片'), direction: 'output', kind: 'image', multiple: true, role: 'asset' },
  ],
  renderCard: ({ node, ctx, asset, lod }) => {
    const src = asset ? ctx.assetUrl(asset) : typeof node.data.url === 'string' ? node.data.url : '';
    const name = asset?.name || (typeof node.data.name === 'string' ? node.data.name : t('图片资产'));
    return (
      <div className="vs-ic-asset-card">
        <div className="vs-ic-asset-thumb">
          {src ? (
            <img src={src} alt={name} className="vs-blur-reveal" draggable={false} />
          ) : (
            <div className="vs-ic-empty-media"><Icon name="image" size={18} /></div>
          )}
        </div>
        {lod !== 'micro' && (
          <div className="vs-ic-card-meta">
            <span className="vs-ic-card-name" title={name}>{name}</span>
            <span className="vs-ic-badge">{asset?.width && asset?.height ? `${asset.width}×${asset.height}` : t('图片')}</span>
          </div>
        )}
      </div>
    );
  },
};

const assetTextPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.assetText,
  category: 'asset',
  title: () => t('文本资产'),
  description: () => t('脚本片段、说明或提示词参考'),
  icon: 'text',
  defaultSize: { width: 224, height: 144 },
  creatable: false,
  searchKeywords: ['text', 'script', 'asset', '文本', '脚本'],
  ports: () => [
    { id: 'text-out', label: t('文本'), direction: 'output', kind: 'text', multiple: true, role: 'data' },
  ],
  renderCard: ({ node, asset }) => {
    const name = asset?.name || (typeof node.data.name === 'string' ? node.data.name : t('文本资产'));
    const excerpt = asset?.text || (typeof node.data.text === 'string' ? node.data.text : '');
    return (
      <div className="vs-ic-text-card">
        <div className="vs-ic-card-meta">
          <span className="vs-ic-card-name"><Icon name="text" size={12} /> {name}</span>
          <span className="vs-ic-badge">{t('文本')}</span>
        </div>
        <p className="vs-ic-text-excerpt">{excerpt || t('暂无文本内容')}</p>
      </div>
    );
  },
};

const assetAudioPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.assetAudio,
  category: 'asset',
  title: () => t('音频资产'),
  description: () => t('旁白、音效或背景音乐资产'),
  icon: 'music',
  defaultSize: { width: 236, height: 132 },
  creatable: false,
  searchKeywords: ['audio', 'sound', 'voice', 'bgm', '音频', '旁白', '音效'],
  ports: () => [
    { id: 'audio-out', label: t('音频'), direction: 'output', kind: 'audio', multiple: true, role: 'asset' },
  ],
  renderCard: ({ node, ctx, asset }) => {
    const name = asset?.name || (typeof node.data.name === 'string' ? node.data.name : t('音频资产'));
    const src = asset ? ctx.assetUrl(asset) : '';
    const dur = asset?.duration ? `${asset.duration.toFixed(1)}s` : t('音频');
    return (
      <div className="vs-ic-audio-card">
        <div className="vs-ic-card-meta">
          <span className="vs-ic-card-name" title={name}><Icon name="music" size={12} /> {name}</span>
          <span className="vs-ic-badge">{dur}</span>
        </div>
        <div className="vs-ic-waveform" aria-hidden="true">
          {WAVE_BARS.map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}
        </div>
        {src && (
          <audio
            className="vs-ic-inline-audio"
            controls
            preload="none"
            src={src}
            onPointerDown={e => e.stopPropagation()}
          />
        )}
      </div>
    );
  },
};

const assetVideoPlugin: CanvasNodePlugin = {
  type: CANVAS_NODE_TYPES.assetVideo,
  category: 'asset',
  title: () => t('视频资产'),
  description: () => t('可剪辑的视频素材或生成结果'),
  icon: 'video',
  defaultSize: { width: 240, height: 172 },
  creatable: false,
  searchKeywords: ['video', 'clip', 'asset', '视频', '素材'],
  ports: () => [
    { id: 'video-out', label: t('视频'), direction: 'output', kind: 'video', multiple: true, role: 'asset' },
  ],
  renderCard: ({ node, ctx, asset }) => {
    const name = asset?.name || (typeof node.data.name === 'string' ? node.data.name : t('视频资产'));
    const src = asset ? ctx.assetUrl(asset) : '';
    const dur = asset?.duration ? `${asset.duration.toFixed(1)}s` : t('视频');
    return (
      <div className="vs-ic-asset-card">
        <div className="vs-ic-asset-thumb">
          {src ? (
            <video
              src={src}
              controls
              preload="metadata"
              playsInline
              onPointerDown={e => e.stopPropagation()}
            />
          ) : (
            <div className="vs-ic-empty-media"><Icon name="video" size={18} /></div>
          )}
        </div>
        <div className="vs-ic-card-meta">
          <span className="vs-ic-card-name" title={name}>{name}</span>
          <span className="vs-ic-badge">{dur}</span>
        </div>
      </div>
    );
  },
};

export const mediaAssetsPack: CanvasPluginPack = {
  id: 'builtin.assets',
  name: () => t('媒体资产'),
  nodes: [assetImagePlugin, assetTextPlugin, assetAudioPlugin, assetVideoPlugin],
};
