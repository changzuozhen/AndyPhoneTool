import { StyleSheet, Text, View } from 'react-native';

import type { AppBuildProvenance } from '@/lib/build-provenance/buildProvenance';

type Props = {
  provenance: AppBuildProvenance;
  size?: number;
};

/**
 * In-app 1:1 miniature preview matching the generated native debug App Icon layout
 * (2-line package header band, 5 diagnostic body lines, dirty amber warning, and D/R badge).
 */
export function DebugIconPreview({ provenance, size = 112 }: Props) {
  const isDebug = provenance.variant === 'debug';
  const bgColor = isDebug ? '#0B1220' : '#0B1714';
  const accentColor = isDebug ? '#4DA3FF' : '#34D399';
  const bandBg = isDebug ? 'rgba(77, 163, 255, 0.24)' : 'rgba(52, 211, 153, 0.24)';
  const badgeBg = isDebug ? '#E01F29' : '#059669';
  const dirtyColor = '#FFB347';
  const noteColor = '#FDE68A';

  const radius = Math.round(size * 0.22);
  const scale = size / 112;

  return (
    <View
      style={[
        styles.iconFrame,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: bgColor,
          borderColor: provenance.dirty ? dirtyColor : 'rgba(255,255,255,0.12)',
          borderWidth: provenance.dirty ? 1.5 : 1,
        },
      ]}
    >
      {provenance.dirty ? (
        <View style={[styles.dirtyStrip, { backgroundColor: dirtyColor, height: Math.max(2, 3 * scale) }]} />
      ) : null}

      <View
        style={[
          styles.headerBand,
          {
            backgroundColor: bandBg,
            borderBottomColor: accentColor,
            paddingTop: 6 * scale,
            paddingBottom: 4 * scale,
          },
        ]}
      >
        <Text
          style={[styles.nsText, { fontSize: Math.max(6, 7.2 * scale) }]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {provenance.headerLines[0]}
        </Text>
        <Text
          style={[styles.idText, { color: accentColor, fontSize: Math.max(7, 9.2 * scale) }]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {provenance.headerLines[1]}
        </Text>
      </View>

      <View style={[styles.body, { paddingVertical: 4 * scale, paddingHorizontal: 5 * scale }]}>
        <Text
          style={[styles.bodyLine, styles.bodyLineMode, { color: accentColor, fontSize: Math.max(7, 8.8 * scale) }]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {provenance.bodyLines[0]}
        </Text>
        <Text
          style={[
            styles.bodyLine,
            {
              color: provenance.noteHighlighted ? noteColor : '#FFFFFF',
              fontSize: Math.max(6.5, 7.6 * scale),
            },
          ]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {provenance.bodyLines[1]}
        </Text>
        <Text
          style={[styles.bodyLine, { color: '#FFFFFF', fontSize: Math.max(6.5, 7.6 * scale) }]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {provenance.bodyLines[2]}
        </Text>

        <View style={styles.commitRow}>
          <Text
            style={[
              styles.commitText,
              {
                color: provenance.dirty ? dirtyColor : '#FFFFFF',
                fontSize: Math.max(7, 8.5 * scale),
              },
            ]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {provenance.bodyLines[3]}
          </Text>
          <View
            style={[
              styles.badge,
              {
                width: 15 * scale,
                height: 15 * scale,
                borderRadius: isDebug ? 7.5 * scale : 3.5 * scale,
                backgroundColor: badgeBg,
                borderColor: isDebug ? 'transparent' : 'rgba(255,255,255,0.35)',
                borderWidth: isDebug ? 0 : 0.75,
              },
            ]}
          >
            <Text style={[styles.badgeText, { fontSize: Math.max(7, 9 * scale) }]}>
              {provenance.configuration}
            </Text>
          </View>
        </View>

        <Text
          style={[styles.dateText, { fontSize: Math.max(6, 7.1 * scale) }]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {provenance.bodyLines[4]}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  iconFrame: {
    overflow: 'hidden',
    justifyContent: 'space-between',
  },
  dirtyStrip: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
  },
  headerBand: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
    borderBottomWidth: 1,
    gap: 1,
  },
  nsText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  idText: {
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  bodyLine: {
    fontWeight: '600',
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  bodyLineMode: {
    fontWeight: '700',
  },
  commitRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    gap: 4,
  },
  commitText: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  badge: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#FFFFFF',
    fontWeight: '900',
  },
  dateText: {
    color: 'rgba(255,255,255,0.88)',
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
});
