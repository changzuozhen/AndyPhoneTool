/**
 * 工具索引筛选、排序、最近使用与平台适配提示（纯 TypeScript，零 React/RN 依赖，供 Node 单测直引）。
 */
import type {
  ToolCategoryId,
  ToolDefinition,
  ToolPlatform,
} from '../../constants/tools';
import type { RuntimeFormFactor } from '../responsive/layoutMath';

export type ToolFilterOptions = {
  query?: string;
  category?: ToolCategoryId;
  pinnedIds?: readonly string[];
  recentIds?: readonly string[];
};

export type ToolCompatibilityNote = {
  label: string;
  tone: 'ideal' | 'compatible' | 'mobile-first';
};

export type ToolIndexResult = {
  items: ToolDefinition[];
  pinnedItems: ToolDefinition[];
  recentItems: ToolDefinition[];
  categoryCounts: Record<ToolCategoryId, number>;
  totalAvailableCount: number;
  hasActiveFilter: boolean;
};

function normalizeTokens(query: string | undefined): string[] {
  if (!query) return [];
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function buildSearchHaystack(tool: ToolDefinition): string {
  const parts: string[] = [
    tool.id,
    tool.title,
    tool.description,
    ...tool.tags,
  ];
  if (tool.keywords?.length) parts.push(...tool.keywords);
  if (tool.sourceRepo) parts.push(tool.sourceRepo);
  return parts.join(' ').toLowerCase();
}

function matchesTokens(tool: ToolDefinition, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const haystack = buildSearchHaystack(tool);
  return tokens.every((token) => haystack.includes(token));
}

function createEmptyCategoryCounts(): Record<ToolCategoryId, number> {
  return {
    all: 0,
    utilities: 0,
    'media-nas': 0,
    diagnostics: 0,
    labs: 0,
  };
}

function mapFormFactorToPlatform(formFactor: RuntimeFormFactor): ToolPlatform {
  switch (formFactor) {
    case 'mac':
      return 'mac';
    case 'tablet':
      return 'ipad';
    case 'web':
      return 'web';
    default:
      return 'ios';
  }
}

export function resolveRecentTools(
  tools: readonly ToolDefinition[],
  recentIds: readonly string[],
  limit = 4,
): ToolDefinition[] {
  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  if (safeLimit === 0 || recentIds.length === 0) return [];

  const toolById = new Map<string, ToolDefinition>();
  for (const tool of tools) {
    if (tool.available) {
      toolById.set(tool.id, tool);
    }
  }

  const seen = new Set<string>();
  const resolved: ToolDefinition[] = [];
  for (const id of recentIds) {
    if (seen.has(id)) continue;
    const tool = toolById.get(id);
    if (!tool) continue;
    seen.add(id);
    resolved.push(tool);
    if (resolved.length >= safeLimit) break;
  }
  return resolved;
}

export function filterAndSortTools(
  tools: readonly ToolDefinition[],
  options: ToolFilterOptions = {},
): ToolIndexResult {
  const category: ToolCategoryId = options.category ?? 'all';
  const tokens = normalizeTokens(options.query);
  const pinnedIds = options.pinnedIds ?? [];
  const recentIds = options.recentIds ?? [];

  const availableTools = tools.filter((tool) => tool.available);
  const categoryCounts = createEmptyCategoryCounts();
  categoryCounts.all = availableTools.length;
  for (const tool of availableTools) {
    categoryCounts[tool.category] += 1;
  }

  const pinnedOrder = new Map<string, number>();
  for (const id of pinnedIds) {
    if (!pinnedOrder.has(id)) {
      pinnedOrder.set(id, pinnedOrder.size);
    }
  }

  const pinnedItems: ToolDefinition[] = [];
  const availableById = new Map<string, ToolDefinition>();
  for (const tool of availableTools) {
    availableById.set(tool.id, tool);
  }
  for (const id of pinnedOrder.keys()) {
    const tool = availableById.get(id);
    if (tool) pinnedItems.push(tool);
  }

  const recentItems = resolveRecentTools(availableTools, recentIds);

  const filtered = availableTools.filter((tool) => {
    if (category !== 'all' && tool.category !== category) return false;
    return matchesTokens(tool, tokens);
  });

  const pinnedMatches: ToolDefinition[] = [];
  const regularMatches: ToolDefinition[] = [];
  for (const tool of filtered) {
    if (pinnedOrder.has(tool.id)) {
      pinnedMatches.push(tool);
    } else {
      regularMatches.push(tool);
    }
  }

  pinnedMatches.sort(
    (a, b) => (pinnedOrder.get(a.id) ?? 0) - (pinnedOrder.get(b.id) ?? 0),
  );

  return {
    items: [...pinnedMatches, ...regularMatches],
    pinnedItems,
    recentItems,
    categoryCounts,
    totalAvailableCount: availableTools.length,
    hasActiveFilter: category !== 'all' || tokens.length > 0,
  };
}

export function computeToolCompatibilityNote(
  tool: ToolDefinition,
  formFactor: RuntimeFormFactor,
): ToolCompatibilityNote {
  if (tool.mobilePrimary && (formFactor === 'mac' || formFactor === 'web')) {
    return { label: '移动端最佳', tone: 'mobile-first' };
  }
  if (
    tool.kind === 'personal-project' &&
    (formFactor === 'mac' || formFactor === 'tablet' || formFactor === 'web')
  ) {
    return { label: '大屏完整体验', tone: 'ideal' };
  }
  const platform = mapFormFactorToPlatform(formFactor);
  if (tool.platforms.includes(platform)) {
    return { label: '全功能适配', tone: 'ideal' };
  }
  return { label: '兼容运行', tone: 'compatible' };
}

export function togglePinnedToolId(
  pinnedIds: readonly string[],
  toolId: string,
): string[] {
  const normalized = toolId.trim();
  const deduped: string[] = [];
  for (const id of pinnedIds) {
    if (id && !deduped.includes(id)) {
      deduped.push(id);
    }
  }
  if (!normalized) return deduped;
  if (deduped.includes(normalized)) {
    return deduped.filter((id) => id !== normalized);
  }
  return [...deduped, normalized];
}

export function recordRecentToolId(
  recentIds: readonly string[],
  toolId: string,
  maxItems = 6,
): string[] {
  const safeMax = Number.isFinite(maxItems)
    ? Math.max(0, Math.floor(maxItems))
    : 0;
  if (safeMax === 0) return [];
  const normalized = toolId.trim();
  const next: string[] = [];
  if (normalized) {
    next.push(normalized);
  }
  for (const id of recentIds) {
    if (!id || next.includes(id)) continue;
    next.push(id);
    if (next.length >= safeMax) break;
  }
  return next.slice(0, safeMax);
}
