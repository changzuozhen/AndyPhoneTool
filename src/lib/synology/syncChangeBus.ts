/**
 * 跨模块本地可同步状态变更通知轻量总线（零依赖，避免偏好模块与 NAS 同步运行时循环引用）。
 */

export type SyncableLocalEditDomain =
  | 'photoCullPrefs'
  | 'capsules'
  | 'toolHubPinnedIds'
  | 'netSpeedOverlay'
  | 'deckDisplay'
  | 'cameraPresets'
  | 'bookmarks'
  | 'pendingRatings';

export interface SyncableLocalEditEvent {
  domain: SyncableLocalEditDomain;
  timestamp: number;
}

const editListeners = new Set<(event: SyncableLocalEditEvent) => void>();

export function emitLocalSyncDomainEdited(
  domain: SyncableLocalEditDomain,
  timestamp = Date.now(),
): void {
  const event: SyncableLocalEditEvent = { domain, timestamp };
  for (const listener of editListeners) {
    try {
      listener(event);
    } catch {
      // 单个监听者异常不影响主流程
    }
  }
}

export function subscribeLocalSyncDomainEdited(
  listener: (event: SyncableLocalEditEvent) => void,
): () => void {
  editListeners.add(listener);
  return () => {
    editListeners.delete(listener);
  };
}
