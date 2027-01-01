import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Stack, useRouter } from 'expo-router';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ResponsiveContainer } from '@/components/ResponsiveContainer';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import {
  ActionButton,
  ActionChip,
  FilterPill,
  InfoBadge,
  InteractiveRow,
  LiquidGlassContainer,
  LiquidGlassSurface,
  NoticeBanner,
  SegmentedControl,
  TelemetryTile,
  isNativeLiquidGlassSupported,
} from '@/components/ui';
import {
  AFFORDANCE_SPEC_RULES,
  AppLayout,
  AppTheme,
  DesignTokens,
  Primitives,
  computeWcagContrastRatio,
  type SemanticTone,
} from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';

type SectionKey =
  | 'all'
  | 'affordance'
  | 'colors'
  | 'scales'
  | 'interactive'
  | 'glass'
  | 'readonly';

type PlaygroundStateMode = 'normal' | 'loading' | 'disabled';

const SECTION_TABS: readonly { key: SectionKey; label: string }[] = [
  { key: 'all', label: '全部总览' },
  { key: 'affordance', label: '交互 vs 只读对比' },
  { key: 'colors', label: '色彩与表面阶梯' },
  { key: 'scales', label: '圆角与排版标尺' },
  { key: 'interactive', label: '交互控件沙盒' },
  { key: 'glass', label: 'Liquid Glass' },
  { key: 'readonly', label: '只读徽章与星标' },
];

const SURFACE_LADDER: readonly {
  name: string;
  tokenPath: string;
  hex: string;
  usage: string;
}[] = [
  {
    name: 'darkroom',
    tokenPath: 'DesignTokens.surface.darkroom',
    hex: DesignTokens.surface.darkroom,
    usage: '相册暗房舞台 / 全屏相机极深底 / 亮色按钮前景字',
  },
  {
    name: 'canvas',
    tokenPath: 'DesignTokens.surface.canvas',
    hex: DesignTokens.surface.canvas,
    usage: 'App 标准页面背景',
  },
  {
    name: 'recessed',
    tokenPath: 'DesignTokens.surface.recessed',
    hex: DesignTokens.surface.recessed,
    usage: '只读遥测槽 / 内嵌指标砖块（下沉感，绝不像按钮）',
  },
  {
    name: 'card',
    tokenPath: 'DesignTokens.surface.card',
    hex: DesignTokens.surface.card,
    usage: '标准分组容器卡片表面',
  },
  {
    name: 'elevated / interactive',
    tokenPath: 'DesignTokens.surface.elevated',
    hex: DesignTokens.surface.elevated,
    usage: '可点击次级按钮 / 浮层（配 #3D465A 亮描边暗示可点）',
  },
];

const SEMANTIC_SWATCHES: readonly {
  label: string;
  tone: Exclude<SemanticTone, 'neutral'>;
  solidHex: string;
  fgHex: string;
  tokenPath: string;
}[] = [
  {
    label: 'Accent 主强调蓝',
    tone: 'accent',
    solidHex: Primitives.blue.solid,
    fgHex: DesignTokens.text.onBright,
    tokenPath: 'DesignTokens.interactive.primaryBg',
  },
  {
    label: 'Warm 琥珀金（精选/相册）',
    tone: 'warm',
    solidHex: Primitives.amber.solid,
    fgHex: DesignTokens.text.onBright,
    tokenPath: 'DesignTokens.interactive.warmPrimaryBg',
  },
  {
    label: 'Success 在线/入库绿',
    tone: 'success',
    solidHex: Primitives.green.solid,
    fgHex: DesignTokens.text.onBright,
    tokenPath: 'DesignTokens.interactive.successPrimaryBg',
  },
  {
    label: 'Danger 淘汰/高危红',
    tone: 'danger',
    solidHex: Primitives.red.solid,
    fgHex: DesignTokens.text.onDanger,
    tokenPath: 'DesignTokens.interactive.destructiveBg',
  },
];

const RADIUS_SPECS: readonly {
  name: string;
  value: number;
  owner: 'readonly' | 'interactive' | 'container';
  desc: string;
}[] = [
  { name: 'radius.xs', value: DesignTokens.radius.xs, owner: 'readonly', desc: '缩略图微角标 / 计数槽 (5pt)' },
  { name: 'radius.sm', value: DesignTokens.radius.sm, owner: 'readonly', desc: '只读 InfoBadge / Tag 专属 (6pt)' },
  { name: 'radius.md', value: DesignTokens.radius.md, owner: 'interactive', desc: '紧凑按钮 / 输入框 / TelemetryTile (10pt)' },
  { name: 'radius.lg', value: DesignTokens.radius.lg, owner: 'interactive', desc: '标准 ActionButton / InteractiveRow (12pt)' },
  { name: 'radius.xl', value: DesignTokens.radius.xl, owner: 'container', desc: '常规容器卡片 Card (14pt)' },
  { name: 'radius.xxl', value: DesignTokens.radius.xxl, owner: 'container', desc: '首页 ToolCard / 模态框 (16pt)' },
  { name: 'radius.pill', value: DesignTokens.radius.pill, owner: 'interactive', desc: '可点击胶囊独占 FilterPill / ActionChip (999)' },
];

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

export default function DesignSystemScreen(): React.JSX.Element {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();

  const [activeSection, setActiveSection] = useState<SectionKey>('all');
  const [showHitTargetDebug, setShowHitTargetDebug] = useState(false);
  const [playgroundState, setPlaygroundState] = useState<PlaygroundStateMode>('normal');
  const [demoSegment, setDemoSegment] = useState<'all' | 'pending' | 'synced'>('all');
  const [demoSelectedStar, setDemoSelectedStar] = useState<number>(5);
  const [liveCounter, setLiveCounter] = useState<number>(128);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((tokenText: string) => {
    setCopiedToken(tokenText);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedToken(null), 2000);
  }, []);

  const handleCopyToken = useCallback(
    async (tokenPath: string) => {
      await Clipboard.setStringAsync(tokenPath);
      if (Platform.OS !== 'web') {
        void Haptics.selectionAsync().catch(() => {});
      }
      showToast(tokenPath);
    },
    [showToast],
  );

  const showBlock = (key: Exclude<SectionKey, 'all'>) =>
    activeSection === 'all' || activeSection === key;

  const isSimLoading = playgroundState === 'loading';
  const isSimDisabled = playgroundState === 'disabled';

  const contrastPairs = useMemo(
    () =>
      SEMANTIC_SWATCHES.map((s) => ({
        ...s,
        ratio: computeWcagContrastRatio(s.fgHex, s.solidHex),
      })),
    [],
  );

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="Design Tokens 与组件规范"
        onBack={() => router.back()}
        rightSlot={
          <ActionChip
            label={showHitTargetDebug ? '热区标尺: 开' : '44pt 热区标尺'}
            icon="scan-outline"
            tone={showHitTargetDebug ? 'warm' : 'neutral'}
            onPress={() => setShowHitTargetDebug((v) => !v)}
          />
        }
      />

      {/* 顶部快速跳转胶囊栏 */}
      <View style={styles.topFilterWrap}>
        <ResponsiveContainer maxWidth={1040}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterRow}
          >
            {SECTION_TABS.map((tab) => (
              <FilterPill
                key={tab.key}
                label={tab.label}
                selected={activeSection === tab.key}
                onPress={() => setActiveSection(tab.key)}
                size="sm"
                showHitTargetDebug={showHitTargetDebug}
              />
            ))}
          </ScrollView>
        </ResponsiveContainer>
      </View>

      {copiedToken ? (
        <ResponsiveContainer maxWidth={1040} style={styles.toastWrap}>
          <NoticeBanner
            tone="success"
            message={`已复制 Token 引用：${copiedToken}`}
          />
        </ResponsiveContainer>
      ) : null}

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + 36 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <ResponsiveContainer maxWidth={1040} style={styles.body}>
          {/* 44pt 触控热区辅助开关横幅 */}
          <View style={styles.inspectorBar}>
            <View style={styles.inspectorTextCol}>
              <Text style={styles.inspectorTitle}>
                44×44pt 最小触控热区透视标尺
              </Text>
              <Text style={styles.inspectorDesc}>
                开启后在所有紧凑胶囊与小按钮外围绘制琥珀色虚线框，直观验证 hitSlop 自动补足范围。
              </Text>
            </View>
            <Switch
              value={showHitTargetDebug}
              onValueChange={setShowHitTargetDebug}
              trackColor={{ false: AppTheme.border, true: AppTheme.accentWarm }}
            />
          </View>

          {/* 分区 1：Affordance 正反对比实验室 */}
          {showBlock('affordance') ? (
            <View style={styles.section}>
              <SectionHeader title="1. 可点击 vs 纯信息展示视觉铁律（Do & Don't）" />

              <View style={styles.card}>
                <View style={styles.ruleTable}>
                  {AFFORDANCE_SPEC_RULES.map((rule) => (
                    <View key={rule.id} style={styles.ruleRow}>
                      <InfoBadge label={rule.dimension} tone="accent" />
                      <View style={styles.ruleCols}>
                        <Text style={styles.ruleTextDo}>
                          👆 可点：{rule.interactiveRule}
                        </Text>
                        <Text style={styles.ruleTextReadOnly}>
                          👀 只读：{rule.readOnlyRule}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>

                <View style={styles.divider} />

                {/* 对比 1：胶囊按钮 vs 只读标签 */}
                <Text style={styles.subHeading}>
                  场景 A：可点筛选胶囊（999 Pill） vs 只读状态徽章（6pt InfoBadge）
                </Text>
                <View style={[styles.compareGrid, layout.isWide && styles.compareGridWide]}>
                  <View style={styles.compareBoxGood}>
                    <InfoBadge label="✅ 规范语义区分" tone="success" dot />
                    <View style={styles.demoRowWrap}>
                      <FilterPill
                        label="★5 精选"
                        count={18}
                        tone="warm"
                        selected={demoSelectedStar === 5}
                        onPress={() => setDemoSelectedStar(5)}
                        showHitTargetDebug={showHitTargetDebug}
                      />
                      <ActionChip
                        label="刷新占用"
                        icon="refresh-outline"
                        tone="accent"
                        onPress={() => setLiveCounter((c) => c + 1)}
                        showHitTargetDebug={showHitTargetDebug}
                      />
                      <InfoBadge label="iPhone · 紧凑布局" tone="neutral" icon="phone-portrait-outline" />
                      <InfoBadge label="RAW+JPG" tone="warm" size="xs" />
                      <InfoBadge label="双写已对齐" tone="success" dot />
                    </View>
                    <Text style={styles.compareCaption}>
                      只有真能点的控件才用饱满 999 胶囊 + 1px 亮描边；后面三项纯展示信息改用 6pt 平贴小方标，手指不会误戳。
                    </Text>
                  </View>

                  <View style={styles.compareBoxBad}>
                    <InfoBadge label="❌ 旧版反模式（禁止）" tone="danger" />
                    <View style={styles.demoRowWrap}>
                      <View style={styles.antiPatternFakePill}>
                        <Text style={styles.antiPatternFakePillText}>iPhone · 紧凑布局</Text>
                      </View>
                      <View style={styles.antiPatternFakeWarnPill}>
                        <Text style={styles.antiPatternFakeWarnText}>★5 精选 18（点不动）</Text>
                      </View>
                    </View>
                    <Text style={styles.compareCaption}>
                      旧版把不可点的只读标签也画成 999 圆角 + 高亮边框胶囊，与旁边真按钮完全撞脸。
                    </Text>
                  </View>
                </View>

                {/* 对比 2：凸起可点砖块 vs 下沉只读遥测槽 */}
                <Text style={styles.subHeading}>
                  场景 B：内嵌只读遥测槽（#14171F） vs 可点仪表盘卡片（#242936 + 指示符）
                </Text>
                <View style={[styles.compareGrid, layout.isWide && styles.compareGridWide]}>
                  <TelemetryTile
                    label="Photos 会话（只读）"
                    value="已登录"
                    subtitle="内嵌下沉底 #14171F · 无箭头"
                    tone="success"
                    dot
                    style={styles.flexOne}
                  />
                  <TelemetryTile
                    label="实时帧率采样（可点击开关）"
                    value={`${liveCounter} FPS`}
                    subtitle="凸起底 #242936 + 右上角 › 动作暗示"
                    tone="accent"
                    icon="speedometer-outline"
                    actionHintLabel="点按切换"
                    onPress={() => setLiveCounter((c) => (c === 120 ? 60 : 120))}
                    style={styles.flexOne}
                  />
                </View>

                {/* 对比 3：只读横幅 vs 可点击横幅 */}
                <Text style={styles.subHeading}>
                  场景 C：只读状态横幅（左侧色条） vs 可点击行动横幅（右侧胶囊 CTA）
                </Text>
                <View style={styles.stackGapSm}>
                  <NoticeBanner
                    tone="warm"
                    message="只读提示：当前有 4 张 1★ 草稿尚未写回群晖，自动上云队列将在后台处理。"
                  />
                  <NoticeBanner
                    tone="warm"
                    icon="images-outline"
                    message="可点击横幅：当前为 iOS 受限照片权限，仅可访问已勾选的部分照片"
                    actionLabel="扩展权限"
                    onPress={() => showToast('触发：打开受限相册选择器')}
                  />
                </View>
              </View>
            </View>
          ) : null}

          {/* 分区 2：色彩与表面层级矩阵 */}
          {showBlock('colors') ? (
            <View style={styles.section}>
              <SectionHeader title="2. 暗色表面阶梯与 WCAG 对比度矩阵（点按复制 Token）" />
              <View style={styles.card}>
                <Text style={styles.subHeading}>五级暗色表面深度（Surface Depth Ladder）</Text>
                <View style={styles.stackGapSm}>
                  {SURFACE_LADDER.map((item) => (
                    <Pressable
                      key={item.name}
                      onPress={() => void handleCopyToken(item.tokenPath)}
                      accessibilityRole="button"
                      accessibilityLabel={`复制 ${item.tokenPath}`}
                      style={({ pressed }) => [
                        styles.surfaceSwatchRow,
                        { backgroundColor: item.hex },
                        pressed && { opacity: 0.84 },
                      ]}
                    >
                      <View style={styles.surfaceSwatchMain}>
                        <View style={styles.surfaceSwatchTitleRow}>
                          <Text style={styles.surfaceSwatchName}>{item.name}</Text>
                          <Text style={styles.surfaceSwatchHex}>{item.hex}</Text>
                        </View>
                        <Text style={styles.surfaceSwatchUsage}>{item.usage}</Text>
                      </View>
                      <Ionicons name="copy-outline" size={14} color={AppTheme.textTertiary} />
                    </Pressable>
                  ))}
                </View>

                <View style={styles.divider} />

                <Text style={styles.subHeading}>
                  语义主色与按钮前景对比度（统一终结白字发虚问题）
                </Text>
                <View style={styles.swatchGrid}>
                  {contrastPairs.map((sw) => (
                    <Pressable
                      key={sw.tone}
                      onPress={() => void handleCopyToken(sw.tokenPath)}
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.semanticCard,
                        { backgroundColor: sw.solidHex },
                        pressed && { opacity: 0.85, transform: [{ scale: 0.98 }] },
                      ]}
                    >
                      <Text style={[styles.semanticTitle, { color: sw.fgHex }]}>
                        {sw.label}
                      </Text>
                      <Text style={[styles.semanticMeta, { color: sw.fgHex }]}>
                        Bg {sw.solidHex} · Fg {sw.fgHex}
                      </Text>
                      <Text style={[styles.semanticContrast, { color: sw.fgHex }]}>
                        WCAG {sw.ratio}:1 {sw.ratio >= 7 ? '(AAA)' : '(AA)'}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            </View>
          ) : null}

          {/* 分区 3：圆角与排版标尺 */}
          {showBlock('scales') ? (
            <View style={styles.section}>
              <SectionHeader title="3. 圆角归属语法与等宽数字排版标尺" />
              <View style={styles.card}>
                <View style={styles.radiusGrid}>
                  {RADIUS_SPECS.map((r) => {
                    const tone: SemanticTone =
                      r.owner === 'interactive'
                        ? 'accent'
                        : r.owner === 'readonly'
                          ? 'warm'
                          : 'neutral';
                    const ownerLabel =
                      r.owner === 'interactive'
                        ? '交互专属'
                        : r.owner === 'readonly'
                          ? '只读专属'
                          : '容器层';
                    return (
                      <View key={r.name} style={styles.radiusItem}>
                        <View
                          style={[
                            styles.radiusPreviewBox,
                            {
                              borderRadius: Math.min(r.value, 22),
                              borderColor:
                                r.owner === 'interactive'
                                  ? DesignTokens.interactive.primaryBg
                                  : r.owner === 'readonly'
                                    ? DesignTokens.text.warm
                                    : DesignTokens.border.card,
                            },
                          ]}
                        >
                          <Text style={styles.radiusValueText}>
                            {r.value === 999 ? '999' : `${r.value}pt`}
                          </Text>
                        </View>
                        <View style={styles.radiusMetaCol}>
                          <View style={styles.radiusHeadRow}>
                            <Text style={styles.radiusTokenName}>{r.name}</Text>
                            <InfoBadge label={ownerLabel} tone={tone} size="xs" />
                          </View>
                          <Text style={styles.radiusDesc}>{r.desc}</Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              </View>
            </View>
          ) : null}

          {/* 分区 4：交互控件全状态沙盒 */}
          {showBlock('interactive') ? (
            <View style={styles.section}>
              <SectionHeader title="4. 标准交互原语全状态沙盒（Interactive Primitives）" />
              <View style={styles.card}>
                <View style={styles.playgroundStateRow}>
                  <Text style={styles.subHeadingInline}>状态模拟：</Text>
                  <SegmentedControl
                    size="sm"
                    value={playgroundState}
                    onChange={setPlaygroundState}
                    options={[
                      { value: 'normal', label: '常规可点' },
                      { value: 'loading', label: 'Loading 态' },
                      { value: 'disabled', label: 'Disabled 禁用' },
                    ]}
                    style={styles.flexOne}
                  />
                </View>

                <Text style={styles.subHeading}>ActionButton（9 种语义变体 × 3 档尺寸）</Text>
                <View style={styles.demoRowWrap}>
                  <ActionButton
                    label="主操作 Primary"
                    icon="flash"
                    variant="primary"
                    size="md"
                    loading={isSimLoading}
                    disabled={isSimDisabled}
                    showHitTargetDebug={showHitTargetDebug}
                    onPress={() => showToast('ActionButton: primary')}
                  />
                  <ActionButton
                    label="琥珀主操作 Warm"
                    icon="sparkles"
                    variant="warm"
                    size="md"
                    loading={isSimLoading}
                    disabled={isSimDisabled}
                    showHitTargetDebug={showHitTargetDebug}
                    onPress={() => showToast('ActionButton: warm')}
                  />
                  <ActionButton
                    label="次级按钮 Secondary"
                    icon="layers-outline"
                    variant="secondary"
                    size="md"
                    loading={isSimLoading}
                    disabled={isSimDisabled}
                    showHitTargetDebug={showHitTargetDebug}
                    onPress={() => showToast('ActionButton: secondary')}
                  />
                  <ActionButton
                    label="描边 Outline"
                    icon="sync-outline"
                    variant="outline"
                    size="sm"
                    loading={isSimLoading}
                    disabled={isSimDisabled}
                    showHitTargetDebug={showHitTargetDebug}
                    onPress={() => showToast('ActionButton: outline')}
                  />
                  <ActionButton
                    label="软危险 DestructiveSoft"
                    icon="trash-outline"
                    variant="destructiveSoft"
                    size="sm"
                    loading={isSimLoading}
                    disabled={isSimDisabled}
                    showHitTargetDebug={showHitTargetDebug}
                    onPress={() => showToast('ActionButton: destructiveSoft')}
                  />
                  <ActionButton
                    label="高危确认 Destructive"
                    icon="warning"
                    variant="destructive"
                    size="sm"
                    loading={isSimLoading}
                    disabled={isSimDisabled}
                    showHitTargetDebug={showHitTargetDebug}
                    onPress={() => showToast('ActionButton: destructive')}
                  />
                </View>

                <View style={styles.divider} />

                <Text style={styles.subHeading}>SegmentedControl & FilterPill & ActionChip</Text>
                <SegmentedControl
                  value={demoSegment}
                  onChange={setDemoSegment}
                  tone="warm"
                  options={[
                    { value: 'all', label: '全部已标', count: 42, icon: 'albums-outline' },
                    { value: 'synced', label: '已上云', count: 38, icon: 'cloud-done-outline' },
                    { value: 'pending', label: '待提交', count: 4, icon: 'cloud-upload-outline' },
                  ]}
                />

                <View style={styles.demoRowWrap}>
                  {[
                    { star: 1, label: '1★ 淘汰', count: 12, tone: 'danger' as const },
                    { star: 3, label: '3★ 入库', count: 19, tone: 'success' as const },
                    { star: 4, label: '4★ 优选', count: 6, tone: 'accent' as const },
                    { star: 5, label: '5★ 精选', count: 5, tone: 'warm' as const },
                  ].map((it) => (
                    <FilterPill
                      key={it.star}
                      label={it.label}
                      count={it.count}
                      tone={it.tone}
                      selected={demoSelectedStar === it.star}
                      disabled={isSimDisabled}
                      showHitTargetDebug={showHitTargetDebug}
                      onPress={() => setDemoSelectedStar(it.star)}
                    />
                  ))}
                </View>

                <View style={styles.divider} />

                <Text style={styles.subHeading}>
                  InteractiveRow（强制带右侧动作符号：路由 › / 复制 ⧉ / 外链 ↗）
                </Text>
                <View style={styles.stackGapSm}>
                  <InteractiveRow
                    icon="images-outline"
                    tone="warm"
                    title="打开相册滑卡整理"
                    subtitle="右侧 chevron-forward 明确表达跨页面路由跳转"
                    trailing="chevron"
                    disabled={isSimDisabled}
                    onPress={() => router.push('/tools/photo-cull')}
                  />
                  <InteractiveRow
                    icon="hardware-chip-outline"
                    tone="accent"
                    title="设备架构标识（点击即复制）"
                    valueText="arm64e · Apple A15"
                    monoValue
                    trailing="copy"
                    disabled={isSimDisabled}
                    onPress={() => void handleCopyToken('arm64e · Apple A15')}
                  />
                </View>
              </View>
            </View>
          ) : null}

          {/* 分区 5：Liquid Glass 材质预览 */}
          {showBlock('glass') ? (
            <View style={styles.section}>
              <SectionHeader title="5. Liquid Glass 悬浮玻璃材质预览（iOS 26+ 原生与降级）" />
              <View style={styles.card}>
                <View style={styles.glassStatusRow}>
                  <InfoBadge
                    label={
                      isNativeLiquidGlassSupported()
                        ? '原生 Liquid Glass 可用'
                        : '当前环境使用高通透降级层'
                    }
                    tone={isNativeLiquidGlassSupported() ? 'success' : 'warm'}
                    dot
                  />
                  <Text style={styles.glassHintText}>
                    挂载陷阱：禁止初始 opacity: 0 挂载，淡入动画请放外层容器。
                  </Text>
                </View>

                <View style={styles.glassStageBackdrop}>
                  <View style={styles.glassBlobBlue} />
                  <View style={styles.glassBlobAmber} />
                  <View style={styles.glassBlobGreen} />

                  <LiquidGlassContainer spacing={12} style={styles.glassDemoGrid}>
                    <LiquidGlassSurface
                      overlapsPhoto={false}
                      borderRadius={18}
                      style={styles.glassSampleTile}
                    >
                      <InfoBadge label="regular 黑边档" tone="accent" size="xs" />
                      <Text style={styles.glassSampleTitle}>overlapsPhoto=false</Text>
                      <Text style={styles.glassSampleDesc}>
                        停留在照片外黑边区域，tint rgba(12,15,22,0.36)，对比度更稳。
                      </Text>
                    </LiquidGlassSurface>

                    <LiquidGlassSurface
                      overlapsPhoto
                      borderRadius={18}
                      isInteractive
                      style={styles.glassSampleTile}
                    >
                      <InfoBadge label="clear 叠图高透档" tone="success" size="xs" />
                      <Text style={styles.glassSampleTitle}>overlapsPhoto=true</Text>
                      <Text style={styles.glassSampleDesc}>
                        与照片几何交叠时自动切换 clear 高透，tint rgba(10,12,18,0.24)。
                      </Text>
                    </LiquidGlassSurface>
                  </LiquidGlassContainer>

                  <View style={styles.glassFallbackRow}>
                    <View style={[styles.glassSampleTile, styles.glassFallbackRegularBox]}>
                      <InfoBadge label="降级 · 黑边" tone="neutral" size="xs" />
                      <Text style={styles.glassSampleTitle}>rgba(14,17,24,0.86)</Text>
                      <Text style={styles.glassSampleDesc}>
                        Android / 旧版 iOS / 开启「减少透明度」时平滑回退。
                      </Text>
                    </View>

                    <View style={[styles.glassSampleTile, styles.glassFallbackPhotoBox]}>
                      <InfoBadge label="降级 · 叠图" tone="warm" size="xs" />
                      <Text style={styles.glassSampleTitle}>rgba(12,15,22,0.66)</Text>
                      <Text style={styles.glassSampleDesc}>
                        1px rgba(255,255,255,0.14) 描边保留清晰悬浮边界。
                      </Text>
                    </View>
                  </View>
                </View>
              </View>
            </View>
          ) : null}

          {/* 分区 6：只读信息与相册星标专项 Token */}
          {showBlock('readonly') ? (
            <View style={styles.section}>
              <SectionHeader title="6. 只读徽章与相册星标领域规范（Read-only & Cull Badges）" />
              <View style={styles.card}>
                <Text style={styles.subHeading}>InfoBadge 五色语义状态标（radius: 6pt）</Text>
                <View style={styles.demoRowWrap}>
                  <InfoBadge label="系统托管只读" tone="neutral" />
                  <InfoBadge label="QuickConnect 局域网直连" tone="accent" dot />
                  <InfoBadge label="L2 诊断日志" tone="warm" dot />
                  <InfoBadge label="L1 安全可清" tone="success" dot />
                  <InfoBadge label="高风险需核查" tone="danger" dot />
                </View>

                <Text style={styles.subHeading}>相册整理星标与云同步角标体系</Text>
                <View style={styles.demoRowWrap}>
                  <InfoBadge label="☁️ 1★ 淘汰" tone="danger" />
                  <InfoBadge label="☁️ 3★ 入库" tone="success" />
                  <InfoBadge label="☁️ 4★ 优选" tone="accent" />
                  <InfoBadge label="☁️ 5★ 精选" tone="warm" />
                  <InfoBadge label="待同步 · 5★" tone="warm" icon="cloud-upload-outline" />
                  <InfoBadge label="本机 · 待删" tone="danger" />
                  <InfoBadge label="归入「家庭日常」" tone="accent" />
                </View>
              </View>
            </View>
          ) : null}
        </ResponsiveContainer>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: AppTheme.background,
  },
  topFilterWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  filterRow: {
    paddingHorizontal: AppLayout.screenPaddingX,
    paddingVertical: 10,
    gap: 8,
  },
  toastWrap: {
    paddingHorizontal: AppLayout.screenPaddingX,
    paddingTop: 10,
  },
  scrollContent: {
    paddingTop: 16,
    paddingHorizontal: AppLayout.screenPaddingX,
  },
  body: {
    gap: AppLayout.sectionGap,
  },
  inspectorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: 14,
    borderRadius: DesignTokens.radius.xl,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: Primitives.amber.subtleBorder,
  },
  inspectorTextCol: {
    flex: 1,
    gap: 3,
  },
  inspectorTitle: {
    color: AppTheme.accentWarm,
    fontSize: 14,
    fontWeight: '700',
  },
  inspectorDesc: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  section: {
    gap: 10,
  },
  card: {
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 16,
    gap: 14,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: AppTheme.border,
  },
  subHeading: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  subHeadingInline: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  ruleTable: {
    gap: 10,
  },
  ruleRow: {
    gap: 6,
    padding: 10,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: DesignTokens.readOnly.recessedBorder,
  },
  ruleCols: {
    gap: 3,
  },
  ruleTextDo: {
    color: AppTheme.textPrimary,
    fontSize: 12,
    lineHeight: 17,
  },
  ruleTextReadOnly: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  compareGrid: {
    flexDirection: 'column',
    gap: 10,
  },
  compareGridWide: {
    flexDirection: 'row',
  },
  compareBoxGood: {
    flex: 1,
    padding: 12,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: Primitives.green.subtleBorder,
    gap: 10,
  },
  compareBoxBad: {
    flex: 1,
    padding: 12,
    borderRadius: DesignTokens.radius.lg,
    backgroundColor: DesignTokens.surface.recessed,
    borderWidth: 1,
    borderColor: Primitives.red.subtleBorder,
    gap: 10,
  },
  compareCaption: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  demoRowWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  antiPatternFakePill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(77, 163, 255, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(77, 163, 255, 0.42)',
  },
  antiPatternFakePillText: {
    color: AppTheme.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  antiPatternFakeWarnPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.42)',
  },
  antiPatternFakeWarnText: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '700',
  },
  stackGapSm: {
    gap: 8,
  },
  flexOne: {
    flex: 1,
  },
  surfaceSwatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 13,
    paddingVertical: 11,
    borderRadius: DesignTokens.radius.md,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  surfaceSwatchMain: {
    flex: 1,
    gap: 3,
  },
  surfaceSwatchTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  surfaceSwatchName: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  surfaceSwatchHex: {
    color: AppTheme.accent,
    fontSize: 12,
    fontFamily: MONO_FONT,
  },
  surfaceSwatchUsage: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  swatchGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  semanticCard: {
    flexGrow: 1,
    flexBasis: '46%',
    minWidth: 150,
    padding: 12,
    borderRadius: DesignTokens.radius.lg,
    gap: 3,
  },
  semanticTitle: {
    fontSize: 13,
    fontWeight: '800',
  },
  semanticMeta: {
    fontSize: 11,
    fontFamily: MONO_FONT,
    opacity: 0.86,
  },
  semanticContrast: {
    fontSize: 11,
    fontWeight: '800',
    fontFamily: MONO_FONT,
    marginTop: 2,
  },
  radiusGrid: {
    gap: 10,
  },
  radiusItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 9,
    borderRadius: DesignTokens.radius.md,
    backgroundColor: DesignTokens.surface.recessed,
  },
  radiusPreviewBox: {
    width: 62,
    height: 36,
    borderWidth: 1.5,
    backgroundColor: AppTheme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radiusValueText: {
    color: AppTheme.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  radiusMetaCol: {
    flex: 1,
    gap: 2,
  },
  radiusHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  radiusTokenName: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  radiusDesc: {
    color: AppTheme.textSecondary,
    fontSize: 11,
  },
  playgroundStateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  glassStatusRow: {
    gap: 6,
  },
  glassHintText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  glassStageBackdrop: {
    position: 'relative',
    overflow: 'hidden',
    borderRadius: DesignTokens.radius.xl,
    backgroundColor: '#0A0D14',
    padding: 14,
    gap: 12,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  glassBlobBlue: {
    position: 'absolute',
    width: 180,
    height: 180,
    borderRadius: 90,
    backgroundColor: 'rgba(56, 189, 248, 0.34)',
    top: -40,
    left: -30,
  },
  glassBlobAmber: {
    position: 'absolute',
    width: 160,
    height: 160,
    borderRadius: 80,
    backgroundColor: 'rgba(255, 179, 71, 0.32)',
    bottom: -36,
    right: -24,
  },
  glassBlobGreen: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: 'rgba(52, 211, 153, 0.24)',
    top: 40,
    right: '28%',
  },
  glassDemoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  glassFallbackRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  glassSampleTile: {
    flexGrow: 1,
    flexBasis: '44%',
    minWidth: 180,
    padding: 12,
    gap: 6,
  },
  glassSampleTitle: {
    color: AppTheme.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: MONO_FONT,
  },
  glassSampleDesc: {
    color: 'rgba(235, 240, 248, 0.78)',
    fontSize: 11,
    lineHeight: 16,
  },
  glassFallbackRegularBox: {
    borderRadius: 18,
    backgroundColor: 'rgba(14, 17, 24, 0.86)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  glassFallbackPhotoBox: {
    borderRadius: 18,
    backgroundColor: 'rgba(12, 15, 22, 0.66)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
});
