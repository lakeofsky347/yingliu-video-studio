import { useSyncExternalStore, type RefObject } from 'react';
import type { CanvasRuntimeContext } from '../shared/canvas-plugin-sdk.ts';
import type { Asset, Shot, StudioSnapshot, VideoProject } from '../shared/types.ts';
import { InfiniteCanvas, type CanvasToolId, type InfiniteCanvasHandle } from './canvas/InfiniteCanvas.tsx';
import { defaultCanvasRegistry } from './canvas/registry.ts';
import { CommandPalette, type PaletteMode } from './CommandPalette.tsx';
import type { StudioController, StudioState } from './controller.ts';
import { t, useLocale, systemMessage } from './i18n.ts';
import { Button, Icon, IconButton } from './icons.tsx';
import { targetLabel } from './output-settings.tsx';
import { Preview } from './Preview.tsx';
import { SegmentedControl } from './SegmentedControl.tsx';
import type { Playhead } from './playhead-store.ts';

export type StageMode = 'monitor' | 'canvas' | 'split';
export type StageLayout = 'wide' | 'medium' | 'narrow';

export function Stage({
  project,
  snapshot,
  state,
  controller,
  playhead,
  layout,
  stageMode,
  onStageMode,
  assetsOpen,
  onToggleAssets,
  onOutputSettings,
  duration,
  selectedShot,
  locked,
  busy,
  graphCheck,
  canvasHandleRef,
  assetUrl,
  shotThumbs,
  activeTool,
  onToolChange,
  immersive,
  onToggleImmersive,
  uiStyle,
  floatingPanes,
  onToggleUiStyle,
  onCanvasChange,
  onGraphRemoved,
  onImportFiles,
  onOpenShotSource,
  onOpenWordEdit,
  onOpenPanel,
  onRequestExport,
  onNotify,
  onConfirmAction,
  onOpenSession,
  onAddShot,
  onRefreshPreview,
  onConnectOrder,
  ordered,
  wordOpen,
  onWordOpen,
  paletteMode,
  onPaletteMode,
  editScope,
  onEditScope,
  instruction,
  onInstruction,
  onModify,
}: {
  project: VideoProject;
  snapshot: StudioSnapshot;
  state: StudioState;
  controller: StudioController;
  playhead: Playhead;
  layout: StageLayout;
  stageMode: StageMode;
  onStageMode: (mode: StageMode) => void;
  assetsOpen: boolean;
  onToggleAssets: () => void;
  onOutputSettings: () => void;
  duration: number;
  selectedShot?: Shot;
  locked: boolean;
  busy: boolean;
  graphCheck: { ok: boolean; errors: string[] } | null;
  canvasHandleRef: RefObject<InfiniteCanvasHandle>;
  assetUrl: (asset: Asset) => string;
  shotThumbs: Record<string, string>;
  activeTool: CanvasToolId;
  onToolChange: (tool: CanvasToolId) => void;
  immersive: boolean;
  onToggleImmersive: () => void;
  uiStyle: 'modern' | 'classic';
  floatingPanes: boolean;
  onToggleUiStyle: () => void;
  onCanvasChange: (next: VideoProject, offerUndo?: boolean) => boolean | void;
  onGraphRemoved: (removal: { shots: string[]; assets: { name: string; links: number }[] }) => void;
  onImportFiles: (files: FileList | File[]) => void;
  onOpenShotSource: (shotId: string) => void;
  onOpenWordEdit: (shotId?: string) => void;
  onOpenPanel: CanvasRuntimeContext['openPanel'];
  onRequestExport: () => void;
  onNotify: (message: string, tone?: 'info' | 'success' | 'warning' | 'error') => void;
  onConfirmAction: CanvasRuntimeContext['confirmAction'];
  onOpenSession?: (sessionId: string) => void;
  onAddShot: () => void;
  onRefreshPreview: () => void;
  onConnectOrder: (ids: string[]) => void;
  ordered: Shot[];
  wordOpen: boolean;
  onWordOpen: (open: boolean) => void;
  paletteMode: PaletteMode;
  onPaletteMode: (mode: PaletteMode) => void;
  editScope: 'shot' | 'film';
  onEditScope: (scope: 'shot' | 'film') => void;
  instruction: string;
  onInstruction: (value: string) => void;
  onModify: () => void;
}) {
  useLocale();
  useSyncExternalStore(defaultCanvasRegistry.subscribe, defaultCanvasRegistry.getVersion, defaultCanvasRegistry.getVersion);
  const pluginTools = defaultCanvasRegistry.listTools().filter(tool => !!tool.onPointerDown);
  const canvasVisible = stageMode !== 'monitor';
  const durationOff = Math.abs(duration - project.targetDuration) > Math.max(1, project.targetDuration * 0.1);

  const canvasOverlay = (
    <>
      <div className="vs-ic-dock" role="toolbar" aria-label={t('画布工具')}>
        <button
          type="button"
          className={activeTool === 'select' ? 'is-active' : undefined}
          title={t('选择工具 · V')}
          aria-label={t('选择工具')}
          aria-pressed={activeTool === 'select'}
          onClick={() => onToolChange('select')}
        >
          <Icon name="cursor" size={15} />
        </button>
        <button
          type="button"
          className={activeTool === 'hand' ? 'is-active' : undefined}
          title={t('抓手平移 · H')}
          aria-label={t('抓手工具')}
          aria-pressed={activeTool === 'hand'}
          onClick={() => onToolChange('hand')}
        >
          <Icon name="hand" size={15} />
        </button>
        <i />
        <button
          type="button"
          title={t('添加画布节点')}
          aria-label={t('添加节点')}
          disabled={locked}
          onClick={() => canvasHandleRef.current?.openQuickAdd()}
        >
          <Icon name="plus" size={15} />
        </button>
        <button
          type="button"
          className={activeTool === 'frame' ? 'is-active' : undefined}
          title={t('框选分组 · F')}
          aria-label={t('分组框')}
          aria-pressed={activeTool === 'frame'}
          disabled={locked}
          onClick={() => onToolChange('frame')}
        >
          <Icon name="group" size={15} />
        </button>
        <button
          type="button"
          className={activeTool === 'note' ? 'is-active' : undefined}
          title={t('添加便签 · N')}
          aria-label={t('便签')}
          aria-pressed={activeTool === 'note'}
          disabled={locked}
          onClick={() => onToolChange('note')}
        >
          <Icon name="doc" size={15} />
        </button>
        <button
          type="button"
          className={activeTool === 'comment' ? 'is-active' : undefined}
          title={t('添加批注 · C')}
          aria-label={t('批注')}
          aria-pressed={activeTool === 'comment'}
          disabled={locked}
          onClick={() => onToolChange('comment')}
        >
          <Icon name="comment" size={15} />
        </button>
        {pluginTools.length > 0 && <i />}
        {pluginTools.map(tool => (
          <button
            key={tool.id}
            type="button"
            className={activeTool === tool.id ? 'is-active' : undefined}
            title={tool.shortcut ? `${tool.label()} · ${tool.shortcut}` : tool.label()}
            aria-label={tool.label()}
            aria-pressed={activeTool === tool.id}
            disabled={locked}
            onClick={() => onToolChange(tool.id)}
          >
            <Icon name={tool.icon} size={15} />
          </button>
        ))}
        <i />
        <button
          type="button"
          className={immersive ? 'is-active' : undefined}
          title={immersive ? t('退出沉浸画布') : t('沉浸画布模式')}
          aria-label={immersive ? t('退出沉浸画布') : t('沉浸画布模式')}
          aria-pressed={immersive}
          onClick={onToggleImmersive}
        >
          <Icon name={immersive ? 'collapse' : 'maximize'} size={15} />
        </button>
      </div>
      {graphCheck && !graphCheck.ok && (
        <div className="vs-chain-note" role="status">
          <Icon name="warning" />
          <span>
            <strong>{t('主链待连接')}</strong>
            {systemMessage(graphCheck.errors[0])}
          </span>
          <Button size="sm" disabled={locked} onClick={() => onConnectOrder(ordered.map(s => s.id))}>
            {t('按时间线顺序连接')}
          </Button>
        </div>
      )}
    </>
  );

  return (
    <section className="vs-stage" data-mode={stageMode} aria-label={t('舞台')}>
      <div className="vs-stage-toolbar">
        <div className="vs-stage-left">
          {layout !== 'wide' && <IconButton icon="sidebar" label={t('资产库')} active={assetsOpen} onClick={onToggleAssets} />}
          <SegmentedControl
            className="vs-stage-modes"
            label={t('舞台视图')}
            value={stageMode}
            onChange={onStageMode}
            options={([
              ['monitor', 'monitor', t('监视器')],
              ['canvas', 'graph', t('分镜画布')],
              ['split', 'split', t('分栏')],
            ] as const)
              .filter(([mode]) => !(layout === 'narrow' && mode === 'split'))
              .map(([value, icon, label]) => ({ value, icon, label }))}
          />
          <button type="button" className="vs-format-chip" aria-label={t('打开输出设定')} title={t('输出设定')} onClick={onOutputSettings}>
            {targetLabel(project.target)}
          </button>
          <span className={`vs-duration ${durationOff ? 'is-off' : ''}`} title={t('/ 目标 {value0} 秒', { value0: project.targetDuration })}>
            <strong>{duration.toFixed(1)}s</strong>
            <small>/ {project.targetDuration}s</small>
          </span>
        </div>
        <div className="vs-stage-right">
          <IconButton icon="undo" label={t('撤销 · Ctrl/Cmd Z')} disabled={!state.canUndo || locked} onClick={controller.undo} />
          <IconButton icon="redo" label={t('重做 · Ctrl/Cmd Shift Z')} disabled={!state.canRedo || locked} onClick={controller.redo} />
          {canvasVisible && (
            <>
              <span className="vs-separator" />
              <IconButton icon="group" label={t('选中节点分组')} disabled={locked} onClick={() => canvasHandleRef.current?.groupSelection()} />
              <IconButton icon="grid" label={t('整理画布')} disabled={locked} onClick={() => canvasHandleRef.current?.arrange()} />
            </>
          )}
          <Button icon="plus" size="sm" disabled={locked} onClick={onAddShot} title={selectedShot ? t('在选中镜头后添加') : t('添加镜头')}>
            {t('镜头')}
          </Button>
          <span className="vs-separator" />
          <IconButton icon="refresh" label={t('检查资源并刷新预览')} disabled={busy || !!state.previewing || !graphCheck?.ok} onClick={onRefreshPreview} />
          <button
            type="button"
            className="vs-style-chip"
            aria-label={t('切换界面风格')}
            aria-pressed={uiStyle === 'modern'}
            title={uiStyle === 'modern' ? t('当前：现代液态玻璃 · 点击切换经典界面') : t('当前：经典工作台 · 点击切换现代界面')}
            onClick={onToggleUiStyle}
          >
            <Icon name="layers" size={13} />
            <span>{uiStyle === 'modern' ? t('现代') : t('经典')}</span>
          </button>
          <button
            type="button"
            className={`vs-word-trigger ${wordOpen ? 'is-active' : ''}`}
            aria-expanded={wordOpen}
            onClick={() => {
              onPaletteMode('word');
              onWordOpen(!wordOpen);
            }}
            title={t('用文字修改') + ' · ⌘K'}
          >
            <Icon name="spark" />
            <span>{t('用文字修改')}</span>
            <kbd>⌘K</kbd>
          </button>
        </div>
      </div>
      <div className="vs-stage-body">
        <div className="vs-stage-monitor" aria-hidden={stageMode === 'canvas' || undefined}>
          <Preview
            key={project.id}
            snapshot={snapshot}
            project={project}
            selectedShot={selectedShot}
            controller={controller}
            transport={playhead}
            focusFrame={state.focusFrame}
            focusSerial={state.focusSerial}
            busy={busy}
            syncing={state.saving || state.dirty || !!state.previewing}
            visible={stageMode !== 'canvas'}
          />
        </div>
        <div className="vs-stage-canvas" aria-hidden={stageMode === 'monitor' || undefined}>
          <InfiniteCanvas
            ref={canvasHandleRef}
            project={project}
            scheme={state.scheme}
            uiStyle={uiStyle}
            insetForPanes={floatingPanes && stageMode === 'canvas' && !immersive}
            viewportLayout={stageMode === 'split' ? 'split' : layout}
            visible={canvasVisible}
            selectedId={state.selected}
            locked={locked}
            playhead={playhead}
            assetUrl={assetUrl}
            shotThumbs={shotThumbs}
            activeAgents={snapshot.activeAgents ?? []}
            activeTool={activeTool}
            onToolChange={onToolChange}
            onSelect={controller.select}
            onChange={onCanvasChange}
            onRemoved={onGraphRemoved}
            onImportFiles={onImportFiles}
            onOpenShotSource={onOpenShotSource}
            onOpenWordEdit={onOpenWordEdit}
            onOpenPanel={onOpenPanel}
            onRequestExport={onRequestExport}
            onNotify={onNotify}
            onConfirmAction={onConfirmAction}
            onApiCall={async (endpoint, payload) => {
              if (controller.getSnapshot().snapshot?.project?.id !== project.id) throw new Error(t('工程已切换，请重新发起操作'));
              return controller.api.call(endpoint, payload);
            }}
            onRefreshProject={async () => {
              if (controller.getSnapshot().snapshot?.project?.id !== project.id) return false;
              return controller.refreshMediaProject();
            }}
            onMediaCommand={(endpoint, payload, refresh) => controller.mediaCommand(endpoint, { ...payload, projectId: project.id }, refresh)}
            onOpenSession={onOpenSession}
            overlay={canvasOverlay}
          />
        </div>
        <CommandPalette
          key={project.id}
          open={wordOpen}
          mode={paletteMode}
          onModeChange={onPaletteMode}
          onClose={() => onWordOpen(false)}
          project={project}
          selectedShot={selectedShot}
          editScope={editScope}
          onEditScope={onEditScope}
          instruction={instruction}
          onInstruction={onInstruction}
          onModify={onModify}
          busy={busy}
          locked={locked}
          hasModel={!!state.route.model}
          canvasHandleRef={canvasHandleRef}
          onEnsureCanvasVisible={() => {
            if (stageMode === 'monitor') onStageMode('canvas');
          }}
          onSelectAndFocus={id => {
            controller.select(id);
            if (stageMode === 'monitor') onStageMode(layout === 'narrow' ? 'canvas' : 'split');
            requestAnimationFrame(() => canvasHandleRef.current?.focus(id));
          }}
          onToggleImmersive={onToggleImmersive}
          uiStyle={uiStyle}
          onToggleUiStyle={onToggleUiStyle}
          onOpenPanel={onOpenPanel}
          onExport={onRequestExport}
        />
      </div>
    </section>
  );
}
