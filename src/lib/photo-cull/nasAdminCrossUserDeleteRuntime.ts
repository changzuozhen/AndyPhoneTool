/**
 * 跨用户共享相册「管理员跨库物理删除（FileStation /homes）」RN 运行时薄适配层。
 */
import { logActionEvent } from '@/lib/diagnostics/appLogger';
import { runWithFileStationSession } from '@/lib/synology/fileStationClient';
import {
  postSynologyForm,
  SynologyApiError,
  type NasServerConfig,
} from '@/lib/synology/nasKeychain';
import {
  executeCrossUserPersonalDeleteWorkflow,
  mergeNasDeleteResults,
  type CrossUserDeleteFailureItem,
  type CrossUserDeleteResult,
  type CrossUserPostSynologyFormFn,
  type RunFsSessionFn,
} from './crossUserDeleteWorkflow';
import type { NasCleanupGroupItem } from './types';

export {
  mergeNasDeleteResults,
  type CrossUserDeleteFailureItem,
  type CrossUserDeleteResult,
  type CrossUserPostSynologyFormFn,
  type RunFsSessionFn,
};

export async function deleteCrossUserPersonalGroupsViaFileStation(
  cfg: NasServerConfig,
  fotoSid: string,
  groups: readonly NasCleanupGroupItem[],
  options?: {
    currentFotoUserId?: number | null;
    albumPassphrase?: string;
    onSessionExpiredRelogin?: () => Promise<string | null>;
    onProgress?: (info: { done: number; total: number; currentTitle: string }) => void;
    abortSignal?: { aborted: boolean };
    postFormFn?: CrossUserPostSynologyFormFn;
    runFsSessionFn?: RunFsSessionFn;
    pollIntervalMs?: number;
  },
): Promise<CrossUserDeleteResult> {
  return executeCrossUserPersonalDeleteWorkflow(cfg, fotoSid, groups, {
    postForm: options?.postFormFn ?? postSynologyForm,
    runFsSession: options?.runFsSessionFn ?? ((c, op) => runWithFileStationSession(c, op)),
    createApiError: (code, message, errors) => new SynologyApiError(code, message, errors),
    onLog: (meta) => {
      logActionEvent(
        'cull.nas.cross_user_fs_delete',
        `管理员跨库物理清理完成：成功 ${meta.succeededCount} 组，失败 ${meta.failedCount} 组`,
        {
          level: meta.failedCount > 0 ? 'warn' : 'info',
          durationMs: meta.durationMs,
          meta,
        },
      );
    },
    currentFotoUserId: options?.currentFotoUserId,
    albumPassphrase: options?.albumPassphrase,
    onSessionExpiredRelogin: options?.onSessionExpiredRelogin,
    onProgress: options?.onProgress,
    abortSignal: options?.abortSignal,
    pollIntervalMs: options?.pollIntervalMs,
  });
}
