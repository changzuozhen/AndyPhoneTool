import type { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';

export {
  AFFORDANCE_SPEC_RULES,
  DesignTokens,
  Primitives,
  computeMinTouchHitSlop,
  computeWcagContrastRatio,
  resolveTonePalette,
  type HitSlopInsets,
  type SemanticTone,
  type TonePalette,
} from '@/constants/designTokens';

export type IoniconGlyphName = ComponentProps<typeof Ionicons>['name'];
