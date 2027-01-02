import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AppTheme, DesignTokens } from '@/constants/theme';
import {
  SETTINGS_DOMAIN_NODES,
  getSettingsDomainsBySide,
  type SettingsDomainId,
  type SettingsDomainMatch,
  type SettingsDomainNode,
  type SettingsDomainSearchResult,
} from '@/lib/settings/settingsMapModel';

export type SettingsDomainBadgeTone = 'neutral' | 'accent' | 'success' | 'warn' | 'danger';

export interface SettingsDomainLiveState {
  statusText: string;
  badgeText?: string;
  badgeTone?: SettingsDomainBadgeTone;
}

export interface SettingsMindMapProps {
  isWide: boolean;
  liveStates: Record<SettingsDomainId, SettingsDomainLiveState>;
  searchResult: SettingsDomainSearchResult;
  onSelectDomain: (domain: SettingsDomainNode) => void;
}

function getBadgeColors(tone: SettingsDomainBadgeTone | undefined) {
  switch (tone) {
    case 'success':
      return { bg: 'rgba(74,222,128,0.14)', text: AppTheme.success };
    case 'warn':
      return { bg: 'rgba(255,179,71,0.16)', text: AppTheme.accentWarm };
    case 'danger':
      return { bg: 'rgba(255,107,107,0.16)', text: AppTheme.danger };
    case 'accent':
      return { bg: 'rgba(77,163,255,0.16)', text: AppTheme.accent };
    default:
      return { bg: 'rgba(156,163,175,0.14)', text: AppTheme.textSecondary };
  }
}

function MindMapNodeCard({
  domain,
  live,
  matchInfo,
  isFiltered,
  compact,
  onPress,
}: {
  domain: SettingsDomainNode;
  live: SettingsDomainLiveState;
  matchInfo: SettingsDomainMatch | undefined;
  isFiltered: boolean;
  compact: boolean;
  onPress: () => void;
}) {
  const matched = !isFiltered || Boolean(matchInfo);
  const highlighted = isFiltered && Boolean(matchInfo);
  const badgeColors = getBadgeColors(live.badgeTone);

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${domain.title}，${live.statusText}`}
      style={({ pressed }) => [
        styles.nodeCard,
        compact ? styles.nodeCardCompact : styles.nodeCardWide,
        {
          borderColor: highlighted ? domain.accentHex : AppTheme.border,
          backgroundColor: highlighted ? 'rgba(24,33,52,0.96)' : AppTheme.surface,
        },
        !matched && styles.nodeCardDimmed,
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.nodeTopRow}>
        <View
          style={[
            styles.nodeIconWrap,
            { backgroundColor: `${domain.accentHex}22`, borderColor: `${domain.accentHex}44` },
          ]}
        >
          <Ionicons
            name={domain.iconName as keyof typeof Ionicons.glyphMap}
            size={17}
            color={domain.accentHex}
          />
        </View>
        <View style={styles.nodeTopRight}>
          {live.badgeText ? (
            <View style={[styles.badgePill, { backgroundColor: badgeColors.bg }]}>
              <Text style={[styles.badgeText, { color: badgeColors.text }]} numberOfLines={1}>
                {live.badgeText}
              </Text>
            </View>
          ) : null}
          <Ionicons name="chevron-forward" size={14} color={AppTheme.textSecondary} />
        </View>
      </View>

      <Text style={styles.nodeTitle} numberOfLines={1}>
        {domain.title}
      </Text>

      <Text style={styles.nodeStatus} numberOfLines={1}>
        {live.statusText}
      </Text>

      {highlighted && matchInfo && matchInfo.matchedKeywords.length > 0 ? (
        <View style={styles.matchTagsRow}>
          {matchInfo.matchedKeywords.map((kw) => (
            <View
              key={kw}
              style={[styles.matchTag, { backgroundColor: `${domain.accentHex}1F` }]}
            >
              <Text style={[styles.matchTagText, { color: domain.accentHex }]} numberOfLines={1}>
                命中 {kw}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </Pressable>
  );
}

export function SettingsMindMap({
  isWide,
  liveStates,
  searchResult,
  onSelectDomain,
}: SettingsMindMapProps) {
  const matchMap = new Map<SettingsDomainId, SettingsDomainMatch>();
  for (const m of searchResult.matches) {
    matchMap.set(m.domain.id, m);
  }

  if (isWide) {
    const leftNodes = getSettingsDomainsBySide('left');
    const rightNodes = getSettingsDomainsBySide('right');

    return (
      <View style={styles.wideWrap}>
        {/* 左侧分支（3 节点） */}
        <View style={styles.wideColumn}>
          {leftNodes.map((domain) => {
            const matchInfo = matchMap.get(domain.id);
            const active = !searchResult.isFiltered || Boolean(matchInfo);
            return (
              <View key={domain.id} style={styles.wideNodeRow}>
                <View style={styles.wideNodeFlex}>
                  <MindMapNodeCard
                    domain={domain}
                    live={liveStates[domain.id]}
                    matchInfo={matchInfo}
                    isFiltered={searchResult.isFiltered}
                    compact={false}
                    onPress={() => onSelectDomain(domain)}
                  />
                </View>
                <View
                  style={[
                    styles.connectorH,
                    {
                      backgroundColor:
                        searchResult.isFiltered && matchInfo
                          ? domain.accentHex
                          : active
                            ? 'rgba(148,163,184,0.32)'
                            : 'rgba(148,163,184,0.12)',
                    },
                  ]}
                />
              </View>
            );
          })}
        </View>

        {/* 中央星型根节点 */}
        <View style={styles.hubColumn}>
          <View style={styles.hubVerticalSpine} />
          <View style={styles.hubBadge}>
            <View style={styles.hubIconCircle}>
              <Ionicons name="options" size={22} color={AppTheme.accent} />
            </View>
            <Text style={styles.hubTitle}>全局设置</Text>
            <Text style={styles.hubSub}>
              {searchResult.isFiltered
                ? `命中 ${searchResult.matches.length} / 6`
                : '6 大分类总览'}
            </Text>
          </View>
          <View style={styles.hubVerticalSpine} />
        </View>

        {/* 右侧分支（3 节点） */}
        <View style={styles.wideColumn}>
          {rightNodes.map((domain) => {
            const matchInfo = matchMap.get(domain.id);
            const active = !searchResult.isFiltered || Boolean(matchInfo);
            return (
              <View key={domain.id} style={styles.wideNodeRow}>
                <View
                  style={[
                    styles.connectorH,
                    {
                      backgroundColor:
                        searchResult.isFiltered && matchInfo
                          ? domain.accentHex
                          : active
                            ? 'rgba(148,163,184,0.32)'
                            : 'rgba(148,163,184,0.12)',
                    },
                  ]}
                />
                <View style={styles.wideNodeFlex}>
                  <MindMapNodeCard
                    domain={domain}
                    live={liveStates[domain.id]}
                    matchInfo={matchInfo}
                    isFiltered={searchResult.isFiltered}
                    compact={false}
                    onPress={() => onSelectDomain(domain)}
                  />
                </View>
              </View>
            );
          })}
        </View>
      </View>
    );
  }

  // 手机 / 紧凑宽度：顶部中心徽章 + 2×3 辐射网格
  const rows: SettingsDomainNode[][] = [];
  for (let i = 0; i < SETTINGS_DOMAIN_NODES.length; i += 2) {
    rows.push(SETTINGS_DOMAIN_NODES.slice(i, i + 2));
  }

  return (
    <View style={styles.compactWrap}>
      <View style={styles.compactRootRow}>
        <View style={styles.compactHubPill}>
          <Ionicons name="options" size={16} color={AppTheme.accent} />
          <Text style={styles.compactHubText}>6 大设置分类总览</Text>
          <View style={styles.compactHubCount}>
            <Text style={styles.compactHubCountText}>
              {searchResult.isFiltered ? `${searchResult.matches.length}/6` : '6 项'}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.compactStem} />

      <View style={styles.compactGrid}>
        {rows.map((pair, rowIndex) => (
          <View key={rowIndex} style={styles.compactGridRow}>
            {pair.map((domain) => (
              <View key={domain.id} style={styles.compactCell}>
                <MindMapNodeCard
                  domain={domain}
                  live={liveStates[domain.id]}
                  matchInfo={matchMap.get(domain.id)}
                  isFiltered={searchResult.isFiltered}
                  compact
                  onPress={() => onSelectDomain(domain)}
                />
              </View>
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: {
    opacity: 0.82,
    transform: [{ scale: 0.99 }],
  },
  wideWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 0,
    paddingVertical: 6,
  },
  wideColumn: {
    flex: 1,
    gap: 14,
  },
  wideNodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  wideNodeFlex: {
    flex: 1,
  },
  connectorH: {
    width: 24,
    height: 2,
    borderRadius: 1,
  },
  hubColumn: {
    width: 124,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  hubVerticalSpine: {
    width: 2,
    height: 28,
    backgroundColor: 'rgba(77,163,255,0.22)',
    borderRadius: 1,
  },
  hubBadge: {
    width: 118,
    paddingVertical: 14,
    paddingHorizontal: 10,
    borderRadius: 24,
    backgroundColor: 'rgba(18,28,46,0.96)',
    borderWidth: 1.5,
    borderColor: 'rgba(77,163,255,0.45)',
    alignItems: 'center',
    gap: 6,
  },
  hubIconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(77,163,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hubTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '800',
  },
  hubSub: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '600',
  },
  compactWrap: {
    alignItems: 'center',
  },
  compactRootRow: {
    alignItems: 'center',
  },
  compactHubPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(18,28,46,0.96)',
    borderWidth: 1,
    borderColor: 'rgba(77,163,255,0.42)',
  },
  compactHubText: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  compactHubCount: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(77,163,255,0.16)',
  },
  compactHubCountText: {
    color: AppTheme.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  compactStem: {
    width: 2,
    height: 12,
    backgroundColor: 'rgba(77,163,255,0.32)',
  },
  compactGrid: {
    width: '100%',
    gap: 10,
  },
  compactGridRow: {
    flexDirection: 'row',
    gap: 10,
  },
  compactCell: {
    flex: 1,
  },
  nodeCard: {
    borderRadius: 16,
    borderWidth: 1,
    gap: 6,
  },
  nodeCardCompact: {
    padding: 12,
    minHeight: 110,
  },
  nodeCardWide: {
    padding: 14,
    minHeight: 104,
  },
  nodeCardDimmed: {
    opacity: 0.34,
  },
  nodeTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  nodeTopRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 0,
  },
  nodeIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: DesignTokens.radius.sm,
    maxWidth: 92,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  nodeTitle: {
    color: AppTheme.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    marginTop: 2,
  },
  nodeStatus: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 16,
  },
  matchTagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 2,
  },
  matchTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  matchTagText: {
    fontSize: 10,
    fontWeight: '600',
  },
});
