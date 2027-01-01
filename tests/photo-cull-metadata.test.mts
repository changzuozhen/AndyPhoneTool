import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizePhotoMetadata,
  PhotoMetadataLruCache,
  type MetadataAssetSummary,
} from '../src/lib/photo-cull/photoMetadata.ts';
import {
  buildSynologyMetadataEndpointKey,
  buildSynologyMetadataInFlightKey,
  createSynologyMetadataCapabilityCache,
  shouldDowngradeSynologyAdditionalOnError120,
} from '../src/lib/photo-cull/synologyMetadataStrategy.ts';

function makeAsset(overrides?: Partial<MetadataAssetSummary>): MetadataAssetSummary {
  return {
    id: 'asset-1',
    source: 'local',
    mediaType: 'photo',
    filename: 'DSC01234.ARW',
    width: 6000,
    height: 4000,
    createdAt: Date.parse('2026-12-29T10:30:00+08:00'),
    fileSize: 52.4 * 1024 * 1024,
    ...overrides,
  };
}

test('normalizePhotoMetadata parses iOS nested {Exif}/{TIFF}/{GPS} dictionaries and deduplicates Make prefix', () => {
  const result = normalizePhotoMetadata({
    asset: makeAsset(),
    nowMs: Date.parse('2026-12-31T10:30:00+08:00'),
    rawExif: {
      '{TIFF}': {
        Make: 'SONY',
        Model: 'SONY ILCE-7M4',
        Software: 'ILCE-7M4 v3.00',
      },
      '{Exif}': {
        FNumber: 1.4,
        ExposureTime: 0.002,
        ISOSpeedRatings: [100],
        FocalLength: 35,
        FocalLenIn35mmFilm: 35,
        ExposureBiasValue: -0.33,
        LensModel: 'FE 35mm F1.4 GM',
        OffsetTimeOriginal: '+08:00',
        Flash: 16,
        WhiteBalance: 0,
        MeteringMode: 5,
        ColorSpace: 1,
      },
      '{GPS}': {
        Latitude: 30.245,
        LatitudeRef: 'N',
        Longitude: 120.1408,
        LongitudeRef: 'E',
        Altitude: 42.3,
      },
    },
  });

  assert.equal(result.hasCameraExif, true);
  assert.equal(result.camera.cameraDisplay, 'SONY ILCE-7M4');
  assert.equal(result.camera.lensModel, 'FE 35mm F1.4 GM');
  assert.equal(result.camera.software, 'ILCE-7M4 v3.00');

  assert.equal(result.exposure.focalDisplay, '35mm');
  assert.equal(result.exposure.focalCategoryLabel, '35-58mm 标准人文');
  assert.equal(result.exposure.apertureDisplay, 'ƒ/1.4');
  assert.equal(result.exposure.shutterDisplay, '1/500s');
  assert.equal(result.exposure.iso, 100);
  assert.equal(result.exposure.isoDisplay, 'ISO 100');
  assert.equal(result.exposure.evDisplay, '-0.3 EV');
  assert.equal(result.exposure.flashLabel, '强制关闭闪光');
  assert.equal(result.exposure.meteringLabel, '评价测光');
  assert.equal(result.exposure.whiteBalanceLabel, '自动白平衡');
  assert.equal(result.exposure.colorSpaceLabel, 'sRGB');

  assert.equal(result.captureTime.timezoneOffset, '+08:00');
  assert.equal(result.captureTime.fullLocalDisplay, '2026-12-29 周二 10:30:00');
  assert.equal(result.captureTime.relativeDisplay, '2 天前');

  assert.equal(result.location.hasCoordinates, true);
  assert.equal(result.location.decimalDisplay, '30.24500, 120.14080');
  assert.equal(result.location.dmsDisplay, '30°14′42.0″N 120°08′26.9″E');
  assert.equal(result.location.altitudeDisplay, '海拔 42m');
  assert.ok(result.location.appleMapsUrl?.includes('maps.apple.com'));
  assert.ok(result.location.androidGeoUrl?.startsWith('geo:30.245000,120.140800'));
  assert.ok(result.location.webMapUrl?.includes('mlat=30.245000'));

  assert.equal(result.specs.dimensionsDisplay, '6000 × 4000');
  assert.equal(result.specs.megapixelsDisplay, '24.0 MP');
  assert.equal(result.specs.aspectRatioDisplay, '3:2');
  assert.equal(result.specs.orientationLabel, '横构图');
  assert.equal(result.specs.fileSizeDisplay, '52.4 MB');
  assert.equal(result.specs.formatBadge, 'ARW');

  assert.equal(result.diagnostics.slowShutterWarning, null);
  assert.equal(result.diagnostics.highIsoWarning, null);
  assert.equal(result.diagnostics.lightPeriodLabel, '☀️ 日间');

  assert.equal(result.compactHudLine, 'SONY ILCE-7M4 · 35mm · ƒ/1.4 · 1/500s · ISO 100');
});

test('normalizePhotoMetadata parses Android flat EXIF rational and string tags', () => {
  const result = normalizePhotoMetadata({
    asset: makeAsset({
      filename: 'IMG_20261230.JPG',
      width: 3000,
      height: 4000,
      createdAt: Date.parse('2026-12-30T18:15:00+08:00'),
    }),
    rawExif: {
      Make: 'FUJIFILM',
      Model: 'X-T5',
      FNumber: '28/10',
      ExposureTime: '1/500',
      PhotographicSensitivity: '400',
      FocalLength: '230/10',
      FocalLengthIn35mmFormat: '35',
      ExposureBiasValue: '2/3',
      OffsetTimeOriginal: '+08:00',
      GPSLatitude: '31/1,14/1,240/10',
      GPSLatitudeRef: 'N',
      GPSLongitude: '121/1,28/1,480/10',
      GPSLongitudeRef: 'E',
      GPSAltitude: '125/10',
    },
  });

  assert.equal(result.camera.cameraDisplay, 'FUJIFILM X-T5');
  assert.equal(result.exposure.fNumber, 2.8);
  assert.equal(result.exposure.apertureDisplay, 'ƒ/2.8');
  assert.equal(result.exposure.shutterDisplay, '1/500s');
  assert.equal(result.exposure.iso, 400);
  assert.equal(result.exposure.focalDisplay, '23mm (等效 35mm)');
  assert.equal(result.exposure.focalCategoryLabel, '35-58mm 标准人文');
  assert.equal(result.exposure.evDisplay, '+0.7 EV');
  assert.equal(result.specs.orientationLabel, '竖构图');
  assert.equal(result.specs.aspectRatioDisplay, '3:4');
  assert.equal(result.diagnostics.lightPeriodLabel, '🌅 黄金时刻');
  assert.equal(result.location.hasCoordinates, true);
  assert.equal(result.location.altitudeDisplay, '海拔 13m');
});

test('normalizePhotoMetadata parses Synology additional exif, gps, address and RAW+JPG sidecars', () => {
  const result = normalizePhotoMetadata({
    asset: makeAsset({
      source: 'synology',
      filename: 'DSCF0888.RAF',
      synologyFiles: [
        { id: 1, filename: 'DSCF0888.RAF', filesize: 40 * 1024 * 1024 },
        { id: 2, filename: 'DSCF0888.JPG', filesize: 12 * 1024 * 1024 },
      ],
      width: 0,
      height: 0,
      createdAt: Date.parse('2026-12-30T19:20:00+08:00'),
    }),
    rawExif: {
      OffsetTimeOriginal: '+08:00',
    },
    synologyAdditional: {
      exif: {
        camera: 'FUJIFILM X100VI',
        lens: 'FUJINON 23mm F2',
        aperture: 'f/2.0',
        exposure_time: '1/125s',
        iso: '800',
        focal_length: '23 mm',
        focal_length_35mm: 35,
        exposure_bias: '0',
      },
      gps: {
        latitude: '30.24500',
        longitude: '120.14080',
        altitude: '42',
      },
      address: {
        country: '中国',
        state: '浙江省',
        city: '杭州市',
        district: '西湖区',
      },
      resolution: {
        width: 7728,
        height: 5152,
      },
    },
  });

  assert.equal(result.camera.cameraDisplay, 'FUJIFILM X100VI');
  assert.equal(result.camera.lensModel, 'FUJINON 23mm F2');
  assert.equal(result.exposure.apertureDisplay, 'ƒ/2');
  assert.equal(result.exposure.shutterDisplay, '1/125s');
  assert.equal(result.exposure.isoDisplay, 'ISO 800');
  assert.equal(result.exposure.evDisplay, '0 EV');
  assert.equal(result.location.placeDisplay, '中国 · 浙江省 · 杭州市 · 西湖区');
  assert.equal(result.specs.formatBadge, 'RAW+JPG');
  assert.equal(result.specs.sidecarFiles?.length, 2);
  assert.equal(result.specs.dimensionsDisplay, '7728 × 5152');
  assert.equal(result.specs.megapixelsDisplay, '39.8 MP');
  assert.equal(result.diagnostics.lightPeriodLabel, '🌆 蓝调时刻');
});

test('normalizePhotoMetadata applies S/W hemisphere negation for GPS DMS and map URLs', () => {
  const result = normalizePhotoMetadata({
    asset: makeAsset(),
    rawExif: {
      '{GPS}': {
        Latitude: 33.8688,
        LatitudeRef: 'S',
        Longitude: 151.2093,
        LongitudeRef: 'W',
      },
    },
  });

  assert.equal(result.location.hasCoordinates, true);
  assert.equal(result.location.latitude, -33.8688);
  assert.equal(result.location.longitude, -151.2093);
  assert.equal(result.location.decimalDisplay, '-33.86880, -151.20930');
  assert.ok(result.location.dmsDisplay?.includes('S '));
  assert.ok(result.location.dmsDisplay?.endsWith('W'));
  assert.ok(result.location.appleMapsUrl?.includes('ll=-33.868800,-151.209300'));
  assert.ok(result.location.androidGeoUrl?.includes('geo:-33.868800,-151.209300'));
  assert.ok(result.location.webMapUrl?.includes('mlat=-33.868800&mlon=-151.209300'));
});

test('normalizePhotoMetadata triggers slow shutter, high ISO, focal categories, and night light period', () => {
  const result = normalizePhotoMetadata({
    asset: makeAsset({
      createdAt: Date.parse('2026-12-30T23:10:00+08:00'),
    }),
    rawExif: {
      '{Exif}': {
        FocalLength: 85,
        ExposureTime: 0.4,
        ISOSpeedRatings: 6400,
        OffsetTimeOriginal: '+08:00',
      },
    },
  });

  assert.equal(result.exposure.focalCategoryLabel, '59-135mm 人像中长焦');
  assert.equal(result.exposure.shutterDisplay, '0.4s');
  assert.ok(result.diagnostics.slowShutterWarning);
  assert.ok(result.diagnostics.highIsoWarning);
  assert.equal(result.diagnostics.lightPeriodLabel, '🌙 夜间');

  const ultraWide = normalizePhotoMetadata({
    asset: makeAsset(),
    rawExif: { FocalLength: 14 },
  });
  assert.equal(ultraWide.exposure.focalCategoryLabel, '<20mm 超广角');

  const tele = normalizePhotoMetadata({
    asset: makeAsset(),
    rawExif: { FocalLength: 200, ExposureTime: 2.5 },
  });
  assert.equal(tele.exposure.focalCategoryLabel, '>135mm 远摄长焦');
  assert.equal(tele.exposure.shutterDisplay, '2.5s');

  const wide = normalizePhotoMetadata({
    asset: makeAsset(),
    rawExif: { FocalLength: 24 },
  });
  assert.equal(wide.exposure.focalCategoryLabel, '20-34mm 广角');
});

test('normalizePhotoMetadata falls back gracefully with no EXIF or location', () => {
  const now = Date.parse('2026-12-31T12:00:00+08:00');
  const result = normalizePhotoMetadata({
    asset: makeAsset({
      id: 'screen-1',
      filename: 'Screenshot.PNG',
      width: 1200,
      height: 1200,
      fileSize: 1.8 * 1024 * 1024,
      fileSizeEstimated: true,
      isScreenshot: true,
      burstIndex: 2,
      burstTotal: 3,
      createdAt: now - 30_000,
    }),
    nowMs: now,
  });

  assert.equal(result.hasCameraExif, false);
  assert.equal(result.location.hasCoordinates, false);
  assert.equal(result.specs.dimensionsDisplay, '1200 × 1200');
  assert.equal(result.specs.megapixelsDisplay, '1.4 MP');
  assert.equal(result.specs.aspectRatioDisplay, '1:1');
  assert.equal(result.specs.orientationLabel, '方构图');
  assert.equal(result.specs.fileSizeDisplay, '约 1.8 MB');
  assert.equal(result.specs.formatBadge, 'PNG');
  assert.equal(result.specs.burstDisplay, '连拍第 2 / 3 张');
  assert.equal(result.captureTime.relativeDisplay, '刚刚');
  assert.equal(result.diagnostics.slowShutterWarning, null);
  assert.equal(result.diagnostics.highIsoWarning, null);
  assert.equal(result.compactHudLine, 'PNG · 1200 × 1200 · 约 1.8 MB · 截图');
});

test('normalizePhotoMetadata formats video metadata specs cleanly', () => {
  const result = normalizePhotoMetadata({
    asset: makeAsset({
      mediaType: 'video',
      filename: 'CLIP001.MP4',
      durationSec: 125,
      width: 3840,
      height: 2160,
    }),
    synologyAdditional: {
      video_meta: {
        codec: 'hevc',
        frame_rate: 60,
        bitrate: 50_000_000,
      },
    },
  });

  assert.equal(result.specs.formatBadge, 'MP4');
  assert.equal(result.specs.aspectRatioDisplay, '16:9');
  assert.equal(result.specs.videoSpecDisplay, '2:05 · HEVC · 60 fps · 50 Mbps');
});

test('PhotoMetadataLruCache enforces capacity and evicts least-recently-used entries', () => {
  const cache = new PhotoMetadataLruCache(2);
  const a = normalizePhotoMetadata({ asset: makeAsset({ id: 'a' }) });
  const b = normalizePhotoMetadata({ asset: makeAsset({ id: 'b' }) });
  const c = normalizePhotoMetadata({ asset: makeAsset({ id: 'c' }) });

  cache.set('a', a);
  cache.set('b', b);
  assert.equal(cache.size, 2);

  // Accessing 'a' refreshes it so 'b' becomes LRU.
  assert.equal(cache.get('a')?.assetId, 'a');
  cache.set('c', c);

  assert.equal(cache.size, 2);
  assert.equal(cache.has('b'), false);
  assert.equal(cache.has('a'), true);
  assert.equal(cache.has('c'), true);

  cache.delete('a');
  assert.equal(cache.size, 1);
  cache.clear();
  assert.equal(cache.size, 0);
});

test('synologyMetadataStrategy caches DSM 120 fallback per endpoint and API independently', () => {
  const cap = createSynologyMetadataCapabilityCache();
  assert.equal(cap.getMode('https://nas.example:5001/', 'SYNO.Foto.Browse.Item'), 'full');
  assert.equal(cap.getMode('https://nas.example:5001', 'SYNO.FotoTeam.Browse.Item'), 'full');

  cap.markFallback('https://nas.example:5001/', 'SYNO.Foto.Browse.Item');
  assert.equal(cap.getMode('https://nas.example:5001', 'SYNO.Foto.Browse.Item'), 'fallback');
  assert.equal(cap.getMode('https://NAS.EXAMPLE:5001', 'SYNO.Foto.Browse.Item'), 'fallback');
  assert.equal(cap.getMode('https://nas.example:5001', 'SYNO.FotoTeam.Browse.Item'), 'full');
  assert.equal(cap.getMode('https://other.example:5001', 'SYNO.Foto.Browse.Item'), 'full');
  assert.equal(cap.size(), 1);

  assert.equal(shouldDowngradeSynologyAdditionalOnError120(120, 'additional'), true);
  assert.equal(shouldDowngradeSynologyAdditionalOnError120(120, undefined), true);
  assert.equal(shouldDowngradeSynologyAdditionalOnError120(120, 'passphrase'), false);
  assert.equal(shouldDowngradeSynologyAdditionalOnError120(119, 'additional'), false);

  assert.equal(
    buildSynologyMetadataEndpointKey('https://nas.example:5001///', 'SYNO.Foto.Browse.Item'),
    buildSynologyMetadataEndpointKey('https://nas.example:5001', 'SYNO.Foto.Browse.Item'),
  );
  assert.notEqual(
    buildSynologyMetadataInFlightKey({
      baseUrl: 'https://nas.example:5001',
      api: 'SYNO.Foto.Browse.Item',
      itemId: 70943,
      hasPassphrase: false,
    }),
    buildSynologyMetadataInFlightKey({
      baseUrl: 'https://nas.example:5001',
      api: 'SYNO.Foto.Browse.Item',
      itemId: 70943,
      hasPassphrase: true,
    }),
  );

  cap.clear();
  assert.equal(cap.size(), 0);
  assert.equal(cap.getMode('https://nas.example:5001', 'SYNO.Foto.Browse.Item'), 'full');
});
