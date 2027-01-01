import { Ionicons } from '@expo/vector-icons';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ToolCard } from '@/components/ToolCard';
import { AppLayout, AppTheme, DesignTokens } from '@/constants/theme';
import {
  TOOL_CATEGORIES,
  TOOLS,
  type ToolCategoryId,
  type ToolDefinition,
} from '@/constants/tools';
import { formatProvenanceHomeBadge } from '@/lib/build-provenance/buildProvenance';
import { getRuntimeBuildProvenance } from '@/lib/build-provenance/runtimeProvenance';
import { getFormFactorBadgeLabel } from '@/lib/responsive/layoutMath';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  computeToolCompatibilityNote,
  filterAndSortTools,
  recordRecentToolId,
  togglePinnedToolId,
} from '@/lib/tools/toolIndex';
import {
  matchesDesignSystemQuickJumpQuery,
  matchesSettingsQuickJumpQuery,
} from '@/lib/settings/settingsModel';
import {
  loadToolHubPreferences,
  saveToolHubPreferences,
  subscribeToolHubPreferences,
} from '@/lib/tools/toolPreferences';

type CategoryPillOption = {
  id: ToolCategoryId;
  label: string;
  accentColor: string;
};

type WebKeyEventLike = {
  key?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  target?: {
    tagName?: string;
    isContentEditable?: boolean;
  } | null;
  preventDefault?: () => void;
};

type WebWindowLike = {
  addEventListener: (
    type: string,
    listener: (event: WebKeyEventLike) => void,
  ) => void;
  removeEventListener: (
    type: string,
    listener: (event: WebKeyEventLike) => void,
  ) => void;
};

function isEditableTarget(target: WebKeyEventLike['target']): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

const ALL_CATEGORY_OPTIONS: readonly CategoryPillOption[] = [
  { id: 'all', label: '全部', accentColor: AppTheme.accent },
  ...TOOL_CATEGORIES.map((category) => ({
    id: category.id,
    label: category.label,
    accentColor: category.accentColor,
  })),
];

export default function HomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const searchInputRef = useRef<TextInputInstance | null>(null);
  const searchFocusedRef = useRef(false);

  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] =
    useState<ToolCategoryId>('all');
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [searchFocused, setSearchFocused] = useState(false);
  const [gridContainerWidth, setGridContainerWidth] = useState(0);

  const queryRef = useRef(query);
  queryRef.current = query;

  const buildProvenance = useMemo(() => getRuntimeBuildProvenance(), []);

  const refreshToolPreferences = useCallback(async () => {
    const prefs = await loadToolHubPreferences();
    setPinnedIds((prev) =>
      prev.length === prefs.pinnedIds.length &&
      prev.every((id, idx) => id === prefs.pinnedIds[idx])
        ? prev
        : prefs.pinnedIds,
    );
    setRecentIds((prev) =>
      prev.length === prefs.recentIds.length &&
      prev.every((id, idx) => id === prefs.recentIds[idx])
        ? prev
        : prefs.recentIds,
    );
  }, []);

  useEffect(() => {
    let active = true;
    void loadToolHubPreferences().then((prefs) => {
      if (!active) return;
      setPinnedIds(prefs.pinnedIds);
      setRecentIds(prefs.recentIds);
    });
    const unsub = subscribeToolHubPreferences((prefs) => {
      if (!active) return;
      setPinnedIds(prefs.pinnedIds);
      setRecentIds(prefs.recentIds);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshToolPreferences();
    }, [refreshToolPreferences]),
  );

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const maybeWindow = (globalThis as { window?: WebWindowLike }).window;
    if (!maybeWindow?.addEventListener) return;

    const handleKeyDown = (event: WebKeyEventLike) => {
      const key = event.key ?? '';
      if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === 'k') {
        event.preventDefault?.();
        searchInputRef.current?.focus();
        return;
      }
      if (key === '/' && !isEditableTarget(event.target)) {
        event.preventDefault?.();
        searchInputRef.current?.focus();
        return;
      }
      if (key === 'Escape' && (searchFocusedRef.current || queryRef.current)) {
        setQuery('');
        searchInputRef.current?.blur();
      }
    };

    maybeWindow.addEventListener('keydown', handleKeyDown);
    return () => {
      maybeWindow.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const persistPreferences = useCallback(
    (nextPinned: string[], nextRecent: string[]) => {
      void saveToolHubPreferences({
        pinnedIds: nextPinned,
        recentIds: nextRecent,
      });
    },
    [],
  );

  const handleTogglePin = useCallback(
    (toolId: string) => {
      setPinnedIds((current) => {
        const nextPinned = togglePinnedToolId(current, toolId);
        persistPreferences(nextPinned, recentIds);
        return nextPinned;
      });
    },
    [persistPreferences, recentIds],
  );

  const handleRecordOpen = useCallback(
    (toolId: string) => {
      setRecentIds((current) => {
        const nextRecent = recordRecentToolId(current, toolId, 6);
        persistPreferences(pinnedIds, nextRecent);
        return nextRecent;
      });
    },
    [persistPreferences, pinnedIds],
  );

  const handleQuickOpen = useCallback(
    (tool: ToolDefinition) => {
      handleRecordOpen(tool.id);
      router.push(tool.route as Href);
    },
    [handleRecordOpen, router],
  );

  const handleResetFilters = useCallback(() => {
    setQuery('');
    setSelectedCategory('all');
  }, []);

  const handleSectionsLayout = useCallback((event: LayoutChangeEvent) => {
    const nextWidth = Math.floor(event.nativeEvent.layout.width);
    setGridContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth));
  }, []);

  const indexResult = useMemo(
    () =>
      filterAndSortTools(TOOLS, {
        query,
        category: selectedCategory,
        pinnedIds,
        recentIds,
      }),
    [query, selectedCategory, pinnedIds, recentIds],
  );

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const recentOnlyItems = useMemo(
    () => indexResult.recentItems.filter((item) => !pinnedSet.has(item.id)),
    [indexResult.recentItems, pinnedSet],
  );

  const showQuickAccess =
    !indexResult.hasActiveFilter &&
    (indexResult.pinnedItems.length > 0 || recentOnlyItems.length > 0);

  const showGroupedSections = !indexResult.hasActiveFilter;

  const nativeTools = useMemo(
    () => indexResult.items.filter((tool) => tool.kind === 'native-tool'),
    [indexResult.items],
  );
  const labProjects = useMemo(
    () => indexResult.items.filter((tool) => tool.kind === 'personal-project'),
    [indexResult.items],
  );

  const cols = layout.homeGridColumns;
  const gridGap = layout.isExpanded ? 16 : 14;
  const fallbackWidth = Math.max(
    0,
    layout.contentMaxWidth - layout.horizontalPadding * 2,
  );
  const effectiveWidth =
    gridContainerWidth > 0 ? gridContainerWidth : fallbackWidth;
  const cardWidth =
    cols > 1
      ? Math.max(0, Math.floor((effectiveWidth - gridGap * (cols - 1)) / cols))
      : undefined;

  const showSettingsQuickJump = useMemo(
    () => matchesSettingsQuickJumpQuery(query),
    [query],
  );
  const showDesignSystemQuickJump = useMemo(
    () => matchesDesignSystemQuickJumpQuery(query),
    [query],
  );

  const formFactorLabel = getFormFactorBadgeLabel(
    layout.formFactor,
    layout.breakpoint,
  );

  const renderToolItems = (items: readonly ToolDefinition[]) => {
    if (cols === 1) {
      return (
        <View style={styles.toolList}>
          {items.map((tool) => (
            <ToolCard
              key={tool.id}
              tool={tool}
              variant="list"
              pinned={pinnedSet.has(tool.id)}
              onTogglePin={() => handleTogglePin(tool.id)}
              onOpen={() => handleRecordOpen(tool.id)}
              compatibilityNote={computeToolCompatibilityNote(
                tool,
                layout.formFactor,
              )}
            />
          ))}
        </View>
      );
    }

    return (
      <View style={[styles.toolGrid, { gap: gridGap }]}>
        {items.map((tool) => (
          <ToolCard
            key={tool.id}
            tool={tool}
            variant="grid"
            pinned={pinnedSet.has(tool.id)}
            onTogglePin={() => handleTogglePin(tool.id)}
            onOpen={() => handleRecordOpen(tool.id)}
            compatibilityNote={computeToolCompatibilityNote(
              tool,
              layout.formFactor,
            )}
            style={cardWidth ? { width: cardWidth } : undefined}
          />
        ))}
      </View>
    );
  };

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[
        styles.scrollContent,
        {
          paddingTop: insets.top + (layout.isWide ? 28 : 16),
          paddingBottom: insets.bottom + 36,
          paddingHorizontal: layout.horizontalPadding,
        },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <ResponsiveContainer style={styles.containerInner}>
        <View style={[styles.hero, layout.isWide && styles.heroWide]}>
          <View style={[styles.heroBrand, layout.isWide && styles.heroBrandWide]}>
            <View style={styles.heroTitleRow}>
              <Text style={[styles.appName, layout.isWide && styles.appNameWide]}>
                AndyPhoneTool
              </Text>
              {!layout.isWide ? (
                <Pressable
                  onPress={() => router.push('/settings' as Href)}
                  hitSlop={8}
                  style={({ pressed }) => [styles.settingsPill, pressed && styles.pillPressed]}
                  accessibilityRole="button"
                  accessibilityLabel="打开全局设置"
                >
                  <Ionicons name="settings-outline" size={14} color={AppTheme.textPrimary} />
                  <Text style={styles.settingsPillText}>设置</Text>
                </Pressable>
              ) : null}
            </View>
            <Text style={styles.subtitle}>
              跨端个人工具箱 · 手机 / 平板 / Mac
            </Text>
            <View style={styles.heroBadges}>
              <View style={styles.formFactorPill}>
                <Ionicons
                  name={
                    layout.formFactor === 'mac'
                      ? 'laptop-outline'
                      : layout.formFactor === 'tablet'
                        ? 'tablet-portrait-outline'
                        : layout.formFactor === 'web'
                          ? 'globe-outline'
                          : 'phone-portrait-outline'
                  }
                  size={12}
                  color={AppTheme.accent}
                />
                <Text style={styles.formFactorText}>{formFactorLabel}</Text>
              </View>

              {buildProvenance ? (
                <Pressable
                  style={({ pressed }) => [
                    styles.provenancePill,
                    buildProvenance.dirty && styles.provenancePillDirty,
                    pressed && styles.pillPressed,
                  ]}
                  onPress={() => router.push('/tools/device-info')}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="查看构建溯源与设备信息"
                >
                  <View
                    style={[
                      styles.provenanceDot,
                      {
                        backgroundColor:
                          buildProvenance.variant === 'release'
                            ? AppTheme.success
                            : AppTheme.accent,
                      },
                    ]}
                  />
                  <Text style={styles.provenanceText} numberOfLines={1}>
                    {formatProvenanceHomeBadge(buildProvenance)}
                  </Text>
                  <Ionicons
                    name="chevron-forward"
                    size={12}
                    color={AppTheme.textSecondary}
                  />
                </Pressable>
              ) : null}
            </View>
          </View>

          <View style={[styles.heroActions, layout.isWide && styles.heroActionsWide]}>
            <View
              style={[
                styles.searchWrap,
                layout.isWide && styles.searchWrapWide,
                searchFocused && styles.searchWrapFocused,
              ]}
            >
              <Ionicons
                name="search-outline"
                size={18}
                color={searchFocused ? AppTheme.accent : AppTheme.textSecondary}
              />
              <TextInput
                ref={searchInputRef}
                value={query}
                onChangeText={setQuery}
                onFocus={() => {
                  searchFocusedRef.current = true;
                  setSearchFocused(true);
                }}
                onBlur={() => {
                  searchFocusedRef.current = false;
                  setSearchFocused(false);
                }}
                placeholder="搜索工具、标签或关键词..."
                placeholderTextColor={AppTheme.textSecondary}
                style={styles.searchInput}
                returnKeyType="search"
                autoCorrect={false}
                autoCapitalize="none"
                accessibilityLabel="搜索工具"
              />
              {query.length > 0 ? (
                <Pressable
                  onPress={() => setQuery('')}
                  hitSlop={10}
                  style={({ pressed }) => [
                    styles.searchClearBtn,
                    pressed && styles.pillPressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="清空搜索"
                >
                  <Ionicons
                    name="close-circle"
                    size={18}
                    color={AppTheme.textSecondary}
                  />
                </Pressable>
              ) : Platform.OS === 'web' ? (
                <View style={styles.shortcutBadge}>
                  <Text style={styles.shortcutText}>⌘K</Text>
                </View>
              ) : null}
            </View>
            {layout.isWide ? (
              <Pressable
                onPress={() => router.push('/settings' as Href)}
                hitSlop={8}
                style={({ pressed }) => [styles.settingsPill, styles.settingsPillWide, pressed && styles.pillPressed]}
                accessibilityRole="button"
                accessibilityLabel="打开全局设置"
              >
                <Ionicons name="settings-outline" size={15} color={AppTheme.textPrimary} />
                <Text style={styles.settingsPillText}>设置</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.categoryBar}
          style={styles.categoryScroll}
        >
          {ALL_CATEGORY_OPTIONS.map((category) => {
            const active = selectedCategory === category.id;
            const count = indexResult.categoryCounts[category.id];
            return (
              <Pressable
                key={category.id}
                onPress={() => setSelectedCategory(category.id)}
                style={({ pressed }) => [
                  styles.categoryPill,
                  active && {
                    backgroundColor: 'rgba(77, 163, 255, 0.14)',
                    borderColor: category.accentColor,
                  },
                  pressed && styles.pillPressed,
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                {category.id !== 'all' ? (
                  <View
                    style={[
                      styles.categoryDot,
                      {
                        backgroundColor: category.accentColor,
                        opacity: active ? 1 : 0.72,
                      },
                    ]}
                  />
                ) : null}
                <Text
                  style={[
                    styles.categoryLabel,
                    active && styles.categoryLabelActive,
                  ]}
                >
                  {category.label}
                </Text>
                <View
                  style={[
                    styles.categoryCountPill,
                    active && styles.categoryCountPillActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.categoryCountText,
                      active && styles.categoryCountTextActive,
                    ]}
                  >
                    {count}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>

        {showQuickAccess ? (
          <View style={styles.quickAccessBlock}>
            <View style={styles.quickAccessHeader}>
              <Ionicons
                name="flash-outline"
                size={13}
                color={AppTheme.accentWarm}
              />
              <Text style={styles.quickAccessTitle}>常用直达 / 最近使用</Text>
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.quickAccessRow}
            >
              {indexResult.pinnedItems.map((tool) => (
                <Pressable
                  key={`pin-${tool.id}`}
                  onPress={() => handleQuickOpen(tool)}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={`打开置顶工具 ${tool.title}`}
                  style={({ pressed }) => [
                    styles.quickChip,
                    styles.quickChipPinned,
                    pressed && styles.pillPressed,
                  ]}
                >
                  <Ionicons name="pin" size={12} color={AppTheme.accentWarm} />
                  <Text style={styles.quickChipText} numberOfLines={1}>
                    {tool.title}
                  </Text>
                </Pressable>
              ))}
              {recentOnlyItems.map((tool) => (
                <Pressable
                  key={`recent-${tool.id}`}
                  onPress={() => handleQuickOpen(tool)}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={`打开最近使用工具 ${tool.title}`}
                  style={({ pressed }) => [
                    styles.quickChip,
                    pressed && styles.pillPressed,
                  ]}
                >
                  <Ionicons
                    name="time-outline"
                    size={13}
                    color={AppTheme.textSecondary}
                  />
                  <Text style={styles.quickChipText} numberOfLines={1}>
                    {tool.title}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}

        <View style={styles.sectionsWrap} onLayout={handleSectionsLayout}>
          {showSettingsQuickJump ? (
            <Pressable
              onPress={() => router.push('/settings' as Href)}
              style={({ pressed }) => [styles.settingsJumpBanner, pressed && styles.pillPressed]}
              accessibilityRole="button"
              accessibilityLabel="前往全局设置中心"
            >
              <View style={styles.settingsJumpIconWrap}>
                <Ionicons name="settings-outline" size={18} color={AppTheme.accent} />
              </View>
              <View style={styles.settingsJumpBody}>
                <Text style={styles.settingsJumpTitle}>前往全局设置中心</Text>
                <Text style={styles.settingsJumpSub} numberOfLines={1}>
                  图片缓存配额、NAS 共享会话、相册偏好、浮窗与诊断设置
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={AppTheme.accent} />
            </Pressable>
          ) : null}
          {showDesignSystemQuickJump ? (
            <Pressable
              onPress={() => router.push('/tools/design-system' as Href)}
              style={({ pressed }) => [styles.settingsJumpBanner, pressed && styles.pillPressed]}
              accessibilityRole="button"
              accessibilityLabel="前往 Design Tokens 与组件规范"
            >
              <View style={styles.settingsJumpIconWrap}>
                <Ionicons name="color-palette-outline" size={18} color={AppTheme.accent} />
              </View>
              <View style={styles.settingsJumpBody}>
                <Text style={styles.settingsJumpTitle}>Design Tokens 与组件规范预览</Text>
                <Text style={styles.settingsJumpSub} numberOfLines={1}>
                  调色板、可交互 vs 只读视觉规范及组件实时沙盒
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={AppTheme.accent} />
            </Pressable>
          ) : null}
          {indexResult.items.length === 0 ? (
            <View style={styles.emptyCard}>
              <View style={styles.emptyIconWrap}>
                <Ionicons
                  name="search-outline"
                  size={26}
                  color={AppTheme.textSecondary}
                />
              </View>
              <Text style={styles.emptyTitle}>未找到匹配的工具</Text>
              <Text style={styles.emptyDesc}>
                试试更换关键词、减少筛选词，或切回「全部」分类浏览。
              </Text>
              <Pressable
                style={({ pressed }) => [
                  styles.clearFilterBtn,
                  pressed && styles.pillPressed,
                ]}
                onPress={handleResetFilters}
              >
                <Text style={styles.clearFilterBtnText}>清空筛选</Text>
              </Pressable>
            </View>
          ) : showGroupedSections ? (
            <>
              {nativeTools.length > 0 ? (
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <View style={styles.sectionTitleRow}>
                      <Text style={styles.sectionTitle}>核心工具</Text>
                      <Text style={styles.sectionCount}>
                        {nativeTools.length}
                      </Text>
                    </View>
                    <Text style={styles.sectionSubtitle}>
                      日常随手工具、影像 NAS 与系统网络诊断
                    </Text>
                  </View>
                  {renderToolItems(nativeTools)}
                </View>
              ) : null}

              {labProjects.length > 0 ? (
                <View style={styles.section}>
                  <View style={styles.sectionHeader}>
                    <View style={styles.sectionTitleRow}>
                      <Text style={[styles.sectionTitle, styles.sectionTitleLab]}>
                        兴趣实验室 · 个人项目
                      </Text>
                      <Text style={styles.sectionCount}>
                        {labProjects.length}
                      </Text>
                    </View>
                    <Text style={styles.sectionSubtitle}>
                      离线模拟与独立专题，可持续挂载更多自研项目
                    </Text>
                  </View>
                  {renderToolItems(labProjects)}
                </View>
              ) : null}
            </>
          ) : (
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <View style={styles.sectionTitleRow}>
                  <Text style={styles.sectionTitle}>筛选结果</Text>
                  <Text style={styles.sectionCount}>
                    {indexResult.items.length} 项
                  </Text>
                </View>
                <Pressable
                  onPress={handleResetFilters}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="重置筛选"
                  style={({ pressed }) => pressed && styles.pillPressed}
                >
                  <Text style={styles.resetLink}>重置</Text>
                </Pressable>
              </View>
              {renderToolItems(indexResult.items)}
            </View>
          )}
        </View>

        <View style={styles.extensionCard}>
          <View style={styles.extensionIconWrap}>
            <Ionicons
              name="information-circle-outline"
              size={22}
              color={AppTheme.textSecondary}
            />
          </View>
          <View style={styles.extensionContent}>
            <View style={styles.extensionTitleRow}>
              <Text style={styles.extensionTitle}>扩展个人项目</Text>
              <View style={styles.extensionCountPill}>
                <Text style={styles.extensionCountText}>
                  已收录 {indexResult.totalAvailableCount} 个项目
                </Text>
              </View>
            </View>
            <Text style={styles.extensionDesc}>
              在 <Text style={styles.codeInline}>src/constants/tools.ts</Text> 注册元数据，并在{' '}
              <Text style={styles.codeInline}>src/app/tools/</Text> 添加页面即可自动接入首页索引与多端网格。
            </Text>
          </View>
        </View>
      </ResponsiveContainer>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  scrollContent: {
    flexGrow: 1,
  },
  containerInner: {
    gap: 20,
  },
  hero: {
    gap: 16,
  },
  heroWide: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 24,
  },
  heroBrand: {
    gap: 6,
  },
  heroBrandWide: {
    flex: 1,
    minWidth: 0,
  },
  heroTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  heroActions: {
    width: '100%',
  },
  heroActionsWide: {
    width: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  settingsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  settingsPillWide: {
    height: 46,
    paddingHorizontal: 14,
    borderRadius: 14,
  },
  settingsPillText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  settingsJumpBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: AppLayout.toolCardRadius,
    backgroundColor: 'rgba(77, 163, 255, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(77, 163, 255, 0.35)',
  },
  settingsJumpIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: 'rgba(77, 163, 255, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingsJumpBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  settingsJumpTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  settingsJumpSub: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  appName: {
    color: AppTheme.textPrimary,
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: -0.6,
  },
  appNameWide: {
    fontSize: 34,
  },
  subtitle: {
    color: AppTheme.textSecondary,
    fontSize: 14,
  },
  heroBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 6,
  },
  formFactorPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeAccentBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DesignTokens.readOnly.hairlineBorder,
  },
  formFactorText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  provenancePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  provenancePillDirty: {
    borderColor: 'rgba(255, 179, 71, 0.55)',
  },
  provenanceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  provenanceText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 46,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  searchWrapWide: {
    width: 320,
    minWidth: 240,
  },
  searchWrapFocused: {
    borderColor: AppTheme.accent,
    backgroundColor: AppTheme.surfaceElevated,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    color: AppTheme.textPrimary,
    fontSize: 14,
    paddingVertical: 0,
  },
  searchClearBtn: {
    padding: 2,
  },
  shortcutBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: AppTheme.surfaceElevated,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  shortcutText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  categoryScroll: {
    marginHorizontal: -2,
  },
  categoryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
    paddingVertical: 2,
  },
  categoryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  categoryDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  categoryLabel: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  categoryLabelActive: {
    color: AppTheme.textPrimary,
  },
  categoryCountPill: {
    minWidth: 20,
    height: 18,
    paddingHorizontal: 6,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surfaceElevated,
  },
  categoryCountPillActive: {
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  categoryCountText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  categoryCountTextActive: {
    color: AppTheme.textPrimary,
  },
  pillPressed: {
    opacity: 0.8,
  },
  quickAccessBlock: {
    gap: 10,
  },
  quickAccessHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  quickAccessTitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  quickAccessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  quickChipPinned: {
    borderColor: 'rgba(255, 179, 71, 0.35)',
    backgroundColor: 'rgba(255, 179, 71, 0.08)',
  },
  quickChipText: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    maxWidth: 150,
  },
  sectionsWrap: {
    gap: 28,
    width: '100%',
  },
  section: {
    gap: 12,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sectionTitle: {
    color: AppTheme.textPrimary,
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  sectionTitleLab: {
    color: '#FF9E7F',
  },
  sectionCount: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  sectionSubtitle: {
    color: AppTheme.textSecondary,
    fontSize: 12,
  },
  resetLink: {
    color: AppTheme.accent,
    fontSize: 13,
    fontWeight: '600',
  },
  toolList: {
    gap: 12,
  },
  toolGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'stretch',
  },
  emptyCard: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 44,
    paddingHorizontal: 24,
    borderRadius: AppLayout.toolCardRadius,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    gap: 10,
  },
  emptyIconWrap: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surfaceElevated,
  },
  emptyTitle: {
    color: AppTheme.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  emptyDesc: {
    color: AppTheme.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  clearFilterBtn: {
    marginTop: 6,
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: AppTheme.accent,
  },
  clearFilterBtnText: {
    color: '#0F1117',
    fontSize: 13,
    fontWeight: '700',
  },
  extensionCard: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
    padding: 16,
    borderRadius: AppLayout.toolCardRadius,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
  },
  extensionIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: AppTheme.surfaceElevated,
    flexShrink: 0,
  },
  extensionContent: {
    flex: 1,
    minWidth: 0,
    gap: 5,
  },
  extensionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  extensionTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  extensionCountPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    backgroundColor: DesignTokens.readOnly.badgeNeutralBg,
  },
  extensionCountText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  extensionDesc: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  codeInline: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontFamily: Platform.select({
      ios: 'Menlo',
      android: 'monospace',
      default: 'monospace',
    }),
  },
});
