/**
 * 本机相册数据源（Expo SDK 57 `expo-media-library` 新版 OOP API）。
 * 运行时延迟加载以兼容 Web 预览，并在结算页一次性调用 Asset.delete 仅弹一次系统确认框。
 */
import type * as MediaLibraryTypes from 'expo-media-library';
import { Platform } from 'react-native';
import { clusterBurstAssets } from './cullEngine';
import type { CullAsset } from './types';

function getMediaLib(): typeof MediaLibraryTypes {
  if (Platform.OS === 'web') {
    throw new Error('本机系统相册仅支持 iOS / Android 真机与模拟器，Web 端请使用「演示沙盒」或「NAS 相册」');
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-media-library') as typeof MediaLibraryTypes;
}

export async function requestLocalPhotoPermission(): Promise<{
  granted: boolean;
  accessPrivileges: 'all' | 'limited' | 'none';
}> {
  const lib = getMediaLib();
  const current = await lib.getPermissionsAsync();
  const finalPerm = current.granted ? current : await lib.requestPermissionsAsync();
  return {
    granted: finalPerm.granted,
    accessPrivileges: finalPerm.accessPrivileges ?? (finalPerm.granted ? 'all' : 'none'),
  };
}

export async function openLimitedLibraryPicker(): Promise<void> {
  const lib = getMediaLib();
  if (typeof lib.presentPermissionsPicker === 'function') {
    await lib.presentPermissionsPicker();
  }
}

export async function fetchLocalAssets(limit = 180): Promise<CullAsset[]> {
  const lib = getMediaLib();
  const metas = await new lib.Query()
    .within(lib.AssetField.MEDIA_TYPE, [lib.MediaType.IMAGE, lib.MediaType.VIDEO])
    .orderBy({ key: lib.AssetField.CREATION_TIME, ascending: false })
    .limit(limit)
    .exeForMetadata();

  const mapped: CullAsset[] = await Promise.all(
    metas.map(async (meta) => {
      const assetObj = new lib.Asset(meta.id);
      const uri = await assetObj.getUri().catch(() => meta.id);
      let isScreenshot = false;
      const filename = meta.filename ?? `${meta.id}.jpg`;

      if (Platform.OS === 'ios') {
        try {
          const subtypes = await assetObj.getMediaSubtypes();
          isScreenshot = subtypes.includes(lib.MediaSubtype.SCREENSHOT);
        } catch {
          isScreenshot = false;
        }
      }
      if (!isScreenshot) {
        isScreenshot =
          /^screenshot/i.test(filename) || filename.toLowerCase().includes('screenshot');
      }

      const width = meta.width ?? 1200;
      const height = meta.height ?? 1600;
      const durationSec = Math.round((meta.duration ?? 0) / 1000);
      const isVideo = meta.mediaType === lib.MediaType.VIDEO;
      const estimatedBytes = isVideo
        ? Math.max(4_000_000, Math.round((durationSec || 5) * 2_200_000))
        : Math.max(600_000, Math.round((width * height) / 4));

      return {
        id: meta.id,
        source: 'local',
        mediaType: isVideo ? 'video' : 'photo',
        filename,
        uri,
        width,
        height,
        createdAt: meta.creationTime ?? meta.modificationTime ?? Date.now(),
        fileSize: estimatedBytes,
        isScreenshot,
        subtitle: isVideo ? `视频 · ${durationSec}s` : '本机相册',
      };
    }),
  );

  return clusterBurstAssets(mapped);
}

export async function commitLocalFavoritesAndAlbums(
  mutations: { assetId: string; targetAlbumName?: string }[],
): Promise<{ succeeded: string[]; failed: string[] }> {
  const lib = getMediaLib();
  const succeeded: string[] = [];
  const failed: string[] = [];

  const byAlbum = new Map<string, string[]>();
  for (const m of mutations) {
    const album = m.targetAlbumName || '精选相册';
    const list = byAlbum.get(album) ?? [];
    list.push(m.assetId);
    byAlbum.set(album, list);
  }

  for (const [albumTitle, ids] of byAlbum.entries()) {
    try {
      const assets = ids.map((id) => new lib.Asset(id));
      const existing = await lib.Album.get(albumTitle);
      if (existing) {
        await existing.add(assets);
      } else if (assets.length > 0) {
        await lib.Album.create(albumTitle, assets, false);
      }
      succeeded.push(...ids);
    } catch {
      failed.push(...ids);
    }
  }

  return { succeeded, failed };
}

export async function commitLocalTrashBatch(assetIds: string[]): Promise<boolean> {
  if (assetIds.length === 0) return true;
  const lib = getMediaLib();
  try {
    await lib.Asset.delete(assetIds.map((id) => new lib.Asset(id)));
    return true;
  } catch {
    return false;
  }
}
