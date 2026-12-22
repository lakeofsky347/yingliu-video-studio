import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { reconcileCanvasWithProject } from '../core/canvas.ts';
import type { Shot, VideoProject } from '../shared/types.ts';
import type { InfiniteCanvasHandle } from './canvas/InfiniteCanvas.tsx';
import { defaultCanvasRegistry } from './canvas/registry.ts';
import { t, useLocale } from './i18n.ts';
import { Button, Icon, IconButton } from './icons.tsx';
import { SegmentedControl } from './SegmentedControl.tsx';

export type PaletteMode = 'word' | 'node' | 'jump' | 'command';
type PanelTab = 'media' | 'audio' | 'source' | 'workflow' | 'spec' | 'history' | 'tasks' | 'exports' | 'environment' | 'previz';

export interface CommandPaletteProps {
  open: boolean;
  mode: PaletteMode;
  onModeChange: (mode: PaletteMode) => void;
  onClose: () => void;
  project: VideoProject;
  selectedShot?: Shot;
  editScope: 'shot' | 'film';
  onEditScope: (scope: 'shot' | 'film') => void;
  instruction: string;
  onInstruction: (value: string) => void;
  onModify: () => void;
  busy: boolean;
  locked: boolean;
  hasModel: boolean;
  canvasHandleRef: React.RefObject<InfiniteCanvasHandle | null>;
  onEnsureCanvasVisible: () => void;
  onSelectAndFocus: (id: string) => void;
  onToggleImmersive: () => void;
  uiStyle?: 'modern' | 'classic';
  onToggleUiStyle?: () => void;
  onOpenPanel: (tab: PanelTab) => void;
  onExport: () => void;
}

export function CommandPalette({
  open,
  mode,
  onModeChange,
  onClose,
  project,
  selectedShot,
  editScope,
  onEditScope,
  instruction,
  onInstruction,
  onModify,
  busy,
  locked,
  hasModel,
  canvasHandleRef,
  onEnsureCanvasVisible,
  onSelectAndFocus,
  onToggleImmersive,
  uiStyle,
  onToggleUiStyle,
  onOpenPanel,
  onExport,
}: CommandPaletteProps) {
  const locale = useLocale();
  const registryVersion = useSyncExternalStore(defaultCanvasRegistry.subscribe, defaultCanvasRegistry.getVersion, defaultCanvasRegistry.getVersion);
  const [query, setQuery] = useState('');
  const wordRef = useRef<HTMLTextAreaElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const addFrameRef = useRef<number>();
  const canModify = !busy && !locked && hasModel && !!instruction.trim() && (editScope !== 'shot' || !!selectedShot);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    const frame = requestAnimationFrame(() => {
      if (mode === 'word') wordRef.current?.focus();
      else searchRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, mode]);
  useEffect(() => () => { if (addFrameRef.current !== undefined) cancelAnimationFrame(addFrameRef.current); }, []);

  function addNode(type: string) {
    if (locked || addFrameRef.current !== undefined) return;
    onEnsureCanvasVisible();
    addFrameRef.current = requestAnimationFrame(() => {
      addFrameRef.current = undefined;
      if (canvasHandleRef.current?.addNodeAtCenter(type)) onClose();
    });
  }

  const nodeItems = useMemo(() => {
    if (!open || mode !== 'node') return [];
    const q = query.trim().toLowerCase();
    return defaultCanvasRegistry.listNodes(undefined, { creatableOnly: true }).filter(plugin => {
      if (!q) return true;
      const haystack = [plugin.title(), plugin.description?.() || '', plugin.type, ...(plugin.searchKeywords ?? [])].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }, [query, open, mode, locale, registryVersion]);

  const jumpItems = useMemo(() => {
    if (!open || mode !== 'jump') return [];
    const q = query.trim().toLowerCase();
    const doc = reconcileCanvasWithProject(project);
    const items: { id: string; label: string; kind: string; icon: string }[] = [];
    for (const shot of project.shots) {
      items.push({ id: shot.id, label: shot.title, kind: t('镜头'), icon: 'film' });
    }
    for (const asset of project.assets) {
      items.push({ id: asset.id, label: asset.name, kind: t('资产'), icon: asset.kind === 'audio' ? 'music' : asset.kind === 'video' ? 'video' : asset.kind === 'text' ? 'text' : 'image' });
    }
    const listed = new Set(items.map(item => item.id));
    for (const frame of doc.frames) {
      items.push({ id: frame.id, label: frame.title, kind: t('分组'), icon: 'group' });
    }
    for (const node of doc.nodes) {
      if (listed.has(node.id)) continue;
      const text = typeof node.data.title === 'string' && node.data.title
        ? node.data.title
        : typeof node.data.text === 'string' && node.data.text
          ? node.data.text.slice(0, 28)
          : node.type;
      items.push({ id: node.id, label: text, kind: t('画布节点'), icon: 'doc' });
    }
    if (!q) return items.slice(0, 24);
    return items.filter(item => `${item.label} ${item.kind}`.toLowerCase().includes(q)).slice(0, 30);
  }, [query, open, mode, project, locale]);

  const commands = useMemo(() => {
    if (!open || mode !== 'command') return [];
    const q = query.trim().toLowerCase();
    const list = [
      { id: 'arrange', label: t('整理画布'), icon: 'grid', disabled: locked, run: () => { onEnsureCanvasVisible(); requestAnimationFrame(() => canvasHandleRef.current?.arrange()); } },
      { id: 'fit', label: t('全图概览'), icon: 'fit', disabled: false, run: () => { onEnsureCanvasVisible(); requestAnimationFrame(() => canvasHandleRef.current?.fit()); } },
      { id: 'zoom-100', label: t('画布 100%'), icon: 'focus', disabled: false, run: () => { onEnsureCanvasVisible(); requestAnimationFrame(() => canvasHandleRef.current?.zoom(1)); } },
      { id: 'group', label: t('选中节点分组'), icon: 'group', disabled: locked, run: () => { onEnsureCanvasVisible(); requestAnimationFrame(() => canvasHandleRef.current?.groupSelection()); } },
      { id: 'immersive', label: t('沉浸画布模式'), icon: 'maximize', disabled: false, run: () => { onEnsureCanvasVisible(); onToggleImmersive(); } },
      ...(onToggleUiStyle ? [{ id: 'toggle-ui-style', label: uiStyle === 'modern' ? t('切换经典界面') : t('切换现代界面'), icon: 'layers', disabled: false, run: onToggleUiStyle }] : []),
      { id: 'panel-media', label: t('打开模型与素材生成'), icon: 'spark', disabled: false, run: () => onOpenPanel('media') },
      { id: 'panel-audio', label: t('打开声音与配音'), icon: 'music', disabled: false, run: () => onOpenPanel('audio') },
      { id: 'panel-previz', label: t('打开白模预演'), icon: 'cube', disabled: false, run: () => onOpenPanel('previz') },
      { id: 'panel-source', label: t('打开源码编辑器'), icon: 'code', disabled: false, run: () => onOpenPanel('source') },
      { id: 'export', label: t('导出成片'), icon: 'download', disabled: busy, run: onExport },
      ...defaultCanvasRegistry.listCommands().map(command => ({
        id: `plugin:${command.id}`,
        label: command.label(),
        icon: command.icon,
        disabled: command.group === 'navigate' ? false : locked || (command.group === 'export' && busy),
        run: () => { onEnsureCanvasVisible(); requestAnimationFrame(() => canvasHandleRef.current?.runCommand(command.id)); },
      })),
    ];
    if (!q) return list;
    return list.filter(cmd => cmd.label.toLowerCase().includes(q));
  }, [query, open, mode, locked, busy, locale, registryVersion, canvasHandleRef, onEnsureCanvasVisible, onToggleImmersive, uiStyle, onToggleUiStyle, onOpenPanel, onExport]);

  if (!open) return null;

  return (
    <div
      className="vs-word-panel vs-cmd-palette"
      data-menu-material=""
      role="dialog"
      aria-label={t('用文字修改')}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="vs-word-head">
        <SegmentedControl
          compact
          label={t('命令模式')}
          value={mode}
          onChange={onModeChange}
          options={[
            { value: 'word', label: t('用文字修改') },
            { value: 'node', label: t('添加节点') },
            { value: 'jump', label: t('跳转定位') },
            { value: 'command', label: t('画布命令') },
          ]}
        />
        <IconButton icon="close" label={t('关闭')} onClick={onClose} />
      </div>

      {mode === 'word' && (
        <>
          <div className="vs-cmd-scope-row">
            <SegmentedControl
              compact
              label={t('修改范围')}
              value={editScope}
              onChange={onEditScope}
              options={[
                { value: 'shot', label: t('当前镜头'), disabled: !selectedShot },
                { value: 'film', label: t('整部影片') },
              ]}
            />
          </div>
          <h3>{editScope === 'shot' && selectedShot ? t('修改「{value0}」', { value0: selectedShot.title }) : t('继续打磨整部影片')}</h3>
          <p>{editScope === 'shot' ? t('用一句话改变这个镜头，保留其他镜头。') : t('统一调整整片风格、文字或节奏。')}</p>
          <textarea
            ref={wordRef}
            rows={3}
            placeholder={t('例如：标题从左侧滑入，图片缓慢放大，整体改成奶油色。')}
            value={instruction}
            onChange={e => onInstruction(e.target.value)}
            onKeyDown={e => {
              if (!e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                if (canModify) onModify();
              }
            }}
          />
          <div className="vs-word-foot">
            <small>{hasModel ? t('⌘ Enter 提交') : t('先选择一个 DSH 模型，再开始生成。')}</small>
            <Button
              variant="primary"
              icon="spark"
              disabled={!canModify}
              onClick={onModify}
            >
              {editScope === 'shot' ? t('修改这个镜头') : t('修改整部影片')}
            </Button>
          </div>
        </>
      )}

      {mode !== 'word' && (
        <div className="vs-cmd-search-body">
          <input
            ref={searchRef}
            type="search"
            className="vs-cmd-search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={mode === 'node' ? t('搜索并添加画布节点…') : mode === 'jump' ? t('搜索镜头、资产、分组或节点…') : t('搜索画布与工程命令…')}
            onKeyDown={e => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (mode === 'node' && nodeItems[0]) {
                addNode(nodeItems[0].type);
              } else if (mode === 'jump' && jumpItems[0]) {
                onSelectAndFocus(jumpItems[0].id);
                onClose();
              } else if (mode === 'command' && commands[0] && !commands[0].disabled) {
                commands[0].run();
                onClose();
              }
            }}
          />
          <div className="vs-cmd-list">
            {mode === 'node' && nodeItems.map(plugin => (
              <button
                key={plugin.type}
                type="button"
                className="vs-cmd-item"
                disabled={locked}
                onClick={() => addNode(plugin.type)}
              >
                <Icon name={plugin.icon} size={15} />
                <span>
                  <strong>{plugin.title()}</strong>
                  {plugin.description && <small>{plugin.description()}</small>}
                </span>
              </button>
            ))}
            {mode === 'jump' && jumpItems.map(item => (
              <button
                key={item.id}
                type="button"
                className="vs-cmd-item"
                onClick={() => {
                  onSelectAndFocus(item.id);
                  onClose();
                }}
              >
                <Icon name={item.icon} size={15} />
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.kind}</small>
                </span>
              </button>
            ))}
            {mode === 'command' && commands.map(cmd => (
              <button
                key={cmd.id}
                type="button"
                className="vs-cmd-item"
                disabled={cmd.disabled}
                onClick={() => {
                  cmd.run();
                  onClose();
                }}
              >
                <Icon name={cmd.icon} size={15} />
                <span><strong>{cmd.label}</strong></span>
              </button>
            ))}
            {mode === 'node' && !nodeItems.length && <p className="vs-ic-empty">{t('没有匹配的节点')}</p>}
            {mode === 'jump' && !jumpItems.length && <p className="vs-ic-empty">{t('没有匹配的目标')}</p>}
            {mode === 'command' && !commands.length && <p className="vs-ic-empty">{t('没有匹配的命令')}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
