import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  type StyleProp,
  Text,
  View,
  type ViewStyle,
} from 'react-native';

import { photoCullStyles as styles } from '@/components/photo-cull/styles';
import { ActionButton } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import type {
  DeckCompletionActionId,
  DeckCompletionBadgeItem,
  DeckCompletionSummaryModel,
} from '@/lib/photo-cull/cullEngine';

export interface DeckCompletionSummaryCardProps {
  model: DeckCompletionSummaryModel;
  lastActionSummary?: string;
  undoCount: number;
  topUndoBatchSize?: number;
  loadingMore: boolean;
  submitting: boolean;
  onAction: (actionId: DeckCompletionActionId) => void;
  onUndo: () => void;
  containerStyle?: StyleProp<ViewStyle>;
}

function resolveBadgePalette(tone: DeckCompletionBadgeItem['tone']): {
  color: string;
  bg: string;
  border: string;
} {
  switch (tone) {
    case 'warm':
      return {
        color: AppTheme.accentWarm,
        bg: 'rgba(255,179,71,0.14)',
        border: 'rgba(255,179,71,0.45)',
      };
    case 'accent':
      return {
        color: AppTheme.accent,
        bg: 'rgba(77,163,255,0.14)',
        border: 'rgba(77,163,255,0.45)',
      };
    case 'success':
      return {
        color: AppTheme.success,
        bg: 'rgba(74,222,128,0.14)',
        border: 'rgba(74,222,128,0.45)',
      };
    case 'danger':
      return {
        color: AppTheme.danger,
        bg: 'rgba(255,107,107,0.14)',
        border: 'rgba(255,107,107,0.45)',
      };
    default:
      return {
        color: AppTheme.textSecondary,
        bg: 'rgba(255,255,255,0.08)',
        border: 'rgba(255,255,255,0.18)',
      };
  }
}

export function DeckCompletionSummaryCard({
  model,
  lastActionSummary,
  undoCount,
  topUndoBatchSize = 1,
  loadingMore,
  submitting,
  onAction,
  onUndo,
  containerStyle,
}: DeckCompletionSummaryCardProps): React.JSX.Element {
  return (
    <View style={[styles.emptyCard, containerStyle]}>
      <View style={styles.emptyCardInnerWrap}>
        <Ionicons
          name={model.isOriginallyEmptyScope ? 'images-outline' : 'checkmark-done-circle'}
          size={52}
          color={model.isOriginallyEmptyScope ? AppTheme.textSecondary : AppTheme.accentWarm}
        />
        <Text style={styles.emptyTitle}>{model.headline}</Text>
        <Text style={styles.emptyDesc}>{model.subtitle}</Text>

        {model.summaryBadges.length > 0 && (
          <View style={styles.completionBadgeRow}>
            {model.summaryBadges.map((badge) => {
              const palette = resolveBadgePalette(badge.tone);
              return (
                <View
                  key={badge.id}
                  style={[
                    styles.completionBadgePill,
                    {
                      backgroundColor: palette.bg,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <Text style={[styles.completionBadgeText, { color: palette.color }]}>
                    {badge.label}
                  </Text>
                </View>
              );
            })}
          </View>
        )}

        {lastActionSummary ? (
          <Text style={styles.emptyLastAction} numberOfLines={1}>
            最近：{lastActionSummary}
          </Text>
        ) : null}

        <View style={styles.completionActionsCol}>
          {model.actions.map((action) => {
            const isBusy =
              (action.id === 'load_more' && loadingMore) ||
              (action.id === 'sync_nas_now' && submitting);
            if (action.primary) {
              return (
                <ActionButton
                  key={action.id}
                  variant="warm"
                  size="lg"
                  fullWidth
                  loading={isBusy}
                  disabled={isBusy}
                  label={action.label}
                  onPress={() => onAction(action.id)}
                />
              );
            }
            return (
              <ActionButton
                key={action.id}
                variant={action.id === 'open_one_star_cleanup' ? 'destructiveSoft' : 'secondary'}
                size="md"
                fullWidth
                loading={isBusy}
                disabled={isBusy}
                label={action.label}
                onPress={() => onAction(action.id)}
              />
            );
          })}

          {undoCount > 0 && (
            <Pressable
              onPress={onUndo}
              accessibilityRole="button"
              accessibilityLabel={`撤销上一步${lastActionSummary ? `：${lastActionSummary}` : ''}`}
              style={({ pressed }) => [styles.emptyUndoBtn, pressed && { opacity: 0.78 }]}
            >
              {loadingMore && false ? (
                <ActivityIndicator size="small" color={AppTheme.accentWarm} />
              ) : (
                <Ionicons name="arrow-undo" size={17} color={AppTheme.accentWarm} />
              )}
              <Text style={styles.emptyUndoBtnText}>
                {topUndoBatchSize > 1
                  ? `一键撤回整组 (${topUndoBatchSize} 张)`
                  : undoCount > 1
                    ? `撤销上一步 (共 ${undoCount} 步)`
                    : '撤销上一步'}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
}
