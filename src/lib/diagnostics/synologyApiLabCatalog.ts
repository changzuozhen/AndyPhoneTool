/**
 * Synology Photos / FileStation 已验证只读 API 目录与脱敏工具（无 RN 依赖，供调试页与 node --test 共用）。
 * 数据基线：DSM 7.2+ / Synology Photos 1.9.1-10928（P1–P11 真机实测 + 开源资料交叉验证）。
 */

export type LabCategoryId =
  | 'all'
  | 'meta'
  | 'rating_filter'
  | 'browse'
  | 'timeline_search'
  | 'filestation'
  | 'pitfalls';

export type LabSpace = 'personal' | 'shared';
export type LabSessionScope = 'Foto' | 'FileStation' | 'none';

export interface SynologyApiLabEndpoint {
  id: string;
  category: Exclude<LabCategoryId, 'all' | 'pitfalls'>;
  title: string;
  apiPersonal: string;
  apiShared?: string;
  method: string;
  version: string;
  verifiedRange: string;
  sessionScope: LabSessionScope;
  supportsSpaceToggle: boolean;
  needsRating?: boolean;
  optionalFolderIdArray?: boolean;
  optionalFolderIdScalar?: boolean;
  needsItemIds?: boolean;
  needsKeyword?: boolean;
  needsFolderPath?: boolean;
  benchmarkNote: string;
  summary: string;
}

export interface SynologyApiPitfall {
  id: string;
  severity: 'danger' | 'warm' | 'accent';
  title: string;
  api: string;
  detail: string;
  workaround: string;
}

export const LAB_CATEGORIES: readonly { id: LabCategoryId; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'rating_filter', label: '星级过滤' },
  { id: 'browse', label: '目录与相册' },
  { id: 'timeline_search', label: '时间线与搜索' },
  { id: 'meta', label: '能力与账号' },
  { id: 'filestation', label: 'FileStation' },
  { id: 'pitfalls', label: '避坑清单' },
];

export const LAB_RATING_PRESETS: readonly { label: string; value: string }[] = [
  { label: '1★', value: '[1]' },
  { label: '0★ 未标', value: '[0]' },
  { label: '2★', value: '[2]' },
  { label: '1–5★ 已标', value: '[1,2,3,4,5]' },
  { label: '3–5★ 好评', value: '[3,4,5]' },
];

export const SYNOLOGY_API_LAB_ENDPOINTS: readonly SynologyApiLabEndpoint[] = [
  {
    id: 'api_info',
    category: 'meta',
    title: 'API 能力与版本探测',
    apiPersonal: 'SYNO.API.Info',
    method: 'query',
    version: '1',
    verifiedRange: 'v1',
    sessionScope: 'none',
    supportsSpaceToggle: false,
    benchmarkNote: '~265ms',
    summary: '无需登录即可查询目标 DSM 各 SYNO.Foto* / FileStation API 的 minVersion..maxVersion。',
  },
  {
    id: 'user_info',
    category: 'meta',
    title: '当前 Photos 用户信息',
    apiPersonal: 'SYNO.Foto.UserInfo',
    method: 'get',
    version: '1',
    verifiedRange: 'v1',
    sessionScope: 'Foto',
    supportsSpaceToggle: false,
    benchmarkNote: '<100ms',
    summary: '用于确认当前 Foto 会话有效（区分会话过期与共享空间受限）及获取 user_id。',
  },
  {
    id: 'count_with_filter',
    category: 'rating_filter',
    title: '服务端按星级计数（方案 A）',
    apiPersonal: 'SYNO.Foto.Browse.Item',
    apiShared: 'SYNO.FotoTeam.Browse.Item',
    method: 'count_with_filter',
    version: '2',
    verifiedRange: 'v1..v7 (实测 v2)',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    needsRating: true,
    optionalFolderIdArray: true,
    benchmarkNote: '1–5★ ~186ms / 0★ ~859ms',
    summary: '全库或单目录按 rating 数组精确计数（0..5 互斥完备，严禁传 album_id / album=[id]）。',
  },
  {
    id: 'list_with_filter',
    category: 'rating_filter',
    title: '服务端按星级列举（无叠放）',
    apiPersonal: 'SYNO.Foto.Browse.Item',
    apiShared: 'SYNO.FotoTeam.Browse.Item',
    method: 'list_with_filter',
    version: '2',
    verifiedRange: 'v1..v7 (实测 v2)',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    needsRating: true,
    optionalFolderIdArray: true,
    benchmarkNote: '1★ ~125ms / 0★ ~1172ms',
    summary: '全局 1★ 清理中心主链路。返回平铺单文件，无 SimilarItem 叠放；目录过滤须用 folder=[id]。',
  },
  {
    id: 'folder_list',
    category: 'browse',
    title: '文件夹目录树列表',
    apiPersonal: 'SYNO.Foto.Browse.Folder',
    apiShared: 'SYNO.FotoTeam.Browse.Folder',
    method: 'list',
    version: '2',
    verifiedRange: 'v1..v2',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    optionalFolderIdScalar: true,
    benchmarkNote: '快（分页 limit=500）',
    summary: '按父目录逐级下钻；根目录优先缺省 id，部分机型空列表可回退 id=0。',
  },
  {
    id: 'item_count',
    category: 'browse',
    title: '全库 / 单目录总数',
    apiPersonal: 'SYNO.Foto.Browse.Item',
    apiShared: 'SYNO.FotoTeam.Browse.Item',
    method: 'count',
    version: '1',
    verifiedRange: 'v1..v7',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    optionalFolderIdScalar: true,
    benchmarkNote: '<100ms',
    summary: '传 folder_id 查目录总数，缺省查全库总数（与 count_with_filter 交叉对账）。',
  },
  {
    id: 'item_list',
    category: 'browse',
    title: '标准媒体分页列表',
    apiPersonal: 'SYNO.Foto.Browse.Item',
    apiShared: 'SYNO.FotoTeam.Browse.Item',
    method: 'list',
    version: '2',
    verifiedRange: 'v1..v7',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    optionalFolderIdScalar: true,
    benchmarkNote: 'limit=500 ~363ms',
    summary: '常规浏览、同词干副文件回查及相册全量扫描（严禁用 list_with_filter 替代相册扫描）。',
  },
  {
    id: 'item_get',
    category: 'browse',
    title: '批量详情读取（数组 ID）',
    apiPersonal: 'SYNO.Foto.Browse.Item',
    apiShared: 'SYNO.FotoTeam.Browse.Item',
    method: 'get',
    version: '2',
    verifiedRange: 'v1..v7',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    needsItemIds: true,
    benchmarkNote: '单批轻量',
    summary: '用于 EXIF/GPS 补全或解开 SimilarItem 成员；id 必须为 JSON 数组 [123,456]。',
  },
  {
    id: 'album_list',
    category: 'browse',
    title: '个人空间相册列表',
    apiPersonal: 'SYNO.Foto.Browse.Album',
    method: 'list',
    version: '4',
    verifiedRange: 'v1..v5',
    sessionScope: 'Foto',
    supportsSpaceToggle: false,
    benchmarkNote: '快',
    summary: '仅个人空间支持；列出普通相册与条件相册基础元数据及 item_count。',
  },
  {
    id: 'condition_album_list',
    category: 'browse',
    title: '条件相册列表（直返规则）',
    apiPersonal: 'SYNO.Foto.Browse.ConditionAlbum',
    method: 'list',
    version: '4',
    verifiedRange: 'v1..v4（共享空间无此 API）',
    sessionScope: 'Foto',
    supportsSpaceToggle: false,
    benchmarkNote: '快',
    summary: 'v4 不传 additional 即直接返回 condition（含 rating/camera/folder_filter/keyword）。',
  },
  {
    id: 'timeline_get',
    category: 'timeline_search',
    title: '时间线日期切片',
    apiPersonal: 'SYNO.Foto.Browse.Timeline',
    apiShared: 'SYNO.FotoTeam.Browse.Timeline',
    method: 'get',
    version: '6',
    verifiedRange: 'v1..v6',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    benchmarkNote: '快（method=get）',
    summary: '返回按年/月/日聚合的 section 数组，仅支持 method=get（传 list 会报 103）。',
  },
  {
    id: 'similar_timeline_get',
    category: 'timeline_search',
    title: '相似叠放时间线',
    apiPersonal: 'SYNO.Foto.Browse.SimilarTimeline',
    apiShared: 'SYNO.FotoTeam.Browse.SimilarTimeline',
    method: 'get',
    version: '2',
    verifiedRange: 'v1..v2',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    benchmarkNote: '快',
    summary: 'Synology Photos 1.9.1 网页端时间线默认使用的叠放视图时间线接口。',
  },
  {
    id: 'similar_item_list',
    category: 'timeline_search',
    title: '相似照片叠放列表',
    apiPersonal: 'SYNO.Foto.Browse.SimilarItem',
    apiShared: 'SYNO.FotoTeam.Browse.SimilarItem',
    method: 'list',
    version: '2',
    verifiedRange: 'v1..v2',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    benchmarkNote: '中等',
    summary: '返回折叠组代表项及 similar.item_id / top_pick；删除前必须用 Browse.Item.get 解开。',
  },
  {
    id: 'search_filter_list',
    category: 'timeline_search',
    title: '搜索筛选分面（list）',
    apiPersonal: 'SYNO.Foto.Search.Filter',
    apiShared: 'SYNO.FotoTeam.Search.Filter',
    method: 'list',
    version: '4',
    verifiedRange: 'v1..v4',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    benchmarkNote: '偏慢（~1933ms）',
    summary: '返回 15 个筛选分面键（含 rating 值域 [0..5] 与 favorite）；勿放常规列表热路径。',
  },
  {
    id: 'search_filter_similar',
    category: 'timeline_search',
    title: '搜索筛选分面（list_in_similar）',
    apiPersonal: 'SYNO.Foto.Search.Filter',
    apiShared: 'SYNO.FotoTeam.Search.Filter',
    method: 'list_in_similar',
    version: '4',
    verifiedRange: 'v4（1.9 网页端同源）',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    benchmarkNote: '中等',
    summary: '通过 setting JSON 按需开关 camera/lens/iso/aperture/geocoding/rating，减少响应体。',
  },
  {
    id: 'search_list_item',
    category: 'timeline_search',
    title: '全库关键词检索',
    apiPersonal: 'SYNO.Foto.Search.Search',
    apiShared: 'SYNO.FotoTeam.Search.Search',
    method: 'list_item',
    version: '7',
    verifiedRange: 'v1..v7',
    sessionScope: 'Foto',
    supportsSpaceToggle: true,
    needsKeyword: true,
    benchmarkNote: '按关键字规模',
    summary: '支持按文件名、标签、人物、地点关键词检索，返回结构同 Browse.Item。',
  },
  {
    id: 'video_download_info',
    category: 'meta',
    title: '视频原片直出能力（Download）',
    apiPersonal: 'SYNO.Foto.Download',
    apiShared: 'SYNO.FotoTeam.Download',
    method: 'query',
    version: '1',
    verifiedRange: 'v1..v2（通过 SYNO.API.Info 探测）',
    sessionScope: 'none',
    supportsSpaceToggle: true,
    benchmarkNote: '<100ms',
    summary: '只读探测 Download 原片直出 API 可用性与版本范围（LAN/direct 首选零转码硬解）。',
  },
  {
    id: 'video_streaming_info',
    category: 'meta',
    title: '视频转码串流能力（Streaming）',
    apiPersonal: 'SYNO.Foto.Streaming',
    apiShared: 'SYNO.FotoTeam.Streaming',
    method: 'query',
    version: '1',
    verifiedRange: 'v1..v2（通过 SYNO.API.Info 探测）',
    sessionScope: 'none',
    supportsSpaceToggle: true,
    benchmarkNote: '<100ms',
    summary: '只读探测 Streaming 串流 API 可用性与版本范围（Relay 中继场景优先选用）。',
  },
  {
    id: 'filestation_list_share',
    category: 'filestation',
    title: 'FileStation 共享目录 / 子目录列表',
    apiPersonal: 'SYNO.FileStation.List',
    method: 'list_share',
    version: '2',
    verifiedRange: 'v1..v2',
    sessionScope: 'FileStation',
    supportsSpaceToggle: false,
    needsFolderPath: true,
    benchmarkNote: '快',
    summary: '跨设备同步分片与下载工具依赖；填入 folder_path 时自动切为 method=list。',
  },
];

export const SYNOLOGY_API_PITFALLS: readonly SynologyApiPitfall[] = [
  {
    id: 'album_filter_broken',
    severity: 'danger',
    title: 'list_with_filter 传 album_id 或 album=[id] 严重越界',
    api: 'SYNO.Foto.Browse.Item (list_with_filter / count_with_filter)',
    detail:
      'P6 实测：传 album_id 时 count 暴涨至 126089（远超个人库 56999）且混入相册外照片；传 album=[id] 时静默退化为全库 1178。',
    workaround: '相册场景严禁使用 list_with_filter，改用 Browse.Item.list(album_id, limit=500) 分页扫描。',
  },
  {
    id: 'folder_array_param',
    severity: 'warm',
    title: 'folder_id 与 folder=[id] 参数名不可混用',
    api: 'SYNO.Foto(Team).Browse.Item',
    detail: 'method=list / count 使用标量 folder_id=123；method=list_with_filter / count_with_filter 必须传数组 folder=[123]。',
    workaround: '统一通过构造器按 method 分流生成参数。',
  },
  {
    id: 'item_get_array_id',
    severity: 'warm',
    title: 'Browse.Item.get 必须使用 JSON 数组 id=[...]',
    api: 'SYNO.Foto(Team).Browse.Item.get',
    detail: '传非数组 id=123 时 DSM 会返回空的 additional，导致 EXIF / rating / thumbnail 缺失。',
    workaround: '始终使用 JSON.stringify(itemIds)。',
  },
  {
    id: 'person_additional_600',
    severity: 'warm',
    title: 'Browse.Item 的 additional 不支持 "person"',
    api: 'SYNO.Foto.Browse.Item',
    detail: '传入 "person" 会直接触发 DSM 错误码 600（invalid parameter）。',
    workaround: '人物查询改走 Browse.Person + Browse.Item(person_id=...)。',
  },
  {
    id: 'album_passphrase_mutex',
    severity: 'warm',
    title: 'album_id 与 passphrase 严格互斥（120）',
    api: 'SYNO.Foto.Browse.Item',
    detail: '同时传递 album_id 与 passphrase 会触发 DSM 120 参数条件错误。',
    workaround: '拥有者相册仅传 album_id，无权限时再回退仅传 passphrase。',
  },
  {
    id: 'fototeam_no_condition_album',
    severity: 'accent',
    title: '共享空间不存在 SYNO.FotoTeam.Browse.ConditionAlbum',
    api: 'SYNO.FotoTeam.Browse.ConditionAlbum',
    detail: '1.9.1-10928 实测 SYNO.API.Info 中无此接口，不可基于条件相册设计双空间通用逻辑。',
    workaround: '全局 1★ 直查统一走 Browse.Item.list_with_filter。',
  },
  {
    id: 'no_recycle_bin_api',
    severity: 'danger',
    title: '无 App 级回收站 API，且无法以普通权限检测 DSM 回收站开关',
    api: 'SYNO.Foto(Team).Browse.Item.delete / SYNO.Core.Share',
    detail: '删除是否进 #recycle 完全取决于共享文件夹 / homes 设置；SYNO.Core.Share enable_recycle_bin 需管理员权限（普通账号报 105）。',
    workaround: 'UI 必须保留 DSM 回收站不可逆警示与显式勾选确认门禁。',
  },
  {
    id: 'similar_stack_warning',
    severity: 'warm',
    title: 'SimilarItem 返回叠放代表项，不可直接按单卡盲删',
    api: 'SYNO.Foto(Team).Browse.SimilarItem',
    detail: '网页端时间线默认叠放相似照片（带 similar.item_id / top_pick），可能混合不同星级照片。',
    workaround: '清理流程首选 Browse.Item.list_with_filter；若用 SimilarItem 须先 Browse.Item.get 解开并逐项核对 rating。',
  },
  {
    id: 'search_filter_slow',
    severity: 'accent',
    title: 'Search.Filter.list 耗时约 1.9s',
    api: 'SYNO.Foto.Search.Filter.list',
    detail: '实测比 Browse.Item.list_with_filter（~125ms）慢一个数量级。',
    workaround: '不要放入首页或列表热路径，仅在确需分面枚举时按需拉取或用 list_in_similar。',
  },
];

const API_INFO_LAB_QUERY = [
  'SYNO.API.Info',
  'SYNO.Foto.UserInfo',
  'SYNO.Foto.Browse.Item',
  'SYNO.FotoTeam.Browse.Item',
  'SYNO.Foto.Browse.Folder',
  'SYNO.FotoTeam.Browse.Folder',
  'SYNO.Foto.Browse.Album',
  'SYNO.Foto.Browse.ConditionAlbum',
  'SYNO.Foto.Browse.Timeline',
  'SYNO.FotoTeam.Browse.Timeline',
  'SYNO.Foto.Browse.SimilarItem',
  'SYNO.FotoTeam.Browse.SimilarItem',
  'SYNO.Foto.Browse.SimilarTimeline',
  'SYNO.FotoTeam.Browse.SimilarTimeline',
  'SYNO.Foto.Search.Filter',
  'SYNO.FotoTeam.Search.Filter',
  'SYNO.Foto.Search.Search',
  'SYNO.FotoTeam.Search.Search',
  'SYNO.Foto.Download',
  'SYNO.FotoTeam.Download',
  'SYNO.Foto.Streaming',
  'SYNO.FotoTeam.Streaming',
  'SYNO.FileStation.List',
].join(',');

export interface LabRequestOptions {
  space?: LabSpace;
  ratingJson?: string;
  folderId?: string;
  itemIdsRaw?: string;
  keyword?: string;
  folderPath?: string;
  sid?: string;
}

export function buildLabRequestParams(
  endpoint: SynologyApiLabEndpoint,
  options: LabRequestOptions = {},
): Record<string, string> {
  const space: LabSpace = endpoint.supportsSpaceToggle ? (options.space ?? 'personal') : 'personal';
  const api =
    space === 'shared' && endpoint.apiShared ? endpoint.apiShared : endpoint.apiPersonal;

  const params: Record<string, string> = {
    api,
    version: endpoint.version,
    method: endpoint.method,
  };

  if (endpoint.id === 'api_info') {
    params.query = API_INFO_LAB_QUERY;
  } else if (endpoint.id === 'video_download_info') {
    params.api = 'SYNO.API.Info';
    params.version = '1';
    params.method = 'query';
    params.query =
      space === 'shared' ? 'SYNO.FotoTeam.Download' : 'SYNO.Foto.Download';
  } else if (endpoint.id === 'video_streaming_info') {
    params.api = 'SYNO.API.Info';
    params.version = '1';
    params.method = 'query';
    params.query =
      space === 'shared' ? 'SYNO.FotoTeam.Streaming' : 'SYNO.Foto.Streaming';
  } else if (endpoint.id === 'count_with_filter') {
    params.rating = options.ratingJson || '[1]';
    const fid = Number((options.folderId ?? '').trim());
    if (Number.isInteger(fid) && fid > 0) params.folder = `[${fid}]`;
  } else if (endpoint.id === 'list_with_filter') {
    params.rating = options.ratingJson || '[1]';
    params.offset = '0';
    params.limit = '10';
    params.sort_by = 'takentime';
    params.sort_direction = 'desc';
    params.additional = '["resolution","rating","thumbnail"]';
    const fid = Number((options.folderId ?? '').trim());
    if (Number.isInteger(fid) && fid > 0) params.folder = `[${fid}]`;
  } else if (endpoint.id === 'folder_list') {
    params.offset = '0';
    params.limit = '20';
    const fid = Number((options.folderId ?? '').trim());
    if (Number.isInteger(fid) && fid > 0) params.id = String(fid);
  } else if (endpoint.id === 'item_count') {
    const fid = Number((options.folderId ?? '').trim());
    if (Number.isInteger(fid) && fid > 0) params.folder_id = String(fid);
  } else if (endpoint.id === 'item_list') {
    params.offset = '0';
    params.limit = '10';
    params.sort_by = 'takentime';
    params.sort_direction = 'desc';
    params.additional = '["resolution","rating","thumbnail"]';
    const fid = Number((options.folderId ?? '').trim());
    if (Number.isInteger(fid) && fid > 0) params.folder_id = String(fid);
  } else if (endpoint.id === 'item_get') {
    const ids = (options.itemIdsRaw ?? '')
      .split(/[,\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    params.id = JSON.stringify(ids);
    params.additional = '["resolution","rating","exif","gps","thumbnail"]';
  } else if (endpoint.id === 'album_list' || endpoint.id === 'condition_album_list') {
    params.offset = '0';
    params.limit = '20';
  } else if (endpoint.id === 'similar_item_list') {
    params.offset = '0';
    params.limit = '10';
    params.sort_by = 'takentime';
    params.sort_direction = 'desc';
    params.additional = '["resolution","rating","thumbnail"]';
  } else if (endpoint.id === 'search_filter_similar') {
    params.setting =
      '{"rating":true,"favorite":true,"item_type":true,"camera":true,"lens":false,"iso":false,"aperture":false,"focal_length_group":false,"exposure_time_group":false,"flash":false,"general_tag":false,"geocoding":false,"person":false,"time":false}';
  } else if (endpoint.id === 'search_list_item') {
    params.keyword = (options.keyword ?? '').trim() || 'IMG';
    params.offset = '0';
    params.limit = '10';
    params.additional = '["resolution","rating","thumbnail"]';
  } else if (endpoint.id === 'filestation_list_share') {
    const p = (options.folderPath ?? '').trim();
    if (p) {
      params.method = 'list';
      params.folder_path = p;
      params.limit = '20';
    }
  }

  if (endpoint.sessionScope !== 'none' && options.sid) {
    params._sid = options.sid;
  }
  return params;
}

const SENSITIVE_KEY_RE =
  /(_sid|^sid$|synotoken|passphrase|password|secret|token|cookie|sharing_link|cache_key|email|phone|ip|host|address)/i;
const NAME_OR_PATH_KEY_RE = /(^filename$|^path$|^real_path$|^folder_path$|^keyword$)/i;

function maskFilename(raw: string): string {
  const dot = raw.lastIndexOf('.');
  return dot > 0 ? `<file${raw.slice(dot)}>` : '<file>';
}

/**
 * 严格脱敏响应体：保留结构键名、计数、版本与星级，隐藏 token/passphrase/文件名/路径/GPS/用户姓名。
 */
export function sanitizeLabResponseForDisplay(value: unknown, depth = 0): unknown {
  if (depth > 6) return '<truncated>';
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    if (value.startsWith('http://') || value.startsWith('https://')) return '<url>';
    return value.length > 80 ? `${value.slice(0, 40)}…` : value;
  }
  if (Array.isArray(value)) {
    const slice = value.slice(0, 5).map((item) => sanitizeLabResponseForDisplay(item, depth + 1));
    if (value.length > 5) {
      slice.push(`<+${value.length - 5} more>`);
    }
    return slice;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '<redacted>';
      } else if (k === 'latitude' || k === 'longitude') {
        out[k] = '<coord>';
      } else if (k === 'filename' && typeof v === 'string') {
        out[k] = maskFilename(v);
      } else if (NAME_OR_PATH_KEY_RE.test(k) && typeof v === 'string') {
        out[k] = '<redacted-path>';
      } else if (k === 'name' && typeof v === 'string' && !/^SYNO\./.test(v)) {
        out[k] = `<str:${v.length}>`;
      } else {
        out[k] = sanitizeLabResponseForDisplay(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function formatLabSnippet(
  endpoint: SynologyApiLabEndpoint,
  options: Omit<LabRequestOptions, 'sid'> = {},
): string {
  const params = buildLabRequestParams(endpoint, {
    ...options,
    sid: endpoint.sessionScope !== 'none' ? '<SID>' : undefined,
  });
  return `// ${endpoint.title}（${endpoint.verifiedRange}）
await postSynologyForm('<BASE_URL>', '/webapi/entry.cgi', ${JSON.stringify(params, null, 2)});`;
}
