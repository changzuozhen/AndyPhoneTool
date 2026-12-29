import fs from 'node:fs';
import path from 'node:path';

/**
 * expo@57.0.4 的 ExpoReactNativeFactory.mm 将裸指针 `scheduler.get()` 传给
 * `expo-modules-core@57.0.26+` 的 `dispatchOnReactScheduler`，导致真机加载 JS 后
 * 在 `RuntimeScheduler::scheduleTask` 触发 SIGSEGV。
 * 当 `EXReactSchedulerDispatch.h` 声明了 `createReactSchedulerHandle` 时，
 * 按上游 `expo@57.0.34` 的实现将 `scheduler` 包装为弱引用 handle。
 */
const repoRoot = path.resolve(import.meta.dirname, '..');
const factoryPath = path.join(repoRoot, 'node_modules/expo/ios/AppDelegates/ExpoReactNativeFactory.mm');
const dispatchHeaderPath = path.join(
  repoRoot,
  'node_modules/expo-modules-core/ios/JS/EXReactSchedulerDispatch.h',
);

if (!fs.existsSync(factoryPath) || !fs.existsSync(dispatchHeaderPath)) {
  process.exit(0);
}

const dispatchHeader = fs.readFileSync(dispatchHeaderPath, 'utf8');
if (!dispatchHeader.includes('createReactSchedulerHandle')) {
  process.exit(0);
}

const original = fs.readFileSync(factoryPath, 'utf8');
if (original.includes('createReactSchedulerHandle')) {
  process.exit(0);
}

const oldInit = '  _appContext = [[EXAppContext alloc] init];';
const newInit = '  EXAppContext *appContext = [[EXAppContext alloc] init];\n  _appContext = appContext;';

const oldRuntimeBlock = [
  '  auto binding = facebook::react::RuntimeSchedulerBinding::getBinding(runtime);',
  '  auto scheduler = binding ? binding->getRuntimeScheduler() : nullptr;',
  '',
  '  [_appContext setRuntime:&runtime',
  '                scheduler:scheduler.get()',
  '                 dispatch:scheduler ? reinterpret_cast<const void *>(&expo::dispatchOnReactScheduler) : nullptr];',
  '  [_appContext setHostWrapper:[[EXHostWrapper alloc] initWithHost:host]];',
  '',
  '  [_appContext registerNativeModules];',
].join('\n');

const newRuntimeBlock = [
  '  auto binding = facebook::react::RuntimeSchedulerBinding::getBinding(runtime);',
  '  auto scheduler = binding ? binding->getRuntimeScheduler() : nullptr;',
  '  void *schedulerHandle = expo::createReactSchedulerHandle(scheduler);',
  '',
  '  [appContext setRuntime:&runtime',
  '               scheduler:schedulerHandle',
  '                dispatch:schedulerHandle ? reinterpret_cast<const void *>(&expo::dispatchOnReactScheduler) : nullptr];',
  '  [appContext setHostWrapper:[[EXHostWrapper alloc] initWithHost:host]];',
  '',
  '  [appContext registerNativeModules];',
].join('\n');

if (!original.includes(oldInit) || !original.includes(oldRuntimeBlock)) {
  console.error(
    '[patch-expo-ios-scheduler] EXReactSchedulerDispatch.h 需要 createReactSchedulerHandle，但未匹配到预期的 ExpoReactNativeFactory.mm 代码片段。',
  );
  process.exit(1);
}

const patched = original.replace(oldInit, newInit).replace(oldRuntimeBlock, newRuntimeBlock);
fs.writeFileSync(factoryPath, patched, 'utf8');
console.log('[patch-expo-ios-scheduler] 已将 ExpoReactNativeFactory.mm 对齐到 createReactSchedulerHandle。');
