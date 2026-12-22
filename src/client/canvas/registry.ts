import { isPortCompatible } from '../../core/canvas.ts';
import type {
  CanvasCommandPlugin, CanvasNodeCategory, CanvasNodePlugin, CanvasNodeQuickAction, CanvasPluginPack,
  CanvasPortKind, CanvasRuntimeContext, CanvasToolPlugin, CanvasToolPointer,
} from '../../shared/canvas-plugin-sdk.ts';
import type { CanvasDocumentV1, CanvasNodeRecord, CanvasPortDirection, CanvasPortSpec } from '../../shared/canvas-types.ts';
import type { VideoProject } from '../../shared/types.ts';

const categories = ['spatial', 'asset', 'storyboard', 'ai', 'code3d', 'review'];
const portKinds = ['shot', 'image', 'video', 'audio', 'text', 'prompt', 'depth', 'any'];
const edgeRoles = ['asset', 'reference', 'first_frame', 'last_frame', 'sequence', 'data'];
const builtinTools = new Set(['select', 'hand', 'frame', 'note', 'comment']);
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]*$/.test(id) && !['__proto__', 'prototype', 'constructor'].includes(id);
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const size = (value: unknown): value is { width: number; height: number } => record(value) && typeof value.width === 'number' && Number.isFinite(value.width) && value.width > 0 && typeof value.height === 'number' && Number.isFinite(value.height) && value.height > 0;
const optional = (value: unknown, type: 'function' | 'boolean' | 'string') => value === undefined || typeof value === type;

function assertRegistration(condition: unknown, message: string): asserts condition {
  if (!condition) throw new TypeError(`Invalid Canvas plugin: ${message}`);
}

function validateNode(plugin: CanvasNodePlugin<any>): void {
  assertRegistration(record(plugin) && validId(plugin.type), 'node type');
  assertRegistration(categories.includes(plugin.category) && typeof plugin.title === 'function' && text(plugin.icon), `${plugin.type} metadata`);
  assertRegistration(size(plugin.defaultSize) && (plugin.minSize === undefined || (size(plugin.minSize) && plugin.minSize.width <= plugin.defaultSize.width && plugin.minSize.height <= plugin.defaultSize.height)), `${plugin.type} size`);
  assertRegistration(typeof plugin.ports === 'function' && typeof plugin.renderCard === 'function' && optional(plugin.defaultData, 'function') && optional(plugin.description, 'function') && optional(plugin.quickActions, 'function'), `${plugin.type} callbacks`);
  assertRegistration(optional(plugin.creatable, 'boolean') && optional(plugin.resizable, 'boolean') && (plugin.searchKeywords === undefined || Array.isArray(plugin.searchKeywords) && plugin.searchKeywords.every(text)), `${plugin.type} options`);
}

function validateTool(tool: CanvasToolPlugin): void {
  assertRegistration(record(tool) && validId(tool.id) && !builtinTools.has(tool.id), 'tool ID (built-in tool IDs are reserved)');
  assertRegistration(typeof tool.label === 'function' && text(tool.icon) && Number.isFinite(tool.order) && optional(tool.shortcut, 'string') && optional(tool.cursor, 'string'), `${tool.id} metadata`);
  assertRegistration(optional(tool.onPointerDown, 'function') && optional(tool.onActivate, 'function') && (!tool.onActivate || !!tool.onPointerDown), `${tool.id} callbacks`);
}

function validateCommand(command: CanvasCommandPlugin): void {
  assertRegistration(record(command) && validId(command.id), 'command ID');
  assertRegistration(typeof command.label === 'function' && text(command.icon) && ['edit', 'canvas', 'navigate', 'export'].includes(command.group) && optional(command.description, 'function') && optional(command.shortcut, 'string') && typeof command.run === 'function', `${command.id} metadata or callbacks`);
}

function validatePorts(ports: unknown): CanvasPortSpec[] {
  const ids = new Set<string>();
  assertRegistration(Array.isArray(ports), 'ports must return an array');
  return Array.from(ports, port => {
    assertRegistration(record(port) && validId(port.id) && text(port.label) && !ids.has(port.id), 'port ID or label (IDs must be unique)');
    assertRegistration((port.direction === 'input' || port.direction === 'output') && portKinds.includes(port.kind as string) && optional(port.multiple, 'boolean') && (port.role === undefined || edgeRoles.includes(port.role as string)), `port ${port.id} schema`);
    ids.add(port.id);
    return { ...port } as unknown as CanvasPortSpec;
  });
}

function safeCallback<T>(label: string, fallback: T, callback: () => T): T {
  try { return callback(); } catch (error) {
    console.warn(`[Canvas plugin] ${label}`, error);
    return fallback;
  }
}

function safeText(label: string, fallback: string, callback: () => string): () => string {
  return () => safeCallback(label, fallback, () => {
    const value = callback();
    assertRegistration(text(value), `${label} must return text`);
    return value;
  });
}

function execute(label: string, ctx: CanvasRuntimeContext, callback: () => void | Promise<void>): boolean {
  const report = (error: unknown) => {
    console.warn(`[Canvas plugin] ${label}`, error);
    ctx.notify(`${label}: ${error instanceof Error ? error.message : String(error)}`, 'error');
  };
  try {
    Promise.resolve(callback()).catch(report);
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

function prepareNode(plugin: CanvasNodePlugin<any>): CanvasNodePlugin<any> {
  validateNode(plugin);
  const { type, title, description, defaultData, ports, quickActions } = plugin;
  return {
    ...plugin,
    defaultSize: { ...plugin.defaultSize },
    minSize: plugin.minSize && { ...plugin.minSize },
    title: safeText(`${type}.title`, type, title),
    description: description && safeText(`${type}.description`, '', description),
    defaultData: defaultData && (() => safeCallback(`${type}.defaultData`, {}, () => {
      const data = defaultData();
      assertRegistration(record(data), `${type}.defaultData must return a record`);
      return data;
    })),
    ports: (...args) => safeCallback(`${type}.ports`, [], () => validatePorts(ports(...args))),
    quickActions: quickActions && ((node, ctx) => safeCallback(`${type}.quickActions`, [], () => {
      const actions = quickActions(node, ctx);
      const ids = new Set<string>();
      assertRegistration(Array.isArray(actions), `${type}.quickActions must return an array`);
      return actions.map(action => {
        assertRegistration(record(action) && validId(action.id) && !ids.has(action.id) && text(action.label) && text(action.icon) && optional(action.disabled, 'boolean') && optional(action.danger, 'boolean') && typeof action.onSelect === 'function', `${type}.quickActions schema`);
        ids.add(action.id);
        return { ...action, onSelect: () => { if (!action.disabled) execute(`${type}.${action.id}`, ctx, action.onSelect); } } as CanvasNodeQuickAction;
      });
    })),
  };
}

function prepareTool(tool: CanvasToolPlugin): CanvasToolPlugin {
  validateTool(tool);
  // Legacy metadata-only registrations remain discoverable for existing registry callers.
  if (!tool.onPointerDown) return tool;
  return { ...tool, label: safeText(`${tool.id}.label`, tool.id, tool.label) };
}

function prepareCommand(command: CanvasCommandPlugin): CanvasCommandPlugin {
  validateCommand(command);
  return { ...command, label: safeText(`${command.id}.label`, command.id, command.label), description: command.description && safeText(`${command.id}.description`, '', command.description) };
}

function prepareEntries<T>(entries: T[] | undefined, prepare: (entry: T) => T, id: (entry: T) => string): T[] {
  assertRegistration(entries === undefined || Array.isArray(entries), 'pack entries must be arrays');
  const seen = new Set<string>();
  return Array.from(entries ?? [], entry => {
    const prepared = prepare(entry);
    assertRegistration(!seen.has(id(prepared)), `duplicate ID ${id(prepared)} within pack`);
    seen.add(id(prepared));
    return prepared;
  });
}

/** Live client registry. Separate registrations may override an ID; disposing restores the previous registration. */
export class CanvasPluginRegistry {
  private packs = new Map<string, { pack: CanvasPluginPack; dispose: () => void }>();
  private nodes = new Map<string, CanvasNodePlugin<any>>();
  private tools = new Map<string, CanvasToolPlugin>();
  private commands = new Map<string, CanvasCommandPlugin>();
  private nodeRegistrations = new Map<string, { value: CanvasNodePlugin<any> }[]>();
  private toolRegistrations = new Map<string, { value: CanvasToolPlugin }[]>();
  private commandRegistrations = new Map<string, { value: CanvasCommandPlugin }[]>();
  private activations = new Set<{ tool: CanvasToolPlugin; dispose: () => void }>();
  private listeners = new Set<() => void>();
  private version = 0;

  getVersion = (): number => this.version;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private emit(): void {
    this.version++;
    for (const activation of [...this.activations]) {
      if (this.tools.get(activation.tool.id) !== activation.tool) activation.dispose();
    }
    for (const listener of [...this.listeners]) safeCallback('registry listener', undefined, listener);
  }

  registerPack(pack: CanvasPluginPack): () => void {
    assertRegistration(record(pack) && validId(pack.id) && typeof pack.name === 'function', 'pack ID or name');
    const id = pack.id;
    const prepared = {
      ...pack,
      name: safeText(`${id}.name`, id, pack.name),
      nodes: prepareEntries(pack.nodes, prepareNode, node => node.type),
      tools: prepareEntries(pack.tools, prepareTool, tool => tool.id),
      commands: prepareEntries(pack.commands, prepareCommand, command => command.id),
    };
    // All validation precedes mutation; replacement publishes one coherent registry version.
    this.packs.get(id)?.dispose();
    const disposers = [
      ...prepared.nodes.map(node => this.registerEntry(this.nodes, this.nodeRegistrations, node.type, node)),
      ...prepared.tools.map(tool => this.registerEntry(this.tools, this.toolRegistrations, tool.id, tool)),
      ...prepared.commands.map(command => this.registerEntry(this.commands, this.commandRegistrations, command.id, command)),
    ];
    const registration = { pack: prepared, dispose: () => disposers.forEach(dispose => dispose()) };
    this.packs.set(id, registration);
    this.emit();
    return () => { if (this.packs.get(id) === registration) this.unregisterPack(id); };
  }

  unregisterPack(packId: string): void {
    const pack = this.packs.get(packId);
    if (!pack) return;
    this.packs.delete(packId);
    pack.dispose();
    this.emit();
  }

  private registerEntry<T>(active: Map<string, T>, registrations: Map<string, { value: T }[]>, id: string, value: T): () => boolean {
    const entries = registrations.get(id) ?? [];
    const entry = { value };
    entries.push(entry);
    registrations.set(id, entries);
    active.set(id, value);
    return () => {
      const index = entries.indexOf(entry);
      if (index < 0) return false;
      entries.splice(index, 1);
      if (entries.length) active.set(id, entries[entries.length - 1]!.value);
      else { active.delete(id); registrations.delete(id); }
      return true;
    };
  }

  registerNode(plugin: CanvasNodePlugin<any>): () => void {
    const dispose = this.registerEntry(this.nodes, this.nodeRegistrations, plugin.type, prepareNode(plugin));
    this.emit();
    return () => { if (dispose()) this.emit(); };
  }

  registerTool(tool: CanvasToolPlugin): () => void {
    const dispose = this.registerEntry(this.tools, this.toolRegistrations, tool.id, prepareTool(tool));
    this.emit();
    return () => { if (dispose()) this.emit(); };
  }

  registerCommand(command: CanvasCommandPlugin): () => void {
    const dispose = this.registerEntry(this.commands, this.commandRegistrations, command.id, prepareCommand(command));
    this.emit();
    return () => { if (dispose()) this.emit(); };
  }

  getNode(type: string): CanvasNodePlugin<any> | undefined { return this.nodes.get(type); }
  getTool(id: string): CanvasToolPlugin | undefined { return this.tools.get(id); }

  listNodes(category?: CanvasNodeCategory, options: { creatableOnly?: boolean } = {}): CanvasNodePlugin<any>[] {
    return [...this.nodes.values()].filter(node => (!category || node.category === category) && (!options.creatableOnly || node.creatable !== false));
  }

  listTools(): CanvasToolPlugin[] { return [...this.tools.values()].sort((a, b) => a.order - b.order); }
  listCommands(): CanvasCommandPlugin[] { return [...this.commands.values()]; }
  listPacks(): CanvasPluginPack[] { return [...this.packs.values()].map(entry => entry.pack); }

  activateTool(id: string, ctx: CanvasRuntimeContext): () => void {
    const tool = this.tools.get(id);
    if (!tool?.onPointerDown || ctx.locked) return () => {};
    const cleanup = safeCallback(`${id}.onActivate`, undefined, () => tool.onActivate?.(ctx));
    const activation = { tool, dispose: () => {
      if (!this.activations.delete(activation)) return;
      if (typeof cleanup === 'function') safeCallback(`${id}.cleanup`, undefined, cleanup);
    } };
    this.activations.add(activation);
    if (this.tools.get(id) !== tool) activation.dispose();
    return activation.dispose;
  }

  runTool(id: string, ctx: CanvasRuntimeContext, point: CanvasToolPointer): boolean {
    const tool = this.tools.get(id);
    if (!tool?.onPointerDown || ctx.locked || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
    return execute(`${id}.onPointerDown`, ctx, () => tool.onPointerDown!(ctx, point));
  }

  runCommand(id: string, ctx: CanvasRuntimeContext): boolean {
    const command = this.commands.get(id);
    if (!command || (ctx.locked && command.group !== 'navigate')) return false;
    return execute(`${id}.run`, ctx, () => command.run(ctx));
  }

  /** Find creatable node plugins with an opposite-direction compatible port. */
  compatibleNodesForPort(sourceKind: CanvasPortKind, sourceDirection: CanvasPortDirection, canvas: CanvasDocumentV1, project: VideoProject): { plugin: CanvasNodePlugin<any>; portId: string; portLabel: string }[] {
    const wantedDir: CanvasPortDirection = sourceDirection === 'output' ? 'input' : 'output';
    const matches: { plugin: CanvasNodePlugin<any>; portId: string; portLabel: string }[] = [];
    for (const plugin of this.listNodes(undefined, { creatableOnly: true })) {
      const sample: CanvasNodeRecord = {
        id: '__probe__', type: plugin.type, x: 0, y: 0,
        width: plugin.defaultSize.width, height: plugin.defaultSize.height, data: plugin.defaultData?.() ?? {},
      };
      const hit = plugin.ports(sample, canvas, project).find(port => port.direction === wantedDir && (sourceDirection === 'output' ? isPortCompatible(sourceKind, port.kind) : isPortCompatible(port.kind, sourceKind)));
      if (hit) matches.push({ plugin, portId: hit.id, portLabel: hit.label });
    }
    return matches;
  }
}

export const defaultCanvasRegistry = new CanvasPluginRegistry();
