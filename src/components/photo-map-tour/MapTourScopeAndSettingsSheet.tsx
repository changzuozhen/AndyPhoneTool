/**
 * 巡游数据源范围选择、轨迹插值策略与本地时空索引治理弹窗（MapTourScopeAndSettingsSheet）：
 * - 切换本机相册 / 群晖 NAS（个人&共享空间 + 时间线&相册&文件夹下钻） / 演示沙盒；
 * - 控制 enableInterpolation 与 interpolateAllMissing 策略开关；
 * - 展示本机脱敏时空索引条数与体积，支持一键清空本机时空索引与时差缓存。
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { type Href, useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { ActionButton, InfoBadge } from '@/components/ui';
import { computeMinTouchHitSlop, DesignTokens } from '@/constants/designTokens';
import { openLimitedLibraryPicker, requestLocalPhotoPermission } from '@/lib/photo-cull/localMediaProvider';
import { listNasPersonalAlbums, listNasPhotoFolders } from '@/lib/photo-cull/nasPhotosProvider';
import type { NasAlbumEntry, NasFolderEntry, SynologyPhotosSpace } from '@/lib/photo-cull/types';
import type { PersistedGeoIndexSummary } from '@/lib/photo-map-tour/geoIndexPolicy';
import type { GeoTourPrefs, PhotoMapSourceKind } from '@/lib/photo-map-tour/types';
import { formatBytesHuman } from '@/lib/storage/storagePolicy';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';

import type { TourNasScopeConfig } from './tourViewHelpers';

export interface MapTourScopeAndSettingsSheetProps {
  visible: boolean;
  source: PhotoMapSourceKind;
  nasCfg: NasServerConfig;
  fotoSid: string | null;
  nasScope: TourNasScopeConfig;
  prefs: GeoTourPrefs;
  indexSummary: PersistedGeoIndexSummary;
  onApplySourceAndScope: (source: PhotoMapSourceKind, nasScope?: TourNasScopeConfig) => void;
  onUpdatePrefs: (patch: Partial<GeoTourPrefs>) => void;
  onClearLocalCache: () => Promise<void>;
  onClose: () => void;
}

const HIT_SLOP_28 = computeMinTouchHitSlop(28, 34);

export function MapTourScopeAndSettingsSheet({
  visible, source, nasCfg, fotoSid, nasScope, prefs, indexSummary,
  onApplySourceAndScope, onUpdatePrefs, onClearLocalCache, onClose,
}: MapTourScopeAndSettingsSheetProps): React.JSX.Element {
  const router = useRouter();
  const [draftSource, setDraftSource] = useState<PhotoMapSourceKind>(source);
  const [draftNas, setDraftNas] = useState<TourNasScopeConfig>(nasScope);
  const [albums, setAlbums] = useState<NasAlbumEntry[]>([]);
  const [folders, setFolders] = useState<NasFolderEntry[]>([]);
  const [folderCrumbs, setFolderCrumbs] = useState<Array<{ id: number; name: string; path: string }>>([
    { id: 0, name: '根目录', path: '/' },
  ]);
  const [loadingNasList, setLoadingNasList] = useState(false);
  const [nasListErr, setNasListErr] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const nasReady = Boolean(fotoSid && (nasCfg.host || nasCfg.quickConnectId));
  const activeCrumb = folderCrumbs[folderCrumbs.length - 1] ?? { id: 0, name: '根目录', path: '/' };

  useEffect(() => {
    if (visible) {
      setDraftSource(source);
      setDraftNas(nasScope);
      setConfirmClear(false);
      setNasListErr(null);
    }
  }, [nasScope, source, visible]);

  useEffect(() => {
    if (!visible || draftSource !== 'synology' || !nasReady || !fotoSid) return;
    let active = true;
    if (draftNas.browseMode === 'album') {
      setLoadingNasList(true);
      setNasListErr(null);
      listNasPersonalAlbums(nasCfg, fotoSid, { limit: 100 })
        .then((res) => { if (active) setAlbums(res); })
        .catch((err) => { if (active) setNasListErr(err instanceof Error ? err.message : String(err)); })
        .finally(() => { if (active) setLoadingNasList(false); });
    } else if (draftNas.browseMode === 'folder') {
      setLoadingNasList(true);
      setNasListErr(null);
      listNasPhotoFolders(nasCfg, fotoSid, {
        space: draftNas.space,
        parentId: activeCrumb.id,
        limit: 200,
      })
        .then((res) => { if (active) setFolders(res); })
        .catch((err) => { if (active) setNasListErr(err instanceof Error ? err.message : String(err)); })
        .finally(() => { if (active) setLoadingNasList(false); });
    }
    return () => { active = false; };
  }, [activeCrumb.id, draftNas.browseMode, draftNas.space, draftSource, fotoSid, nasCfg, nasReady, visible]);

  const tap = () => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync();
  };

  const handleApply = async () => {
    tap();
    if (draftSource === 'local' && Platform.OS !== 'web') {
      await requestLocalPhotoPermission().catch(() => null);
    }
    onApplySourceAndScope(draftSource, draftNas);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.headerRow}>
            <Text style={styles.title}>数据源、轨迹策略与索引存储</Text>
            <Pressable
              onPress={() => { tap(); onClose(); }}
              hitSlop={HIT_SLOP_28}
              accessibilityRole="button"
              accessibilityLabel="关闭设置弹窗"
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            >
              <Ionicons name="close" size={18} color={DesignTokens.text.secondary} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollBody}>
            {/* 1. 三源切换 */}
            <Text style={styles.sectionLabel}>巡游数据源</Text>
            <View style={styles.segRow}>
              {[
                { id: 'demo' as const, label: '演示沙盒', icon: 'sparkles-outline' as const },
                { id: 'local' as const, label: '本机相册', icon: 'phone-portrait-outline' as const },
                { id: 'synology' as const, label: '群晖 NAS', icon: 'server-outline' as const },
              ].map((opt) => {
                const active = draftSource === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => { tap(); setDraftSource(opt.id); }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={({ pressed }) => [
                      styles.sourceTab,
                      active && styles.sourceTabActive,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons
                      name={opt.icon}
                      size={14}
                      color={active ? DesignTokens.text.onBright : DesignTokens.text.secondary}
                    />
                    <Text style={[styles.sourceTabText, active && styles.sourceTabTextActive]}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {draftSource === 'local' && Platform.OS === 'ios' && (
              <View style={styles.panelBox}>
                <Text style={styles.hintText}>
                  需要系统相册读取与位置元数据权限以解析原始拍摄经纬度。
                </Text>
                <ActionButton
                  label="管理 / 扩展已授权本机照片"
                  variant="secondary"
                  size="sm"
                  icon="images-outline"
                  onPress={() => { void openLimitedLibraryPicker(); }}
                />
              </View>
            )}

            {draftSource === 'synology' && (
              <View style={styles.panelBox}>
                {!nasReady ? (
                  <View style={{ gap: 8 }}>
                    <Text style={styles.hintText}>
                      尚未检测到活跃的 Synology Photos 会话，请先前往账号页或相册整理台完成登录。
                    </Text>
                    <ActionButton
                      label="前往群晖账号连接设置"
                      variant="warm"
                      size="sm"
                      icon="key-outline"
                      trailingIcon="chevron-forward"
                      onPress={() => {
                        onClose();
                        router.push('/settings/account' as Href);
                      }}
                    />
                  </View>
                ) : (
                  <>
                    <View style={styles.segRow}>
                      {(['shared', 'personal'] as SynologyPhotosSpace[]).map((sp) => {
                        const active = draftNas.space === sp && draftNas.browseMode !== 'album';
                        return (
                          <Pressable
                            key={sp}
                            onPress={() => {
                              tap();
                              setFolderCrumbs([{ id: 0, name: '根目录', path: '/' }]);
                              setDraftNas((prev) => ({
                                ...prev,
                                space: sp,
                                browseMode: prev.browseMode === 'album' ? 'timeline' : prev.browseMode,
                              }));
                            }}
                            accessibilityRole="button"
                            style={({ pressed }) => [
                              styles.subChip,
                              active && styles.subChipActive,
                              pressed && styles.pressed,
                            ]}
                          >
                            <Text style={[styles.subChipText, active && styles.subChipTextActive]}>
                              {sp === 'shared' ? '共享空间' : '个人空间'}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    <View style={styles.segRow}>
                      {[
                        { id: 'timeline' as const, label: '全库时间线' },
                        { id: 'album' as const, label: '相册列表' },
                        { id: 'folder' as const, label: '文件夹目录' },
                      ].map((bm) => {
                        const active = draftNas.browseMode === bm.id;
                        return (
                          <Pressable
                            key={bm.id}
                            onPress={() => {
                              tap();
                              setDraftNas((prev) => ({
                                ...prev,
                                browseMode: bm.id,
                                ...(bm.id === 'album' ? { space: 'personal' } : {}),
                              }));
                            }}
                            accessibilityRole="button"
                            style={({ pressed }) => [
                              styles.subChip,
                              active && styles.subChipActive,
                              pressed && styles.pressed,
                            ]}
                          >
                            <Text style={[styles.subChipText, active && styles.subChipTextActive]}>
                              {bm.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    {loadingNasList && <ActivityIndicator size="small" color={DesignTokens.text.accent} />}
                    {nasListErr && <Text style={styles.errText}>{nasListErr}</Text>}

                    {draftNas.browseMode === 'album' && !loadingNasList && (
                      <View style={styles.listBox}>
                        {albums.slice(0, 30).map((al) => {
                          const selected = draftNas.album?.id === al.id;
                          return (
                            <Pressable
                              key={al.id}
                              onPress={() => { tap(); setDraftNas((p) => ({ ...p, album: al })); }}
                              accessibilityRole="button"
                              style={({ pressed }) => [
                                styles.listRow,
                                selected && styles.listRowActive,
                                pressed && styles.pressed,
                              ]}
                            >
                              <Ionicons name="albums-outline" size={14} color={DesignTokens.text.accent} />
                              <Text numberOfLines={1} style={styles.listRowTitle}>{al.name}</Text>
                              <Text style={styles.listRowMeta}>{al.itemCount}</Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}

                    {draftNas.browseMode === 'folder' && !loadingNasList && (
                      <View style={styles.listBox}>
                        <View style={styles.crumbBar}>
                          <Text numberOfLines={1} style={styles.crumbText}>
                            路径：{activeCrumb.path}
                          </Text>
                          {folderCrumbs.length > 1 && (
                            <Pressable
                              onPress={() => { tap(); setFolderCrumbs((c) => c.slice(0, -1)); }}
                              hitSlop={HIT_SLOP_28}
                              accessibilityRole="button"
                            >
                              <Text style={styles.upLink}>返回上级</Text>
                            </Pressable>
                          )}
                        </View>
                        <Pressable
                          onPress={() => {
                            tap();
                            setDraftNas((p) => ({
                              ...p,
                              folderId: activeCrumb.id > 0 ? activeCrumb.id : undefined,
                              folderPath: activeCrumb.path,
                            }));
                          }}
                          accessibilityRole="button"
                          style={[
                            styles.listRow,
                            draftNas.folderPath === activeCrumb.path && styles.listRowActive,
                          ]}
                        >
                          <Ionicons name="checkmark-circle-outline" size={14} color={DesignTokens.text.success} />
                          <Text style={styles.listRowTitle}>选定当前目录 ({activeCrumb.path})</Text>
                        </Pressable>
                        {folders.slice(0, 30).map((fd) => (
                          <Pressable
                            key={fd.id}
                            onPress={() => {
                              tap();
                              const nextPath = activeCrumb.path === '/' ? `/${fd.name}` : `${activeCrumb.path}/${fd.name}`;
                              setFolderCrumbs((c) => [...c, { id: fd.id, name: fd.name, path: nextPath }]);
                              setDraftNas((p) => ({ ...p, folderId: fd.id, folderPath: nextPath }));
                            }}
                            accessibilityRole="button"
                            style={({ pressed }) => [styles.listRow, pressed && styles.pressed]}
                          >
                            <Ionicons name="folder-outline" size={14} color={DesignTokens.text.warm} />
                            <Text numberOfLines={1} style={styles.listRowTitle}>{fd.name}</Text>
                            <Ionicons name="chevron-forward" size={13} color={DesignTokens.text.tertiary} />
                          </Pressable>
                        ))}
                      </View>
                    )}
                  </>
                )}
              </View>
            )}

            {/* 2. 端侧轨迹推算策略 */}
            <Text style={styles.sectionLabel}>端侧轨迹时间插值</Text>
            <View style={styles.switchRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.switchTitle}>启用手机轨迹反哺无 GPS 微单</Text>
                <Text style={styles.switchSub}>在 45 分钟 / 60 km 窗口内为相机照片推算虚拟落点</Text>
              </View>
              <Switch
                value={prefs.enableInterpolation}
                onValueChange={(v) => onUpdatePrefs({ enableInterpolation: v })}
                trackColor={{ false: '#2E3340', true: DesignTokens.interactive.primaryBg }}
              />
            </View>

            <View style={styles.switchRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.switchTitle}>全部无位置照片参与推算</Text>
                <Text style={styles.switchSub}>开启后非微单照片（截图仍除外）亦参与轨迹吸附</Text>
              </View>
              <Switch
                value={prefs.interpolateAllMissing}
                onValueChange={(v) => onUpdatePrefs({ interpolateAllMissing: v })}
                trackColor={{ false: '#2E3340', true: DesignTokens.interactive.primaryBg }}
              />
            </View>

            {/* 3. 本机脱敏时空索引统计与一键清理 */}
            <Text style={styles.sectionLabel}>本机脱敏时空索引缓存</Text>
            <View style={styles.panelBox}>
              <View style={styles.indexRow}>
                <InfoBadge label={`${indexSummary.entryCount} 条记录`} tone="accent" size="sm" mono />
                <InfoBadge label={`含坐标 ${indexSummary.withCoordCount} 条`} tone="success" size="sm" mono />
                <InfoBadge label={formatBytesHuman(indexSummary.fileBytes)} tone="neutral" size="sm" mono />
              </View>
              <Text style={styles.hintText}>
                仅存于本机私有缓存目录（零文件名、零缩略图 URL、零会话令牌），亦可在本地存储治理页统一盘点。
              </Text>
              {!confirmClear ? (
                <ActionButton
                  label="清空本机时空索引与时差缓存"
                  variant="destructiveSoft"
                  size="sm"
                  icon="trash-outline"
                  onPress={() => setConfirmClear(true)}
                />
              ) : (
                <View style={styles.segRow}>
                  <ActionButton
                    label="取消"
                    variant="secondary"
                    size="sm"
                    onPress={() => setConfirmClear(false)}
                  />
                  <ActionButton
                    label="确认清空全部索引"
                    variant="destructive"
                    size="sm"
                    loading={clearing}
                    onPress={async () => {
                      setClearing(true);
                      await onClearLocalCache().finally(() => {
                        setClearing(false);
                        setConfirmClear(false);
                      });
                    }}
                  />
                </View>
              )}
            </View>
          </ScrollView>

          <View style={styles.footerRow}>
            <ActionButton label="取消" variant="secondary" size="sm" onPress={onClose} />
            <ActionButton
              label="应用并加载航图"
              variant="primary"
              size="sm"
              icon="checkmark"
              disabled={draftSource === 'synology' && !nasReady}
              onPress={() => { void handleApply(); }}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1, backgroundColor: DesignTokens.surface.overlayScrim,
    alignItems: 'center', justifyContent: 'center', padding: 16,
  },
  card: {
    width: '100%', maxWidth: 540, maxHeight: '88%', borderRadius: DesignTokens.radius.xxl,
    backgroundColor: DesignTokens.surface.card, borderWidth: 1, borderColor: DesignTokens.border.card,
    padding: 16, gap: 12,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: DesignTokens.text.primary, fontSize: 16, fontWeight: '800' },
  closeBtn: { width: 30, height: 30, borderRadius: DesignTokens.radius.md, alignItems: 'center', justifyContent: 'center' },
  scrollBody: { gap: 10, paddingBottom: 6 },
  sectionLabel: { color: DesignTokens.text.secondary, fontSize: 12, fontWeight: '700', marginTop: 2 },
  segRow: { flexDirection: 'row', gap: 6 },
  sourceTab: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    height: 36, borderRadius: DesignTokens.radius.lg, backgroundColor: DesignTokens.surface.elevated,
    borderWidth: 1, borderColor: DesignTokens.border.interactive,
  },
  sourceTabActive: { backgroundColor: DesignTokens.interactive.primaryBg, borderColor: DesignTokens.interactive.primaryBg },
  sourceTabText: { color: DesignTokens.text.secondary, fontSize: 12, fontWeight: '700' },
  sourceTabTextActive: { color: DesignTokens.text.onBright, fontWeight: '800' },
  panelBox: {
    padding: 11, borderRadius: DesignTokens.radius.xl, backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.card, gap: 8,
  },
  hintText: { color: DesignTokens.text.tertiary, fontSize: 11, lineHeight: 16 },
  errText: { color: DesignTokens.text.danger, fontSize: 11 },
  subChip: {
    flex: 1, height: 30, borderRadius: DesignTokens.radius.md, backgroundColor: DesignTokens.surface.elevated,
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.interactive, alignItems: 'center', justifyContent: 'center',
  },
  subChipActive: { backgroundColor: 'rgba(77,163,255,0.2)', borderColor: DesignTokens.text.accent },
  subChipText: { color: DesignTokens.text.secondary, fontSize: 11, fontWeight: '700' },
  subChipTextActive: { color: DesignTokens.text.accent },
  listBox: { maxHeight: 170, gap: 4 },
  crumbBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 2 },
  crumbText: { flex: 1, color: DesignTokens.text.secondary, fontSize: 11 },
  upLink: { color: DesignTokens.text.accent, fontSize: 11, fontWeight: '700' },
  listRow: {
    flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 34, paddingHorizontal: 9,
    borderRadius: DesignTokens.radius.md, backgroundColor: DesignTokens.surface.card,
  },
  listRowActive: { backgroundColor: 'rgba(77,163,255,0.18)', borderWidth: 1, borderColor: DesignTokens.text.accent },
  listRowTitle: { flex: 1, color: DesignTokens.text.primary, fontSize: 12, fontWeight: '600' },
  listRowMeta: { color: DesignTokens.text.tertiary, fontSize: 11, fontVariant: ['tabular-nums'] },
  switchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 9,
    borderRadius: DesignTokens.radius.xl, backgroundColor: DesignTokens.surface.recessed,
    borderWidth: StyleSheet.hairlineWidth, borderColor: DesignTokens.border.card,
  },
  switchTitle: { color: DesignTokens.text.primary, fontSize: 12, fontWeight: '700' },
  switchSub: { color: DesignTokens.text.tertiary, fontSize: 11 },
  indexRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  footerRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, paddingTop: 4 },
  pressed: { opacity: DesignTokens.interactive.pressedOpacity, transform: [{ scale: DesignTokens.interactive.pressedScale }] },
});
