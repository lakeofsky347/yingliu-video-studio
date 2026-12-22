import { Component, type ReactNode } from 'react';
import type { CanvasNodePlugin, CanvasNodeRenderProps } from '../../shared/canvas-plugin-sdk.ts';
import { t } from '../i18n.ts';

/** Canvas-local letter or digit shortcuts with an exact set of modifiers. */
export function matchesCanvasShortcut(shortcut: string | undefined, event: KeyboardEvent): boolean {
  if (!shortcut || event.isComposing) return false;
  const parts = shortcut.toLowerCase().split('+').map(part => part.trim());
  const key = parts.pop();
  if (!key || !/^[a-z0-9]$/.test(key) || key !== event.key.toLowerCase()) return false;
  const allowed = ['ctrl', 'meta', 'alt', 'shift', 'mod'];
  if (new Set(parts).size !== parts.length || parts.some(part => !allowed.includes(part))) return false;
  const mod = parts.includes('mod');
  if (mod && (parts.includes('ctrl') || parts.includes('meta') || event.ctrlKey === event.metaKey)) return false;
  if (!mod && (event.ctrlKey !== parts.includes('ctrl') || event.metaKey !== parts.includes('meta'))) return false;
  if (event.altKey !== parts.includes('alt') || event.shiftKey !== parts.includes('shift')) return false;
  // Preserve studio actions and browser-standard clipboard shortcuts.
  if ((event.ctrlKey || event.metaKey) && ['c', 'v', 'd', 'k', 'z', 's'].includes(key)) return false;
  return true;
}

interface CardProps {
  plugin: CanvasNodePlugin<any>;
  card: CanvasNodeRenderProps;
}

// Invoke the plugin within the boundary's descendant, so both callback errors and
// React component render errors are isolated to the individual card.
function PluginCard({ plugin, card }: CardProps) {
  return <>{plugin.renderCard(card) as ReactNode}</>;
}

export class CanvasPluginCard extends Component<CardProps, { plugin: CanvasNodePlugin<any>; failed: boolean }> {
  state = { plugin: this.props.plugin, failed: false };

  static getDerivedStateFromProps(props: CardProps, state: { plugin: CanvasNodePlugin<any>; failed: boolean }) {
    return props.plugin !== state.plugin ? { plugin: props.plugin, failed: false } : null;
  }

  static getDerivedStateFromError() { return { failed: true }; }

  componentDidCatch(error: Error) {
    console.warn(`[Canvas plugin] ${this.props.plugin.type}.renderCard`, error);
  }

  render() {
    if (this.state.failed) return <div role="alert" className="vs-ic-fallback"><strong>{t('节点插件无法显示')}</strong><small>{this.props.plugin.type}</small></div>;
    return <PluginCard key={this.props.plugin.type} {...this.props} />;
  }
}
