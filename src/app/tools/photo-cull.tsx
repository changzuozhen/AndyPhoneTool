/**
 * 光筛 · 相册滑卡整理（Phoom 风格）：
 * 集成「任务切片台 ↔ 全屏沉浸滑卡台 ↔ 待结算网格复查页 ↔ NAS 相册连接弹窗」闭环。
 * 与「NAS 下载管理」共享 nasKeychain 原生钥匙串连接配置。
 */
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { Stack, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { KeyboardDoneAccessory } from '@/components/KeyboardDoneAccessory';
import { PrimaryButton } from '@/components/PrimaryButton';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SectionHeader } from '@/components/SectionHeader';
import { BurstFilmstrip } from '@/components/photo-cull/BurstFilmstrip';
import { QuickTagDock } from '@/components/photo-cull/QuickTagDock';
import { SwipeDeckCard, type SwipeDeckCardHandle } from '@/components/photo-cull/SwipeDeckCard';
import { AppLayout, AppTheme } from '@/constants/theme';
import {
  createInitialDeckState,
  cullDeckReducer,
  filterAssetsByScope,
  formatLastActionLabel,
  reconcileReviewedIds,
} from '@/lib/photo-cull/cullEngine';
import { loadDemoAssets } from '@/lib/photo-cull/demoProvider';
import {
  commitLocalFavoritesAndAlbums,
  commitLocalTrashBatch,
  fetchLocalAssets,
  openLimitedLibraryPicker,
  requestLocalPhotoPermission,
} from '@/lib/photo-cull/localMediaProvider';
import { fetchNasPhotoAssets, updateNasPhotoRatings } from '@/lib/photo-cull/nasPhotosProvider';
import type {
  CullAsset,
  CullDecision,
  CullDeckState,
  CullScopeId,
  PendingMutation,
  PhotoSourceKind,
  QuickCapsule,
} from '@/lib/photo-cull/types';
import { formatBytes, normalizeNasServerEndpoint } from '@/lib/synology/formEncoding';
import {
  clearStoredSid,
  DEFAULT_NAS_CONFIG,
  getStoredPassword,
  getStoredSid,
  loadNasConfig,
  loginSynologySession,
  saveNasConfig,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';

const REVIEWED_KEY = 'andy_tool_photo_cull_reviewed_v1';
const CAPSULES_KEY = 'andy_tool_photo_cull_capsules_v1';
const PHOTO_CULL_NAS_ACCESSORY_IDS = {
  host: 'photo-cull-nas-host-kb',
  port: 'photo-cull-nas-port-kb',
  folder: 'photo-cull-nas-folder-kb',
  account: 'photo-cull-nas-account-kb',
  password: 'photo-cull-nas-password-kb',
  otp: 'photo-cull-nas-otp-kb',
} as const;

const DEFAULT_LOCAL_CAPSULES: QuickCapsule[] = [
  {
    id: 'cap-fav',
    label: '精选保留',
    icon: 'star',
    actionKind: 'album',
    targetAlbumName: '光筛精选',
    decision: 'favorite',
    accentColor: AppTheme.accentWarm,
  },
  {
    id: 'cap-travel',
    label: '旅行记忆',
    icon: 'airplane',
    actionKind: 'album',
    targetAlbumName: '旅行记忆',
    decision: 'keep',
    accentColor: AppTheme.accent,
  },
  {
    id: 'cap-family',
    label: '家庭日常',
    icon: 'heart',
    actionKind: 'album',
    targetAlbumName: '家庭日常',
    decision: 'keep',
    accentColor: AppTheme.success,
  },
];

const NAS_STAR_CAPSULES: QuickCapsule[] = [
  {
    id: 'nas-1',
    label: '1★ 淘汰',
    icon: 'trash',
    actionKind: 'synology_star',
    starRating: 1,
    decision: 'trash',
    accentColor: AppTheme.danger,
  },
  {
    id: 'nas-3',
    label: '3★ 入库',
    icon: 'checkmark-circle',
    actionKind: 'synology_star',
    starRating: 3,
    decision: 'keep',
    accentColor: AppTheme.success,
  },
  {
    id: 'nas-4',
    label: '4★ 优选',
    icon: 'sparkles',
    actionKind: 'synology_star',
    starRating: 4,
    decision: 'favorite',
    accentColor: AppTheme.accent,
  },
  {
    id: 'nas-5',
    label: '5★ 精选',
    icon: 'star',
    actionKind: 'synology_star',
    starRating: 5,
    decision: 'favorite',
    accentColor: AppTheme.accentWarm,
  },
];

const SCOPES: { id: CullScopeId; title: string; desc: string; icon: string; tint: string }[] = [
  { id: 'all', title: '未审全部', desc: '按时间倒序逐张速筛', icon: 'sparkles', tint: AppTheme.accent },
  { id: 'blindbox30', title: '随机盲盒 30 张', desc: '每天轻松清理一小把', icon: 'dice', tint: '#A78BFA' },
  { id: 'bursts', title: '连拍对比优选', desc: '同簇胶片条挑最佳表情', icon: 'copy', tint: AppTheme.success },
  { id: 'screenshots', title: '截图专项清理', desc: '清理取件码/临时截图', icon: 'crop', tint: AppTheme.accentWarm },
  { id: 'videos', title: '大体积视频', desc: '快速定位高占用视频', icon: 'videocam', tint: AppTheme.accent },
  { id: 'nas_folder', title: 'NAS 成组审片', desc: 'RAW+JPG 同词干打星标记', icon: 'camera', tint: AppTheme.danger },
];

export default function PhotoCullScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const topCardRef = useRef<SwipeDeckCardHandle>(null);

  const [viewMode, setViewMode] = useState<'home' | 'deck' | 'review'>('home');
  const [source, setSource] = useState<PhotoSourceKind>('demo');
  const [scope, setScope] = useState<CullScopeId>('all');
  const [allAssets, setAllAssets] = useState<CullAsset[]>(() => loadDemoAssets());
  const [reviewedIds, setReviewedIds] = useState<Record<string, CullDecision>>({});
  const [localCapsules, setLocalCapsules] = useState<QuickCapsule[]>(DEFAULT_LOCAL_CAPSULES);
  const [localPerm, setLocalPerm] = useState<'unknown' | 'all' | 'limited' | 'denied'>('unknown');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // 群晖 NAS 相册会话
  const [nasCfg, setNasCfg] = useState<NasServerConfig>(DEFAULT_NAS_CONFIG);
  const [fotoSid, setFotoSid] = useState<string | null>(null);
  const [nasModalOpen, setNasModalOpen] = useState(false);
  const [hostInput, setHostInput] = useState('');
  const [portInput, setPortInput] = useState('5001');
  const [schemeInput, setSchemeInput] = useState<'https' | 'http'>('https');
  const [spaceInput, setSpaceInput] = useState<'shared' | 'personal'>('shared');
  const [folderInput, setFolderInput] = useState('/camera');
  const [accountInput, setAccountInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [nasModalError, setNasModalError] = useState<string | null>(null);

  const nasScrollRef = useRef<ScrollView>(null);
  const hostInputRef = useRef<TextInput>(null);
  const portInputRef = useRef<TextInput>(null);
  const folderInputRef = useRef<TextInput>(null);
  const accountInputRef = useRef<TextInput>(null);
  const passwordInputRef = useRef<TextInput>(null);
  const otpInputRef = useRef<TextInput>(null);
  const iosAccessoryId = (id: string) => (Platform.OS === 'ios' ? id : undefined);

  const openNasModal = useCallback(() => {
    setNasModalError(null);
    setNasModalOpen(true);
  }, []);

  const closeNasModal = useCallback(() => {
    Keyboard.dismiss();
    setNasModalOpen(false);
  }, []);

  const [deckState, setDeckState] = useState<CullDeckState>(() =>
    createInitialDeckState(loadDemoAssets()),
  );
  const [deckMutationSeq, bumpDeckMutationSeq] = useReducer((x: number) => x + 1, 0);
  const [storageHydrated, setStorageHydrated] = useState(false);
  const lastPersistedReviewedRef = useRef<string | null>(null);

  const dispatchDeck = useCallback((action: Parameters<typeof cullDeckReducer>[1]) => {
    setDeckState((prev) => cullDeckReducer(prev, action));
    bumpDeckMutationSeq();
  }, []);

  const handleUndo = useCallback(() => {
    if (deckState.history.length === 0) return;
    if (Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
    dispatchDeck({ type: 'UNDO' });
  }, [deckState.history.length, dispatchDeck]);

  const handleRescuePending = useCallback(
    (assetId: string) => {
      if (Platform.OS !== 'web') {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
      dispatchDeck({ type: 'RESCUE_PENDING', assetId });
    },
    [dispatchDeck],
  );

  useEffect(() => {
    (async () => {
      try {
        const [revRaw, capRaw, cfg, sid, pass] = await Promise.all([
          AsyncStorage.getItem(REVIEWED_KEY),
          AsyncStorage.getItem(CAPSULES_KEY),
          loadNasConfig(),
          getStoredSid('Foto'),
          getStoredPassword(),
        ]);
        if (revRaw) {
          const parsed = JSON.parse(revRaw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const parsedReviewed = parsed as Record<string, CullDecision>;
            lastPersistedReviewedRef.current = JSON.stringify(parsedReviewed);
            setReviewedIds(parsedReviewed);
            setDeckState((prev) =>
              prev.history.length === 0
                ? createInitialDeckState(
                    filterAssetsByScope(prev.assets, 'all', parsedReviewed),
                    parsedReviewed,
                    prev.pendingMutations,
                  )
                : prev,
            );
          } else {
            lastPersistedReviewedRef.current = '{}';
          }
        } else {
          lastPersistedReviewedRef.current = '{}';
        }
        if (capRaw) setLocalCapsules(JSON.parse(capRaw));
        setNasCfg(cfg);
        setHostInput(cfg.host);
        setPortInput(String(cfg.port));
        setSchemeInput(cfg.scheme);
        setSpaceInput(cfg.photosSpace);
        setFolderInput(cfg.photosFolder);
        setAccountInput(cfg.account);
        if (pass) setPasswordInput(pass);
        if (sid) setFotoSid(sid);
      } catch {
        // 忽略损坏缓存
        lastPersistedReviewedRef.current = '{}';
      } finally {
        setStorageHydrated(true);
      }
    })();
  }, []);

  useEffect(() => {
    if (deckMutationSeq === 0) return;
    setReviewedIds((prev) => {
      const reconciled = reconcileReviewedIds(prev, deckState.assets, deckState.reviewedIds);
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(reconciled);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((key) => prev[key] === reconciled[key])
      ) {
        return prev;
      }
      return reconciled;
    });
  }, [deckMutationSeq, deckState.assets, deckState.reviewedIds]);

  useEffect(() => {
    if (!storageHydrated) return;
    const serialized = JSON.stringify(reviewedIds);
    if (serialized === lastPersistedReviewedRef.current) return;
    lastPersistedReviewedRef.current = serialized;
    AsyncStorage.setItem(REVIEWED_KEY, serialized).catch(() => {});
  }, [reviewedIds, storageHydrated]);

  const rebuildDeck = useCallback(
    (
      pool: CullAsset[],
      nextScope: CullScopeId,
      rev: Record<string, CullDecision>,
      pend: Record<string, PendingMutation>,
    ) => {
      const filtered = filterAssetsByScope(pool, nextScope, rev);
      setDeckState(createInitialDeckState(filtered, rev, pend));
    },
    [],
  );

  const refreshSource = useCallback(
    async (targetSource?: PhotoSourceKind) => {
      const active = targetSource ?? source;
      setLoading(true);
      setErrorMsg(null);
      try {
        let loaded: CullAsset[] = [];
        if (active === 'demo') {
          loaded = loadDemoAssets();
        } else if (active === 'local') {
          const perm = await requestLocalPhotoPermission();
          setLocalPerm(
            perm.granted ? (perm.accessPrivileges === 'limited' ? 'limited' : 'all') : 'denied',
          );
          if (!perm.granted) throw new Error('未获得系统相册权限，请在系统设置开启');
          loaded = await fetchLocalAssets(180);
        } else if (active === 'synology') {
          if (!nasCfg.host || !fotoSid) {
            openNasModal();
            throw new Error('请先连接群晖 NAS 相册账号');
          }
          loaded = await fetchNasPhotoAssets(nasCfg, fotoSid, 160);
        }
        setAllAssets(loaded);
        rebuildDeck(loaded, scope, reviewedIds, deckState.pendingMutations);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [deckState.pendingMutations, fotoSid, nasCfg, openNasModal, rebuildDeck, reviewedIds, scope, source],
  );

  const handleSourceSwitch = (next: PhotoSourceKind) => {
    setSource(next);
    const nextScope: CullScopeId = next === 'synology' ? 'nas_folder' : 'all';
    setScope(nextScope);
    void refreshSource(next);
  };

  const openScopeDeck = (nextScope: CullScopeId) => {
    setScope(nextScope);
    rebuildDeck(allAssets, nextScope, reviewedIds, deckState.pendingMutations);
    setViewMode('deck');
  };

  const handleNasLogin = async () => {
    Keyboard.dismiss();
    const fallbackPort = Number(portInput) || (schemeInput === 'https' ? 5001 : 5000);
    const normalized = normalizeNasServerEndpoint(hostInput, schemeInput, fallbackPort);
    if (!normalized.host || !accountInput.trim() || !passwordInput) {
      const msg = '请填写 NAS 地址、账号与密码';
      setNasModalError(msg);
      setErrorMsg(msg);
      return;
    }
    setSchemeInput(normalized.scheme);
    setHostInput(normalized.host);
    setPortInput(String(normalized.port));
    setAuthBusy(true);
    setNasModalError(null);
    setErrorMsg(null);
    try {
      const nextCfg: NasServerConfig = {
        scheme: normalized.scheme,
        host: normalized.host,
        port: normalized.port,
        account: accountInput.trim(),
        photosSpace: spaceInput,
        photosFolder: folderInput.trim() || '/camera',
      };
      const res = await loginSynologySession(nextCfg, passwordInput, 'Foto', otpInput);
      await saveNasConfig(nextCfg);
      setNasCfg(nextCfg);
      setFotoSid(res.sid);
      setOtpInput('');
      setNasModalError(null);
      setNasModalOpen(false);
      setSource('synology');
      setScope('nas_folder');
      setLoading(true);
      const loaded = await fetchNasPhotoAssets(nextCfg, res.sid, 160);
      setAllAssets(loaded);
      rebuildDeck(loaded, 'nas_folder', reviewedIds, deckState.pendingMutations);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setNasModalError(msg);
      setErrorMsg(msg);
    } finally {
      setAuthBusy(false);
      setLoading(false);
    }
  };

  const handleOtpSubmit = () => {
    Keyboard.dismiss();
    if (!authBusy && hostInput.trim() && accountInput.trim() && passwordInput) {
      void handleNasLogin();
    }
  };

  const handleAddAlbumCapsule = async (albumName: string) => {
    const clean = albumName.trim();
    if (!clean) return;
    const palette = [AppTheme.accent, '#A78BFA', '#F472B6', AppTheme.success, AppTheme.accentWarm];
    const nextCap: QuickCapsule = {
      id: `cap-${Date.now()}`,
      label: clean,
      icon: 'folder-open',
      actionKind: 'album',
      targetAlbumName: clean,
      decision: 'keep',
      accentColor: palette[localCapsules.length % palette.length],
    };
    const next = [...localCapsules, nextCap];
    setLocalCapsules(next);
    await AsyncStorage.setItem(CAPSULES_KEY, JSON.stringify(next));
  };

  const handleCommitBatch = async () => {
    const items = Object.values(deckState.pendingMutations);
    if (items.length === 0) return;
    setSubmitting(true);
    try {
      const committedIds: string[] = [];
      const notes: string[] = [];

      const localAlbums = items.filter(
        (m) => m.asset.source === 'local' && m.decision !== 'trash' && m.targetAlbumName,
      );
      const localTrash = items.filter((m) => m.asset.source === 'local' && m.decision === 'trash');
      const synoItems = items.filter((m) => m.asset.source === 'synology');
      const demoItems = items.filter((m) => m.asset.source === 'demo');

      if (localAlbums.length > 0) {
        const res = await commitLocalFavoritesAndAlbums(
          localAlbums.map((m) => ({ assetId: m.assetId, targetAlbumName: m.targetAlbumName })),
        );
        committedIds.push(...res.succeeded);
        if (res.succeeded.length > 0) notes.push(`归入相册 ${res.succeeded.length} 项`);
      }

      if (localTrash.length > 0) {
        const ok = await commitLocalTrashBatch(localTrash.map((m) => m.assetId));
        if (ok) {
          committedIds.push(...localTrash.map((m) => m.assetId));
          notes.push(`移入系统「最近删除」${localTrash.length} 项`);
        } else {
          notes.push('已取消系统删除确认');
        }
      }

      if (synoItems.length > 0 && fotoSid) {
        const res = await updateNasPhotoRatings(
          nasCfg,
          fotoSid,
          synoItems.map((m) => ({
            itemIds: m.asset.synologyItemIds ?? [],
            rating: m.starRating ?? (m.decision === 'trash' ? 1 : m.decision === 'favorite' ? 5 : 3),
          })),
        );
        if (res.succeededCount > 0) {
          committedIds.push(...synoItems.map((m) => m.assetId));
          notes.push(`写回群晖星标 ${res.succeededCount} 组`);
        }
      }

      if (demoItems.length > 0) {
        committedIds.push(...demoItems.map((m) => m.assetId));
        notes.push(`演示结算 ${demoItems.length} 项`);
      }

      if (committedIds.length > 0) {
        dispatchDeck({ type: 'COMMIT_PENDING_SUCCESS', committedIds });
      }
      const summary = notes.join('；') || '已完成';
      if (Platform.OS !== 'web') Alert.alert('结算完成', summary);
      else setErrorMsg(summary);
    } finally {
      setSubmitting(false);
    }
  };

  const pendingItems = useMemo(
    () => Object.values(deckState.pendingMutations),
    [deckState.pendingMutations],
  );
  const trashBytes = useMemo(
    () => pendingItems.filter((m) => m.decision === 'trash').reduce((a, m) => a + m.asset.fileSize, 0),
    [pendingItems],
  );
  const activeCapsules = source === 'synology' ? NAS_STAR_CAPSULES : localCapsules;
  const undoCount = deckState.history.length;
  const lastHistoryEntry = undoCount > 0 ? deckState.history[undoCount - 1] : null;
  const lastActionSummary = useMemo(
    () => (lastHistoryEntry ? formatLastActionLabel(lastHistoryEntry) : ''),
    [lastHistoryEntry],
  );

  // === 视图 2：全屏 Phoom 滑卡台 ===
  if (viewMode === 'deck') {
    const currentAsset = deckState.assets[deckState.currentIndex];
    const nextAsset = deckState.assets[deckState.currentIndex + 1];
    const total = deckState.assets.length;
    const progress = total > 0 ? Math.min(1, deckState.currentIndex / total) : 1;

    return (
      <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <View style={styles.deckTopBar}>
          <Pressable onPress={() => setViewMode('home')} style={styles.iconBtn}>
            <Ionicons name="chevron-down" size={20} color={AppTheme.textPrimary} />
          </Pressable>
          <View style={styles.progressWrap}>
            <Text style={styles.progressLabel}>
              {currentAsset ? `${deckState.currentIndex + 1} / ${total}` : `完成 (${total})`}
            </Text>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
            </View>
          </View>
          <Pressable
            onPress={handleUndo}
            disabled={undoCount === 0}
            accessibilityRole="button"
            accessibilityLabel={undoCount > 0 ? `撤销上一步：${lastActionSummary}` : '撤销'}
            style={[
              styles.iconBtn,
              undoCount > 0 && styles.iconBtnUndoReady,
              undoCount === 0 && { opacity: 0.35 },
            ]}
          >
            <Ionicons
              name="arrow-undo"
              size={18}
              color={undoCount > 0 ? AppTheme.accentWarm : AppTheme.textPrimary}
            />
          </Pressable>
          <Pressable
            onPress={() => dispatchDeck({ type: 'TOGGLE_ZOOM_LOCK', scale: 2.5 })}
            style={[styles.iconBtn, deckState.zoomLocked && styles.iconBtnActive]}
          >
            <Ionicons
              name={deckState.zoomLocked ? 'lock-closed' : 'scan'}
              size={17}
              color={deckState.zoomLocked ? '#fff' : AppTheme.textPrimary}
            />
          </Pressable>
          <Pressable onPress={() => setViewMode('review')} style={styles.reviewPill}>
            <Ionicons name="layers" size={14} color={AppTheme.danger} />
            <Text style={styles.reviewCount}>{pendingItems.length}</Text>
          </Pressable>
        </View>

        <View style={styles.deckStage}>
          {currentAsset ? (
            <>
              {nextAsset && (
                <SwipeDeckCard
                  key={nextAsset.id}
                  asset={nextAsset}
                  isTop={false}
                  zoomLocked={false}
                  zoomScale={1}
                  onSwipeDecision={() => {}}
                />
              )}
              <SwipeDeckCard
                key={currentAsset.id}
                ref={topCardRef}
                asset={currentAsset}
                isTop={true}
                zoomLocked={deckState.zoomLocked}
                zoomScale={deckState.zoomScale}
                onSwipeDecision={(decision) => dispatchDeck({ type: 'DECIDE_CURRENT', decision })}
              />
            </>
          ) : (
            <View style={styles.emptyCard}>
              <Ionicons name="checkmark-done-circle" size={52} color={AppTheme.success} />
              <Text style={styles.emptyTitle}>本切片已筛完</Text>
              <Text style={styles.emptyDesc}>共有 {pendingItems.length} 项待结算，点击下方统一确认执行。</Text>
              {lastHistoryEntry && (
                <Text style={styles.emptyLastAction} numberOfLines={1}>
                  最近操作：{lastActionSummary}
                </Text>
              )}
              <PrimaryButton label={`前往待结算 (${pendingItems.length})`} onPress={() => setViewMode('review')} />
              {undoCount > 0 && (
                <Pressable
                  onPress={handleUndo}
                  accessibilityRole="button"
                  accessibilityLabel={`撤销上一步：${lastActionSummary}`}
                  style={({ pressed }) => [styles.emptyUndoBtn, pressed && { opacity: 0.78 }]}
                >
                  <Ionicons name="arrow-undo" size={17} color={AppTheme.accentWarm} />
                  <Text style={styles.emptyUndoBtnText}>
                    {undoCount > 1 ? `撤销上一步 (共 ${undoCount} 步)` : '撤销上一步'}
                  </Text>
                </Pressable>
              )}
            </View>
          )}
        </View>

        {currentAsset && (
          <View style={styles.bottomDeckBar}>
            <BurstFilmstrip
              currentAsset={currentAsset}
              allAssets={allAssets}
              onSelectAsset={(assetId) => dispatchDeck({ type: 'JUMP_TO_ASSET', assetId })}
            />
            <QuickTagDock
              capsules={activeCapsules}
              allowCreateAlbum={source !== 'synology'}
              onPressCapsule={(capsule) =>
                dispatchDeck({ type: 'DECIDE_CURRENT', decision: capsule.decision, capsule })
              }
              onCreateAlbum={handleAddAlbumCapsule}
            />
            {lastHistoryEntry && (
              <Pressable
                onPress={handleUndo}
                accessibilityRole="button"
                accessibilityLabel={`一键撤销：${lastActionSummary}`}
                style={({ pressed }) => [styles.undoBanner, pressed && { opacity: 0.82 }]}
              >
                <View style={styles.undoBannerLeft}>
                  <Ionicons name="arrow-undo-circle" size={18} color={AppTheme.accentWarm} />
                  <Text style={styles.undoBannerSummary} numberOfLines={1} ellipsizeMode="tail">
                    上一步：{lastActionSummary}
                  </Text>
                </View>
                <View style={styles.undoBannerCta}>
                  <Text style={styles.undoBannerCtaText}>
                    {undoCount > 1 ? `一键撤销 (${undoCount})` : '一键撤销'}
                  </Text>
                </View>
              </Pressable>
            )}
            <View style={styles.actionRow}>
              <Pressable
                onPress={() => topCardRef.current?.triggerSwipe('trash')}
                accessibilityRole="button"
                accessibilityLabel="待删"
                style={({ pressed }) => [styles.actionItem, pressed && { opacity: 0.72 }]}
              >
                <View style={[styles.circleBtn, { borderColor: AppTheme.danger }]}>
                  <Ionicons name="close" size={24} color={AppTheme.danger} />
                </View>
                <Text style={[styles.actionCaption, { color: AppTheme.danger }]}>待删</Text>
              </Pressable>

              <Pressable
                onPress={() => topCardRef.current?.triggerSwipe('skip')}
                accessibilityRole="button"
                accessibilityLabel="跳过"
                style={({ pressed }) => [styles.actionItem, pressed && { opacity: 0.72 }]}
              >
                <View style={[styles.circleBtn, styles.circleSmall, { borderColor: AppTheme.accent }]}>
                  <Ionicons name="arrow-down" size={18} color={AppTheme.accent} />
                </View>
                <Text style={[styles.actionCaption, { color: AppTheme.accent }]}>跳过</Text>
              </Pressable>

              <Pressable
                onPress={handleUndo}
                disabled={undoCount === 0}
                accessibilityRole="button"
                accessibilityLabel={undoCount > 0 ? `撤销上一步：${lastActionSummary}` : '撤销'}
                style={({ pressed }) => [
                  styles.actionItem,
                  undoCount === 0 && { opacity: 0.35 },
                  pressed && undoCount > 0 && { opacity: 0.72 },
                ]}
              >
                <View
                  style={[
                    styles.circleBtn,
                    styles.circleUndo,
                    undoCount > 0 && styles.circleUndoActive,
                  ]}
                >
                  <Ionicons
                    name="arrow-undo"
                    size={19}
                    color={undoCount > 0 ? AppTheme.accentWarm : AppTheme.textSecondary}
                  />
                  {undoCount > 1 && (
                    <View style={styles.undoStepBadge}>
                      <Text style={styles.undoStepBadgeText}>
                        {undoCount > 99 ? '99+' : undoCount}
                      </Text>
                    </View>
                  )}
                </View>
                <Text
                  style={[
                    styles.actionCaption,
                    { color: undoCount > 0 ? AppTheme.accentWarm : AppTheme.textSecondary },
                  ]}
                >
                  撤销
                </Text>
              </Pressable>

              <Pressable
                onPress={() => topCardRef.current?.triggerSwipe('favorite')}
                accessibilityRole="button"
                accessibilityLabel="精选"
                style={({ pressed }) => [styles.actionItem, pressed && { opacity: 0.72 }]}
              >
                <View style={[styles.circleBtn, styles.circleSmall, { borderColor: AppTheme.accentWarm }]}>
                  <Ionicons name="star" size={18} color={AppTheme.accentWarm} />
                </View>
                <Text style={[styles.actionCaption, { color: AppTheme.accentWarm }]}>精选</Text>
              </Pressable>

              <Pressable
                onPress={() => topCardRef.current?.triggerSwipe('keep')}
                accessibilityRole="button"
                accessibilityLabel="保留"
                style={({ pressed }) => [styles.actionItem, pressed && { opacity: 0.72 }]}
              >
                <View style={[styles.circleBtn, { borderColor: AppTheme.success }]}>
                  <Ionicons name="checkmark" size={24} color={AppTheme.success} />
                </View>
                <Text style={[styles.actionCaption, { color: AppTheme.success }]}>保留</Text>
              </Pressable>
            </View>
          </View>
        )}
      </View>
    );
  }

  // === 视图 3：待结算网格复查页 ===
  if (viewMode === 'review') {
    return (
      <View style={[styles.root, { paddingBottom: insets.bottom }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <ScreenHeader
          title={`待结算队列 (${pendingItems.length})`}
          onBack={() => setViewMode('home')}
          rightSlot={
            undoCount > 0 ? (
              <Pressable
                onPress={handleUndo}
                accessibilityRole="button"
                accessibilityLabel={`撤销最近操作：${lastActionSummary}`}
                style={[styles.iconBtn, styles.iconBtnUndoReady]}
              >
                <Ionicons name="arrow-undo" size={17} color={AppTheme.accentWarm} />
              </Pressable>
            ) : undefined
          }
        />
        <Text style={styles.reviewSub}>
          预计清理 {formatBytes(trashBytes)} · 点击任意缩略图可立即「救回」
        </Text>

        <FlatList
          data={pendingItems}
          keyExtractor={(it) => it.assetId}
          numColumns={3}
          contentContainerStyle={styles.reviewGrid}
          columnWrapperStyle={pendingItems.length > 0 ? { gap: 8 } : undefined}
          ListEmptyComponent={
            <View style={styles.emptyCard}>
              <Text style={styles.emptyDesc}>当前没有待提交的删除或星标记录</Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => handleRescuePending(item.assetId)}
              style={styles.reviewCell}
            >
              <Image source={{ uri: item.asset.uri }} style={styles.cellImg} contentFit="cover" />
              <View
                style={[
                  styles.cellBadge,
                  {
                    backgroundColor:
                      item.decision === 'trash'
                        ? AppTheme.danger
                        : item.targetAlbumName
                          ? AppTheme.accent
                          : AppTheme.accentWarm,
                  },
                ]}
              >
                <Text style={styles.cellBadgeText} numberOfLines={1}>
                  {item.starRating
                    ? `${item.starRating}★`
                    : item.decision === 'trash'
                      ? '待删'
                      : item.targetAlbumName || '精选'}
                </Text>
              </View>
            </Pressable>
          )}
        />

        {(undoCount > 0 || pendingItems.length > 0) && (
          <View style={styles.reviewFooter}>
            {lastHistoryEntry && (
              <Pressable
                onPress={handleUndo}
                accessibilityRole="button"
                accessibilityLabel={`撤销最近操作：${lastActionSummary}`}
                style={({ pressed }) => [styles.reviewUndoBanner, pressed && { opacity: 0.82 }]}
              >
                <View style={styles.undoBannerLeft}>
                  <Ionicons name="arrow-undo-circle" size={18} color={AppTheme.accentWarm} />
                  <Text style={styles.undoBannerSummary} numberOfLines={1} ellipsizeMode="tail">
                    最近操作：{lastActionSummary}
                  </Text>
                </View>
                <View style={styles.undoBannerCta}>
                  <Text style={styles.undoBannerCtaText}>
                    {undoCount > 1 ? `撤销最近操作 (${undoCount})` : '撤销最近操作'}
                  </Text>
                </View>
              </Pressable>
            )}
            {pendingItems.length > 0 && (
              <PrimaryButton
                label={submitting ? '正在提交...' : `一次性确认提交 (${pendingItems.length} 项)`}
                onPress={() => void handleCommitBatch()}
                disabled={submitting}
              />
            )}
          </View>
        )}
      </View>
    );
  }

  // === 视图 1：整理台首页 ===
  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader
        title="相册滑卡整理"
        onBack={() => router.back()}
        rightSlot={
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable onPress={openNasModal} style={styles.iconBtn}>
              <Ionicons
                name={fotoSid ? 'server' : 'server-outline'}
                size={17}
                color={fotoSid ? AppTheme.success : AppTheme.textSecondary}
              />
            </Pressable>
            <Pressable onPress={() => void refreshSource()} style={styles.iconBtn}>
              {loading ? (
                <ActivityIndicator size="small" color={AppTheme.accent} />
              ) : (
                <Ionicons name="refresh" size={17} color={AppTheme.accent} />
              )}
            </Pressable>
          </View>
        }
      />

      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}>
        <View style={styles.sourceBar}>
          {[
            { id: 'local' as const, label: '本机相册' },
            { id: 'synology' as const, label: 'NAS 相册' },
            { id: 'demo' as const, label: '演示沙盒' },
          ].map((opt) => (
            <Pressable
              key={opt.id}
              onPress={() => handleSourceSwitch(opt.id)}
              style={[styles.sourceBtn, source === opt.id && styles.sourceBtnActive]}
            >
              <Text style={[styles.sourceText, source === opt.id && styles.sourceTextActive]}>
                {opt.label}
              </Text>
            </Pressable>
          ))}
        </View>

        {source === 'local' && localPerm === 'limited' && (
          <Pressable
            onPress={() => {
              void openLimitedLibraryPicker().then(() => refreshSource('local'));
            }}
            style={styles.noticeBox}
          >
            <Text style={styles.noticeText}>当前为受限照片权限，点此扩展允许访问的照片范围</Text>
          </Pressable>
        )}

        {errorMsg && (
          <View style={[styles.noticeBox, { borderColor: AppTheme.danger }]}>
            <Text style={[styles.noticeText, { color: AppTheme.danger }]}>{errorMsg}</Text>
          </View>
        )}

        <View style={styles.kpiRow}>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>待筛池总数</Text>
            <Text style={styles.kpiValue}>{allAssets.length}</Text>
            <Text style={styles.kpiHint}>已累计审过 {Object.keys(reviewedIds).length} 张</Text>
          </View>
          <Pressable onPress={() => setViewMode('review')} style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>待结算变更</Text>
            <Text style={[styles.kpiValue, { color: pendingItems.length > 0 ? AppTheme.accentWarm : AppTheme.textPrimary }]}>
              {pendingItems.length}
            </Text>
            <Text style={styles.kpiHint}>预计清理 {formatBytes(trashBytes)}</Text>
          </Pressable>
        </View>

        <SectionHeader title="选择整理切片" />
        <View style={styles.scopeGrid}>
          {SCOPES.map((sc) => {
            const count = filterAssetsByScope(allAssets, sc.id, reviewedIds).length;
            return (
              <Pressable key={sc.id} onPress={() => openScopeDeck(sc.id)} style={styles.scopeCard}>
                <View style={styles.scopeTop}>
                  <Ionicons
                    name={sc.icon as React.ComponentProps<typeof Ionicons>['name']}
                    size={20}
                    color={sc.tint}
                  />
                  <Text style={styles.scopeCount}>{count}</Text>
                </View>
                <Text style={styles.scopeTitle}>{sc.title}</Text>
                <Text style={styles.scopeDesc}>{sc.desc}</Text>
              </Pressable>
            );
          })}
        </View>

        <Pressable
          onPress={() => {
            lastPersistedReviewedRef.current = '{}';
            setReviewedIds({});
            AsyncStorage.removeItem(REVIEWED_KEY).catch(() => {});
            rebuildDeck(allAssets, scope, {}, deckState.pendingMutations);
          }}
          style={styles.resetBtn}
        >
          <Text style={styles.resetText}>重置本地已审跳过记录</Text>
        </Pressable>
      </ScrollView>

      {/* 群晖相册配置弹窗 */}
      <Modal visible={nasModalOpen} transparent animationType="slide" onRequestClose={closeNasModal}>
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={Keyboard.dismiss}
            accessible={false}
          />
          <KeyboardAvoidingView
            style={styles.modalKav}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            pointerEvents="box-none"
          >
            <View
              style={[
                styles.modalCardWrap,
                {
                  paddingTop: Math.max(insets.top + 12, 20),
                  paddingBottom: Math.max(insets.bottom + 12, 20),
                },
              ]}
              pointerEvents="box-none"
            >
              <View style={styles.modalCard}>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>连接群晖 Synology Photos</Text>
                  <View style={styles.modalHeaderActions}>
                    <Pressable
                      onPress={Keyboard.dismiss}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="收起键盘"
                      style={({ pressed }) => [styles.dismissKbBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="chevron-down" size={14} color={AppTheme.textSecondary} />
                      <Text style={styles.dismissKbText}>收起键盘</Text>
                    </Pressable>
                    <Pressable
                      onPress={closeNasModal}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel="关闭弹窗"
                      style={({ pressed }) => [styles.modalCloseBtn, pressed && { opacity: 0.72 }]}
                    >
                      <Ionicons name="close" size={18} color={AppTheme.textSecondary} />
                    </Pressable>
                  </View>
                </View>

                <ScrollView
                  ref={nasScrollRef}
                  style={styles.modalScroll}
                  contentContainerStyle={styles.modalScrollContent}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  showsVerticalScrollIndicator={false}
                >
                  <View style={styles.segRow}>
                    {(['https', 'http'] as const).map((s) => (
                      <Pressable
                        key={s}
                        onPress={() => {
                          setSchemeInput(s);
                          if (portInput === '5001' || portInput === '5000') setPortInput(s === 'https' ? '5001' : '5000');
                        }}
                        style={[styles.segBtn, schemeInput === s && styles.segActive]}
                      >
                        <Text style={[styles.segText, schemeInput === s && { color: '#fff' }]}>{s.toUpperCase()}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <TextInput
                    ref={hostInputRef}
                    value={hostInput}
                    onChangeText={setHostInput}
                    placeholder="NAS 主机名或局域网 IP（如 nas.local）"
                    placeholderTextColor={AppTheme.textSecondary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="next"
                    submitBehavior="submit"
                    inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.host)}
                    onSubmitEditing={() => portInputRef.current?.focus()}
                    style={styles.input}
                  />
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <TextInput
                      ref={portInputRef}
                      value={portInput}
                      onChangeText={setPortInput}
                      placeholder="5001"
                      placeholderTextColor={AppTheme.textSecondary}
                      keyboardType="number-pad"
                      returnKeyType="next"
                      submitBehavior="submit"
                      inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.port)}
                      onSubmitEditing={() => folderInputRef.current?.focus()}
                      style={[styles.input, { flex: 1 }]}
                    />
                    <TextInput
                      ref={folderInputRef}
                      value={folderInput}
                      onChangeText={setFolderInput}
                      placeholder="相册目录如 /camera"
                      placeholderTextColor={AppTheme.textSecondary}
                      autoCapitalize="none"
                      autoCorrect={false}
                      returnKeyType="next"
                      submitBehavior="submit"
                      inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.folder)}
                      onSubmitEditing={() => accountInputRef.current?.focus()}
                      style={[styles.input, { flex: 2 }]}
                    />
                  </View>
                  <View style={styles.segRow}>
                    {[
                      { id: 'shared' as const, label: '共享空间' },
                      { id: 'personal' as const, label: '个人空间' },
                    ].map((sp) => (
                      <Pressable
                        key={sp.id}
                        onPress={() => setSpaceInput(sp.id)}
                        style={[styles.segBtn, spaceInput === sp.id && styles.segActive]}
                      >
                        <Text style={[styles.segText, spaceInput === sp.id && { color: '#fff' }]}>{sp.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <TextInput
                    ref={accountInputRef}
                    value={accountInput}
                    onChangeText={setAccountInput}
                    placeholder="DSM 账号"
                    placeholderTextColor={AppTheme.textSecondary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    textContentType="username"
                    returnKeyType="next"
                    submitBehavior="submit"
                    inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.account)}
                    onSubmitEditing={() => passwordInputRef.current?.focus()}
                    style={styles.input}
                  />
                  <TextInput
                    ref={passwordInputRef}
                    value={passwordInput}
                    onChangeText={setPasswordInput}
                    placeholder="DSM 密码"
                    placeholderTextColor={AppTheme.textSecondary}
                    secureTextEntry
                    textContentType="password"
                    returnKeyType="next"
                    submitBehavior="submit"
                    inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.password)}
                    onFocus={() => {
                      setTimeout(() => nasScrollRef.current?.scrollToEnd({ animated: true }), 120);
                    }}
                    onSubmitEditing={() => otpInputRef.current?.focus()}
                    style={styles.input}
                  />
                  <TextInput
                    ref={otpInputRef}
                    value={otpInput}
                    onChangeText={setOtpInput}
                    placeholder="6 位动态验证码（开启 2FA 时填写）"
                    placeholderTextColor={AppTheme.textSecondary}
                    keyboardType="number-pad"
                    textContentType="oneTimeCode"
                    returnKeyType="done"
                    submitBehavior="blurAndSubmit"
                    inputAccessoryViewID={iosAccessoryId(PHOTO_CULL_NAS_ACCESSORY_IDS.otp)}
                    onFocus={() => {
                      setTimeout(() => nasScrollRef.current?.scrollToEnd({ animated: true }), 120);
                    }}
                    onSubmitEditing={handleOtpSubmit}
                    style={styles.input}
                  />
                  {nasModalError && (
                    <View style={styles.modalErrorBox}>
                      <Ionicons name="alert-circle" size={15} color={AppTheme.danger} />
                      <Text style={styles.modalErrorText}>{nasModalError}</Text>
                    </View>
                  )}
                  <PrimaryButton
                    label={authBusy ? '正在拉取相册...' : '登录并加载目录'}
                    onPress={() => void handleNasLogin()}
                    disabled={authBusy}
                  />
                  <View style={{ flexDirection: 'row', alignItems: 'center', paddingTop: 2 }}>
                    {fotoSid && (
                      <Pressable
                        onPress={() => {
                          Keyboard.dismiss();
                          void clearStoredSid('Foto').then(() => {
                            setFotoSid(null);
                            setNasModalOpen(false);
                          });
                        }}
                      >
                        <Text style={{ color: AppTheme.danger, fontSize: 13 }}>退出相册会话</Text>
                      </Pressable>
                    )}
                    <Pressable onPress={closeNasModal} style={{ marginLeft: 'auto' }}>
                      <Text style={{ color: AppTheme.textSecondary, fontSize: 13 }}>关闭</Text>
                    </Pressable>
                  </View>
                </ScrollView>
              </View>
            </View>
          </KeyboardAvoidingView>
        </View>
        {Object.values(PHOTO_CULL_NAS_ACCESSORY_IDS).map((nativeID) => (
          <KeyboardDoneAccessory key={nativeID} nativeID={nativeID} />
        ))}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: AppTheme.background },
  scroll: { paddingHorizontal: AppLayout.screenPaddingX, paddingTop: 12, gap: 14 },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  iconBtnActive: { backgroundColor: AppTheme.accent, borderColor: AppTheme.accent },
  iconBtnUndoReady: {
    borderColor: 'rgba(255, 179, 71, 0.55)',
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
  },
  sourceBar: {
    flexDirection: 'row',
    backgroundColor: AppTheme.surface,
    borderRadius: 12,
    padding: 4,
    borderWidth: 1,
    borderColor: AppTheme.border,
    gap: 4,
  },
  sourceBtn: { flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: 'center' },
  sourceBtnActive: { backgroundColor: AppTheme.accent },
  sourceText: { color: AppTheme.textSecondary, fontSize: 13, fontWeight: '700' },
  sourceTextActive: { color: '#fff' },
  noticeBox: {
    backgroundColor: AppTheme.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: AppTheme.accentWarm,
    padding: 12,
  },
  noticeText: { color: AppTheme.textPrimary, fontSize: 12 },
  kpiRow: { flexDirection: 'row', gap: 10 },
  kpiCard: {
    flex: 1,
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 14,
  },
  kpiLabel: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '600' },
  kpiValue: { color: AppTheme.textPrimary, fontSize: 24, fontWeight: '800', marginTop: 4 },
  kpiHint: { color: AppTheme.textSecondary, fontSize: 11, marginTop: 2 },
  scopeGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  scopeCard: {
    width: '48.3%',
    backgroundColor: AppTheme.surface,
    borderRadius: AppLayout.cardRadius,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 13,
    gap: 6,
  },
  scopeTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  scopeCount: { color: AppTheme.textSecondary, fontSize: 15, fontWeight: '800' },
  scopeTitle: { color: AppTheme.textPrimary, fontSize: 14, fontWeight: '700' },
  scopeDesc: { color: AppTheme.textSecondary, fontSize: 11, lineHeight: 15 },
  resetBtn: {
    borderWidth: 1,
    borderColor: AppTheme.border,
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
  },
  resetText: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '600' },
  deckTopBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 8 },
  progressWrap: { flex: 1, gap: 4 },
  progressLabel: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  progressTrack: { height: 4, borderRadius: 2, backgroundColor: AppTheme.surfaceElevated, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: AppTheme.accent },
  reviewPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 36,
    borderRadius: 12,
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  reviewCount: { color: AppTheme.textPrimary, fontSize: 13, fontWeight: '800' },
  deckStage: { flex: 1, marginHorizontal: 14, marginVertical: 4 },
  emptyCard: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    gap: 12,
    backgroundColor: AppTheme.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  emptyTitle: { color: AppTheme.textPrimary, fontSize: 18, fontWeight: '800' },
  emptyDesc: { color: AppTheme.textSecondary, fontSize: 13, textAlign: 'center', lineHeight: 19 },
  emptyLastAction: {
    color: AppTheme.accentWarm,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  emptyUndoBtn: {
    alignSelf: 'stretch',
    minHeight: AppLayout.buttonHeight,
    borderRadius: AppLayout.buttonRadius,
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.55)',
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 18,
  },
  emptyUndoBtnText: {
    color: AppTheme.accentWarm,
    fontSize: 15,
    fontWeight: '700',
  },
  bottomDeckBar: { paddingBottom: 6 },
  undoBanner: {
    marginHorizontal: 14,
    marginBottom: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.45)',
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  reviewUndoBanner: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255, 179, 71, 0.45)',
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  undoBannerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  undoBannerSummary: {
    flex: 1,
    color: AppTheme.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  undoBannerCta: {
    backgroundColor: AppTheme.accentWarm,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  undoBannerCtaText: {
    color: '#090D14',
    fontSize: 12,
    fontWeight: '800',
  },
  actionRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'flex-end',
    gap: 14,
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 6,
  },
  actionItem: {
    alignItems: 'center',
    gap: 4,
  },
  actionCaption: {
    fontSize: 10,
    fontWeight: '700',
  },
  circleBtn: {
    width: 50,
    height: 50,
    borderRadius: 25,
    borderWidth: 2,
    backgroundColor: AppTheme.surfaceElevated,
    justifyContent: 'center',
    alignItems: 'center',
  },
  circleSmall: { width: 40, height: 40, borderRadius: 20 },
  circleUndo: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderColor: AppTheme.border,
    position: 'relative',
  },
  circleUndoActive: {
    borderColor: AppTheme.accentWarm,
    backgroundColor: 'rgba(255, 179, 71, 0.14)',
  },
  undoStepBadge: {
    position: 'absolute',
    top: -5,
    right: -6,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: AppTheme.accentWarm,
    justifyContent: 'center',
    alignItems: 'center',
  },
  undoStepBadgeText: {
    color: '#090D14',
    fontSize: 10,
    fontWeight: '800',
  },
  reviewSub: { color: AppTheme.textSecondary, fontSize: 12, paddingHorizontal: 16, paddingBottom: 8 },
  reviewGrid: { padding: 12, gap: 8, flexGrow: 1 },
  reviewCell: {
    flex: 1 / 3,
    aspectRatio: 1,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: AppTheme.surface,
    borderWidth: 1,
    borderColor: AppTheme.border,
  },
  cellImg: { width: '100%', height: '100%' },
  cellBadge: { position: 'absolute', top: 5, left: 5, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  cellBadgeText: { color: '#090D14', fontSize: 10, fontWeight: '800' },
  reviewFooter: {
    padding: 16,
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: AppTheme.border,
    backgroundColor: AppTheme.surface,
  },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.72)' },
  modalKav: { flex: 1 },
  modalCardWrap: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  modalCard: {
    backgroundColor: AppTheme.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: AppTheme.border,
    padding: 18,
    maxHeight: '100%',
    flexShrink: 1,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
    flexShrink: 0,
  },
  modalHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dismissKbBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: AppTheme.border,
    backgroundColor: AppTheme.background,
  },
  dismissKbText: {
    color: AppTheme.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  modalCloseBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  modalScrollContent: {
    gap: 10,
  },
  modalErrorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.danger,
    backgroundColor: AppTheme.background,
  },
  modalErrorText: {
    flex: 1,
    color: AppTheme.danger,
    fontSize: 12,
  },
  modalTitle: { flex: 1, color: AppTheme.textPrimary, fontSize: 16, fontWeight: '800' },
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
  segActive: { backgroundColor: AppTheme.accent, borderColor: AppTheme.accent },
  segText: { color: AppTheme.textSecondary, fontSize: 12, fontWeight: '700' },
  input: {
    backgroundColor: AppTheme.background,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: AppTheme.border,
    color: AppTheme.textPrimary,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
});
