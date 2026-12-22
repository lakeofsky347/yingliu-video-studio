import { isPortCompatible } from '../../core/canvas.ts';
import type {
  CanvasCommandPlugin,
  CanvasNodeCategory,
  CanvasNodePlugin,
  CanvasPluginPack,
  CanvasPortKind,
  CanvasToolPlugin,
} from '../../shared/canvas-plugin-sdk.ts';
import type { CanvasDocumentV1, CanvasNodeRecord, CanvasPortDirection } from '../../shared/canvas-types.ts';
import type { VideoProject } from '../../shared/types.ts';

/**
 * Dynamic registry for infinite-canvas node packs, tools and commands.
 * Supports live registration/unregistration from built-in packs or external DSH plugins.
 */
export class CanvasPluginRegistry {
  private packs = new Map<string, CanvasPluginPack>();
  private nodes = new Map<string, CanvasNodePlugin<any>>();
  private tools = new Map<string, CanvasToolPlugin>();
  private commands = new Map<string, CanvasCommandPlugin>();
  private listeners = new Set<() => void>();
  private version = 0;

  getVersion = (): number => this.version;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    this.version++;
    for (const listener of [...this.listeners]) listener();
  }

  registerPack(pack: CanvasPluginPack): () => void {
    this.packs.set(pack.id, pack);
    for (const node of pack.nodes ?? []) this.nodes.set(node.type, node);
    for (const tool of pack.tools ?? []) this.tools.set(tool.id, tool);
    for (const cmd of pack.commands ?? []) this.commands.set(cmd.id, cmd);
    this.emit();
    return () => this.unregisterPack(pack.id);
  }

  unregisterPack(packId: string): void {
    const pack = this.packs.get(packId);
    if (!pack) return;
    this.packs.delete(packId);
    for (const node of pack.nodes ?? []) this.nodes.delete(node.type);
    for (const tool of pack.tools ?? []) this.tools.delete(tool.id);
    for (const cmd of pack.commands ?? []) this.commands.delete(cmd.id);
    this.emit();
  }

  registerNode(plugin: CanvasNodePlugin<any>): () => void {
    this.nodes.set(plugin.type, plugin);
    this.emit();
    return () => {
      if (this.nodes.get(plugin.type) === plugin) {
        this.nodes.delete(plugin.type);
        this.emit();
      }
    };
  }

  registerTool(tool: CanvasToolPlugin): () => void {
    this.tools.set(tool.id, tool);
    this.emit();
    return () => {
      if (this.tools.get(tool.id) === tool) {
        this.tools.delete(tool.id);
        this.emit();
      }
    };
  }

  registerCommand(command: CanvasCommandPlugin): () => void {
    this.commands.set(command.id, command);
    this.emit();
    return () => {
      if (this.commands.get(command.id) === command) {
        this.commands.delete(command.id);
        this.emit();
      }
    };
  }

  getNode(type: string): CanvasNodePlugin<any> | undefined {
    return this.nodes.get(type);
  }

  listNodes(category?: CanvasNodeCategory, options: { creatableOnly?: boolean } = {}): CanvasNodePlugin<any>[] {
    const all = [...this.nodes.values()];
    return all.filter(node => {
      if (category && node.category !== category) return false;
      if (options.creatableOnly && node.creatable === false) return false;
      return true;
    });
  }

  listTools(): CanvasToolPlugin[] {
    return [...this.tools.values()].sort((a, b) => a.order - b.order);
  }

  listCommands(): CanvasCommandPlugin[] {
    return [...this.commands.values()];
  }

  listPacks(): CanvasPluginPack[] {
    return [...this.packs.values()];
  }

  /**
   * Find creatable node plugins that expose at least one compatible port in the
   * opposite direction — powers Figma/Weavy-style drop-wire-to-create menus.
   */
  compatibleNodesForPort(
    sourceKind: CanvasPortKind,
    sourceDirection: CanvasPortDirection,
    canvas: CanvasDocumentV1,
    project: VideoProject,
  ): { plugin: CanvasNodePlugin<any>; portId: string; portLabel: string }[] {
    const wantedDir: CanvasPortDirection = sourceDirection === 'output' ? 'input' : 'output';
    const matches: { plugin: CanvasNodePlugin<any>; portId: string; portLabel: string }[] = [];
    for (const plugin of this.nodes.values()) {
      if (plugin.creatable === false) continue;
      const sample: CanvasNodeRecord = {
        id: '__probe__',
        type: plugin.type,
        x: 0,
        y: 0,
        width: plugin.defaultSize.width,
        height: plugin.defaultSize.height,
        data: plugin.defaultData ? plugin.defaultData() : {},
      };
      const ports = plugin.ports(sample, canvas, project);
      const hit = ports.find(port => {
        if (port.direction !== wantedDir) return false;
        return sourceDirection === 'output'
          ? isPortCompatible(sourceKind, port.kind)
          : isPortCompatible(port.kind, sourceKind);
      });
      if (hit) matches.push({ plugin, portId: hit.id, portLabel: hit.label });
    }
    return matches;
  }
}

export const defaultCanvasRegistry = new CanvasPluginRegistry();
