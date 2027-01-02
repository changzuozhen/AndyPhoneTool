/**
 * NAS 范围浏览弹窗（Layer 2b · 场景一）：
 * - 文件夹目录树：基于 Browse.Folder 从根目录（id=0）逐级下钻，支持面包屑回退、审阅当前目录或存为相机预设；
 * - 个人空间相册：基于 SYNO.Foto.Browse.Album 展示普通相册与条件相册。
 */
import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ActionButton } from '@/components/ui';
import { AppTheme } from '@/constants/theme';
import { useResponsiveLayout } from '@/lib/responsive/useResponsiveLayout';
import {
  listNasPersonalAlbums,
  listNasPhotoFolders,
} from '@/lib/photo-cull/nasPhotosProvider';
import type {
  NasAlbumEntry,
  NasBreadcrumbNode,
  NasFolderEntry,
  SynologyPhotosSpace,
} from '@/lib/photo-cull/types';
import type { NasServerConfig } from '@/lib/synology/nasKeychain';

interface Props {
  visible: boolean;
  cfg: NasServerConfig;
  sid: string | null;
  initialTab: 'folder' | 'album';
  space: SynologyPhotosSpace;
  pickForPresetOnly?: boolean;
  onSelectFolder: (selection: {
    space: SynologyPhotosSpace;
    folderId: number;
    folderPath: string;
    breadcrumbs: NasBreadcrumbNode[];
  }) => void;
  onCreatePresetFromFolder?: (selection: {
    space: SynologyPhotosSpace;
    folderPath: string;
    folderName: string;
  }) => void;
  onSelectAlbum: (album: NasAlbumEntry) => void;
  onClose: () => void;
}

const ROOT_CRUMB: NasBreadcrumbNode = { id: 0, name: '根目录', path: '/' };

export function NasScopeBrowserModal({
  visible,
  cfg,
  sid,
  initialTab,
  space,
  pickForPresetOnly = false,
  onSelectFolder,
  onCreatePresetFromFolder,
  onSelectAlbum,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();
  const [tab, setTab] = useState<'folder' | 'album'>(initialTab);
  const [browseSpace, setBrowseSpace] = useState<SynologyPhotosSpace>(space);
  const [breadcrumbs, setBreadcrumbs] = useState<NasBreadcrumbNode[]>([ROOT_CRUMB]);
  const [folders, setFolders] = useState<NasFolderEntry[]>([]);
  const [albums, setAlbums] = useState<NasAlbumEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const currentCrumb = breadcrumbs[breadcrumbs.length - 1] ?? ROOT_CRUMB;

  const loadFolders = useCallback(
    async (targetSpace: SynologyPhotosSpace, parentId: number) => {
      if (!sid || !cfg.host) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const list = await listNasPhotoFolders(cfg, sid, {
          space: targetSpace,
          parentId,
          limit: 300,
        });
        setFolders(list);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [cfg, sid],
  );

  const loadAlbums = useCallback(async () => {
    if (!sid || !cfg.host) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const list = await listNasPersonalAlbums(cfg, sid, { limit: 150 });
      setAlbums(list);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [cfg, sid]);

  useEffect(() => {
    if (!visible) return;
    const effectiveTab = pickForPresetOnly ? 'folder' : initialTab;
    setTab(effectiveTab);
    setBrowseSpace(effectiveTab === 'album' ? 'personal' : space);
    setBreadcrumbs([ROOT_CRUMB]);
    if (effectiveTab === 'album') {
      void loadAlbums();
    } else {
      void loadFolders(space, 0);
    }
  }, [initialTab, loadAlbums, loadFolders, pickForPresetOnly, space, visible]);

  const handleSpaceToggle = (nextSpace: SynologyPhotosSpace) => {
    setBrowseSpace(nextSpace);
    setBreadcrumbs([ROOT_CRUMB]);
    if (nextSpace === 'shared' && tab === 'album') {
      setTab('folder');
      void loadFolders('shared', 0);
      return;
    }
    if (tab === 'folder') {
      void loadFolders(nextSpace, 0);
    } else {
      void loadAlbums();
    }
  };

  const handleDrillInto = (folder: NasFolderEntry) => {
    const nextPath =
      currentCrumb.path === '/' ? `/${folder.name}` : `${currentCrumb.path}/${folder.name}`;
    const nextCrumb: NasBreadcrumbNode = {
      id: folder.id,
      name: folder.name,
      path: nextPath,
    };
    setBreadcrumbs((prev) => [...prev, nextCrumb]);
    void loadFolders(browseSpace, folder.id);
  };

  const handleJumpCrumb = (idx: number) => {
    const target = breadcrumbs[idx];
    if (!target) return;
    setBreadcrumbs(breadcrumbs.slice(0, idx + 1));
    void loadFolders(browseSpace, target.id);
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, layout.isWide && styles.backdropWide]}>
        <View
          style={[
            styles.sheet,
            layout.isWide && styles.sheetWide,
            {
              marginBottom: layout.isWide ? Math.max(insets.bottom, 16) : 0,
              paddingTop: 16,
              paddingBottom: layout.isWide ? 18 : Math.max(insets.bottom + 14, 18),
            },
          ]}
        >
          <View style={styles.header}>
            <Text style={styles.title}>
              {pickForPresetOnly ? '选择预设相册目录' : '选择 NAS 评审范围'}
            </Text>
            <Pressable onPress={onClose} hitSlop={8} style={styles.closeBtn}>
              <Ionicons name="close" size={20} color={AppTheme.textSecondary} />
            </Pressable>
          </View>

          <View style={styles.topControls}>
            <View style={styles.segRow}>
              {(
                [
                  { id: 'shared', label: '共享空间' },
                  { id: 'personal', label: '个人空间' },
                ] as const
              ).map((sp) => (
                <Pressable
                  key={sp.id}
                  onPress={() => handleSpaceToggle(sp.id)}
                  style={[styles.segBtn, browseSpace === sp.id && styles.segBtnActive]}
                >
                  <Text
                    style={[
                      styles.segText,
                      browseSpace === sp.id && { color: '#090D14' },
                    ]}
                  >
                    {sp.label}
                  </Text>
                </Pressable>
              ))}
            </View>

            {!pickForPresetOnly && (
              <View style={styles.segRow}>
                <Pressable
                  onPress={() => {
                    setTab('folder');
                    void loadFolders(browseSpace, currentCrumb.id);
                  }}
                  style={[styles.subTabBtn, tab === 'folder' && styles.subTabActive]}
                >
                  <Ionicons
                    name="folder-open-outline"
                    size={14}
                    color={tab === 'folder' ? AppTheme.accentWarm : AppTheme.textSecondary}
                  />
                  <Text
                    style={[
                      styles.subTabText,
                      tab === 'folder' && { color: AppTheme.accentWarm },
                    ]}
                  >
                    文件夹目录树
                  </Text>
                </Pressable>
                <Pressable
                  disabled={browseSpace !== 'personal'}
                  onPress={() => {
                    setTab('album');
                    void loadAlbums();
                  }}
                  style={[
                    styles.subTabBtn,
                    tab === 'album' && styles.subTabActive,
                    browseSpace !== 'personal' && { opacity: 0.38 },
                  ]}
                >
                  <Ionicons
                    name="albums-outline"
                    size={14}
                    color={tab === 'album' ? AppTheme.accentWarm : AppTheme.textSecondary}
                  />
                  <Text
                    style={[
                      styles.subTabText,
                      tab === 'album' && { color: AppTheme.accentWarm },
                    ]}
                  >
                    个人空间相册
                  </Text>
                </Pressable>
              </View>
            )}
          </View>

          {tab === 'folder' && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.crumbScroll}
              contentContainerStyle={styles.crumbRow}
            >
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                return (
                  <React.Fragment key={`${crumb.id}-${crumb.path}`}>
                    {idx > 0 && (
                      <Ionicons name="chevron-forward" size={13} color={AppTheme.textSecondary} />
                    )}
                    <Pressable
                      onPress={() => handleJumpCrumb(idx)}
                      style={[styles.crumbPill, isLast && styles.crumbPillActive]}
                    >
                      <Text style={[styles.crumbText, isLast && styles.crumbTextActive]}>
                        {crumb.name}
                      </Text>
                    </Pressable>
                  </React.Fragment>
                );
              })}
            </ScrollView>
          )}

          {errorMsg && (
            <View style={styles.errBox}>
              <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
              <Text style={styles.errText}>{errorMsg}</Text>
            </View>
          )}

          <ScrollView style={styles.listScroll} contentContainerStyle={styles.listContent}>
            {loading ? (
              <View style={styles.emptyBox}>
                <ActivityIndicator color={AppTheme.accentWarm} />
                <Text style={styles.emptyText}>正在读取群晖目录列表...</Text>
              </View>
            ) : tab === 'folder' ? (
              folders.length === 0 ? (
                <View style={styles.emptyBox}>
                  <Ionicons name="folder-outline" size={32} color={AppTheme.textSecondary} />
                  <Text style={styles.emptyText}>
                    {currentCrumb.id === 0
                      ? '当前空间根目录下暂无子文件夹'
                      : `「${currentCrumb.path}」下没有更多子文件夹，可直接点击下方按钮选择此目录`}
                  </Text>
                </View>
              ) : (
                folders.map((folder) => {
                  const folderPath =
                    currentCrumb.path === '/'
                      ? `/${folder.name}`
                      : `${currentCrumb.path}/${folder.name}`;
                  const nextBreadcrumbs: NasBreadcrumbNode[] = [
                    ...breadcrumbs,
                    { id: folder.id, name: folder.name, path: folderPath },
                  ];
                  return (
                    <Pressable
                      key={folder.id}
                      onPress={() => handleDrillInto(folder)}
                      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                    >
                      <Ionicons name="folder" size={20} color={AppTheme.accentWarm} />
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {folder.name}
                      </Text>
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation();
                          onSelectFolder({
                            space: browseSpace,
                            folderId: folder.id,
                            folderPath,
                            breadcrumbs: nextBreadcrumbs,
                          });
                        }}
                        hitSlop={6}
                        accessibilityRole="button"
                        accessibilityLabel={`直接选择目录 ${folder.name}`}
                        style={({ pressed }) => [
                          styles.inlinePickBtn,
                          pressed && { opacity: 0.72 },
                        ]}
                      >
                        <Text style={styles.inlinePickText}>选择</Text>
                      </Pressable>
                      <Text style={styles.drillHint}>下钻</Text>
                      <Ionicons name="chevron-forward" size={16} color={AppTheme.textSecondary} />
                    </Pressable>
                  );
                })
              )
            ) : albums.length === 0 ? (
              <View style={styles.emptyBox}>
                <Ionicons name="albums-outline" size={32} color={AppTheme.textSecondary} />
                <Text style={styles.emptyText}>个人空间下暂无相册</Text>
              </View>
            ) : (
              albums.map((album) => (
                <Pressable
                  key={album.id}
                  onPress={() => onSelectAlbum(album)}
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                >
                  <Ionicons name="images" size={19} color={AppTheme.accent} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {album.name}
                    </Text>
                    <Text style={styles.rowSub}>
                      {album.itemCount} 项
                      {album.type === 'condition' ? ' · 条件相册' : ''}
                      {album.sharedWithMe
                        ? ' · 与我共享'
                        : album.shared
                          ? ' · 共享'
                          : ''}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={AppTheme.textSecondary} />
                </Pressable>
              ))
            )}
          </ScrollView>

          {tab === 'folder' && (
            <View style={styles.footer}>
              <ActionButton
                variant="warm"
                size="lg"
                fullWidth
                label={
                  pickForPresetOnly
                    ? currentCrumb.id === 0
                      ? '请先进入具体子目录'
                      : `选用「${currentCrumb.path}」`
                    : currentCrumb.id === 0
                      ? `加载${browseSpace === 'shared' ? '共享' : '个人'}空间全部媒体`
                      : `审阅目录「${currentCrumb.path}」`
                }
                disabled={pickForPresetOnly && currentCrumb.id === 0}
                onPress={() =>
                  onSelectFolder({
                    space: browseSpace,
                    folderId: currentCrumb.id,
                    folderPath: currentCrumb.path,
                    breadcrumbs,
                  })
                }
              />
              {!pickForPresetOnly && currentCrumb.id > 0 && onCreatePresetFromFolder && (
                <Pressable
                  onPress={() =>
                    onCreatePresetFromFolder({
                      space: browseSpace,
                      folderPath: currentCrumb.path,
                      folderName: currentCrumb.name,
                    })
                  }
                  style={styles.presetGhostBtn}
                >
                  <Ionicons name="bookmark-outline" size={15} color={AppTheme.accentWarm} />
                  <Text style={styles.presetGhostText}>将此目录存为相机评审预设</Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.76)',
    justifyContent: 'flex-end',
  },
  backdropWide: {
    paddingHorizontal: 16,
  },
  sheet: {
    backgroundColor: AppTheme.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderColor: AppTheme.border,
    paddingHorizontal: 16,
    maxHeight: '84%',
    gap: 10,
  },
  sheetWide: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
    borderRadius: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { color: AppTheme.textPrimary, fontSize: 16, fontWeight: '800' },
  closeBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  topControls: { gap: 8 },
  segRow: { flexDirection: 'row', gap: 8 },
  segBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
    alignItems: 'center',
  },
  segBtnActive: { backgroundColor: AppTheme.accentWarm, borderColor: AppTheme.accentWarm },
  segText: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '700' },
  subTabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  subTabActive: {
    borderColor: 'rgba(255,179,71,0.65)',
    backgroundColor: 'rgba(255,179,71,0.14)',
  },
  subTabText: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '700' },
  crumbScroll: { flexGrow: 0 },
  crumbRow: { alignItems: 'center', gap: 4, paddingVertical: 2 },
  crumbPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: AppTheme.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: AppTheme.border,
  },
  crumbPillActive: {
    borderColor: 'rgba(255,179,71,0.65)',
    backgroundColor: 'rgba(255,179,71,0.16)',
  },
  crumbText: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '600' },
  crumbTextActive: { color: AppTheme.accentWarm, fontWeight: '800' },
  errBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    padding: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.danger,
    backgroundColor: 'rgba(255,107,107,0.08)',
  },
  errText: { flex: 1, color: AppTheme.danger, fontSize: 12 },
  listScroll: { maxHeight: 340 },
  listContent: { gap: 4, paddingVertical: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: AppTheme.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  rowPressed: { backgroundColor: 'rgba(255,255,255,0.06)' },
  rowTitle: { flex: 1, color: AppTheme.textPrimary, fontSize: 14, fontWeight: '700' },
  rowSub: { color: AppTheme.textSecondary, fontSize: 11, marginTop: 2 },
  inlinePickBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.55)',
    backgroundColor: 'rgba(255,179,71,0.14)',
  },
  inlinePickText: { color: AppTheme.accentWarm, fontSize: 11, fontWeight: '800' },
  drillHint: { color: AppTheme.textSecondary, fontSize: 11 },
  emptyBox: { alignItems: 'center', justifyContent: 'center', paddingVertical: 36, gap: 8 },
  emptyText: {
    color: AppTheme.textSecondary,
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 18,
    paddingHorizontal: 20,
  },
  footer: { gap: 8, paddingTop: 4 },
  presetGhostBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'rgba(255,179,71,0.45)',
    backgroundColor: 'rgba(255,179,71,0.08)',
  },
  presetGhostText: { color: AppTheme.accentWarm, fontSize: 12, fontWeight: '700' },
});
