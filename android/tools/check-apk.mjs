// APK 身份与权限核对 —— 发布前最后一道闸。
//
// 为什么需要它：单元测试测的是 Kotlin 逻辑，测不到「打出来的包里到底装了什么」。
// 常见的翻车方式是「release 包少了启动 Activity」「多了一个不该有的权限」
// 「R8 把入口裁没了」「分享入口被合并掉了」—— 这些只能在成品包上核对。
//
// 三个信息源（各有盲区，所以要合起来看）：
//   aapt2 dump badging    → 包名/版本/minSdk/targetSdk/标签/入口
//   aapt2 dump xmltree    → 清单真身：intent-filter、exported、foregroundServiceType、权限
//   aapt2 dump resources  → 资源表真身：图标到底打进去了哪几档密度
//
// 用法： node tools/check-apk.mjs [--apk <path>] [--expect-release]
// 依赖： $ANDROID_HOME/build-tools/<ver>/{aapt2, apksigner}

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const argv = process.argv.slice(2);
function arg(name, fallback) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
}

const expectRelease = argv.includes('--expect-release');
const defaultApk = join(
  'app',
  'build',
  'outputs',
  'apk',
  expectRelease ? 'release' : 'debug',
  expectRelease ? 'app-release.apk' : 'app-debug.apk',
);
const apk = arg('apk', defaultApk);

const failures = [];
const notes = [];
function check(name, ok, detail) {
  if (ok) {
    console.log('  PASS  ' + name);
  } else {
    console.log('  FAIL  ' + name + (detail ? '  → ' + detail : ''));
    failures.push(name + (detail ? ' :: ' + detail : ''));
  }
}

if (!existsSync(apk)) {
  console.log('APK 不存在：' + apk);
  console.log('先运行 scripts\\build-apk.cmd ' + (expectRelease ? 'release' : 'debug'));
  process.exit(1);
}
console.log('APK: ' + apk + '  (' + (statSync(apk).size / 1024 / 1024).toFixed(2) + ' MB)');
console.log('');

/* ---------------- 定位 build-tools ---------------- */

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if (!sdk || !existsSync(sdk)) {
  console.log('找不到 Android SDK（ANDROID_HOME / ANDROID_SDK_ROOT）');
  process.exit(1);
}
const btRoot = join(sdk, 'build-tools');
const versions = existsSync(btRoot)
  ? readdirSync(btRoot).filter(
      (v) => existsSync(join(btRoot, v, 'aapt2.exe')) || existsSync(join(btRoot, v, 'aapt2')),
    )
  : [];
if (versions.length === 0) {
  console.log('build-tools 里没有 aapt2：' + btRoot);
  process.exit(1);
}
const bt = join(btRoot, versions.sort().pop());
const tool = (name) => join(bt, process.platform === 'win32' ? name : name.replace(/\.(exe|bat)$/, ''));

/**
 * 沙箱里 Node 的「管道式 stdio」会 EPERM（命名管道被禁），所以让 cmd 把输出重定向到
 * 临时文件再读回来 —— stdio: 'inherit' 是允许的。换的只是取输出的通道。
 */
function run(cmd, args) {
  if (process.platform !== 'win32') {
    return execFileSync(cmd, args, { encoding:'utf8', maxBuffer:32 * 1024 * 1024 });
  }
  const out = join(tmpdir(), 'apkcheck-' + process.pid + '-' + Date.now() + '.txt');
  const q = (s) => (/[\s"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
  const lineStr = [q(cmd), ...args.map(q)].join(' ') + ' > ' + q(out) + ' 2>&1';
  try {
    execFileSync('cmd', ['/c', lineStr], { stdio: 'inherit' });
  } catch {
    /* 退出码非 0 时按输出内容判断，不在这里断言 */
  }
  let text = '';
  try {
    text = readFileSync(out, 'utf8');
  } catch {
    text = '';
  }
  try {
    unlinkSync(out);
  } catch {
    /* 删不掉不影响结论 */
  }
  return text;
}

const aapt2 = tool('aapt2.exe');
const badging = run(aapt2, ['dump', 'badging', apk]);
if (!badging.trim()) {
  console.log('aapt2 dump badging 没有输出，无法核对');
  process.exit(1);
}
const manifest = run(aapt2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apk]);
const resources = run(aapt2, ['dump', 'resources', apk]);

const line = (text, prefix) => {
  const l = text.split('\n').find((x) => x.startsWith(prefix));
  return l ? l.trim() : '';
};
const uniq = (arr) => [...new Set(arr)].sort();

/* ---------------- 基本身份 ---------------- */

const pkgLine = line(badging, 'package:');
const pkgName = (pkgLine.match(/name='([^']*)'/) || [])[1] || '';
const versionName = (pkgLine.match(/versionName='([^']*)'/) || [])[1] || '';
const versionCode = (pkgLine.match(/versionCode='([^']*)'/) || [])[1] || '';
const sdkVersion =
  ((line(badging, 'sdkVersion:') || line(badging, 'minSdkVersion:')).match(/'([^']*)'/) || [])[1] ||
  (() => {
    const hex = manifest.match(/minSdkVersion\(0x0101020c\)=\(type 0x10\)0x([0-9a-fA-F]+)/);
    if (hex) return String(parseInt(hex[1], 16));
    const dec = manifest.match(/minSdkVersion\(0x0101020c\)=(\d+)/);
    return dec ? dec[1] : '';
  })();
const targetSdk =
  (line(badging, 'targetSdkVersion:').match(/'([^']*)'/) || [])[1] ||
  (() => {
    const hex = manifest.match(/targetSdkVersion\(0x01010270\)=\(type 0x10\)0x([0-9a-fA-F]+)/);
    if (hex) return String(parseInt(hex[1], 16));
    const dec = manifest.match(/targetSdkVersion\(0x01010270\)=(\d+)/);
    return dec ? dec[1] : '';
  })();
const label = (line(badging, 'application-label:').match(/'([^']*)'/) || [])[1] || '';

check('包名正确', pkgName.startsWith('com.yuka.notes'), pkgName);
check(
  'debug/release 包名区分（两个包可共存，不会互相覆盖）',
  expectRelease ? pkgName === 'com.yuka.notes' : pkgName === 'com.yuka.notes.debug',
  pkgName,
);
check('应用名显示为「随记」', label === '随记', label);
// 版本号以 build.gradle 为准，不在检查脚本里写死具体数字：
// 写死的话每次升版本都会误报，久了大家就开始无视这个检查。
const gradleText = readFileSync(join(import.meta.dirname, '..', 'app', 'build.gradle'), 'utf8');
const versionBase = /versionName\s+'([^']+)'/.exec(gradleText)?.[1] ?? '';
const expectName = versionBase + (expectRelease ? '' : (/versionNameSuffix\s+'([^']+)'/.exec(gradleText)?.[1] ?? ''));
const expectCode = /versionCode\s+(\d+)/.exec(gradleText)?.[1] ?? '';
check('版本号与 build.gradle 一致', versionName === expectName && versionCode === expectCode,
  versionCode + " / " + versionName + " (expect " + expectCode + " / " + expectName + ")");
check('minSdk = 24', sdkVersion === '24', sdkVersion);
check('targetSdk = 34', targetSdk === '34', targetSdk);

/* ---------------- 权限（以 badging 的 uses-permission 为准） ---------------- */

// 注意：清单树里的 permission(0x01010006) 是**组件上的** android:permission
// （例如 ProfileInstallReceiver 上的 DUMP），不是 App 申请的权限。
// App 真正申请的权限看 badging 的 uses-permission 行。
const permissions = uniq(
  badging
    .split('\n')
    .filter((l) => l.startsWith('uses-permission:'))
    .map((l) => (l.match(/name='([^']*)'/) || [])[1] || '')
    .filter(Boolean),
);

const allowed = new Set([
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
]);
// AndroidX Core 会让 App 自己声明一个签名级权限（给 registerReceiver 的兼容写法用）：
// 名字带包名前缀、只对自己生效，属于预期内的自动产物。
const selfScoped = permissions.filter((p) => p.includes('DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'));
const unexpected = permissions.filter(
  (p) => !allowed.has(p) && !p.includes('DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'),
);
const missing = [...allowed].filter((p) => !permissions.includes(p));

check('必需权限齐全', missing.length === 0, '缺少 ' + missing.join(', '));
check('没有多余权限（白名单之外一个都不许有）', unexpected.length === 0, unexpected.join(', '));
check(
  '没有申请任何危险权限（相机/存储/定位/通讯录/麦克风一概没有）',
  !permissions.some((p) => /CAMERA|READ_|WRITE_|RECORD_AUDIO|LOCATION|CONTACTS|CALL|SMS/.test(p)),
  permissions.join(', '),
);
if (selfScoped.length) notes.push('自动权限（AndroidX 自用，非系统权限）：' + selfScoped.join(', '));

/* ---------------- 入口与分享 ---------------- */

const launchable = badging.split('\n').filter((l) => l.startsWith('launchable-activity:'));
check('Launcher 入口存在（R8 裁掉入口会在这里暴露）', launchable.length === 1, launchable.join(' | '));
const launcherName = (launchable[0] || '').match(/name='([^']*)'/) || [];
check('入口指向 MainActivity', launcherName[1] === 'com.yuka.notes.MainActivity', launcherName[1] || '(无)');

// 「手机上看到的东西直接发过来」是主要入口，掉了等于废掉一半功能
const sendCount = (manifest.match(/android\.intent\.action\.SEND"/g) || []).length;
const sendMultiple = manifest.includes('android.intent.action.SEND_MULTIPLE');
const sendText = manifest.includes('"text/plain"');
const sendImage = manifest.includes('"image/*"');
check(
  '保留「分享文字到随记」入口',
  sendCount >= 1 && sendText,
  'SEND 出现 ' + sendCount + ' 次, text/plain=' + sendText,
);
check('保留「分享图片到随记」入口', sendImage, 'image/*=' + sendImage);
check('保留「多图分享」入口', sendMultiple, '');

/* ---------------- 服务与广播接收器 ---------------- */

const svcAt = manifest.indexOf('E: service');
const serviceBlock = svcAt >= 0 ? manifest.slice(svcAt, svcAt + 2000) : '';
check('前台服务不对外暴露（exported=false）', /exported\(0x01010010\)=false/.test(serviceBlock), '');
const fgsType = (serviceBlock.match(/foregroundServiceType\(0x01010599\)=0x([0-9a-f]+)/) || [])[1] || '';
// dataSync = 0x1（最低位）；只要求这一位被置上
check(
  '前台服务类型含 dataSync（Android 14 起不声明会被拒）',
  fgsType.length > 0 && (parseInt(fgsType, 16) & 0x1) === 0x1,
  'foregroundServiceType=0x' + (fgsType || '0'),
);

const exportedReceivers = [];
const receiverParts = manifest.split(/\nE: /);
receiverParts
  .filter((chunk) => chunk.startsWith('receiver'))
  .forEach((chunk) => {
    // 只看到下一个元素之前为止：整块一起看会把后面 receiver 的属性算到前一个头上
    const head = chunk.split(/\nE: /)[0];
    const name = (head.match(/name\(0x01010003\)="([^"]*)"/) || [])[1] || '?';
    const isExported = /exported\(0x01010010\)=true/.test(head);
    if (isExported) {
      exportedReceivers.push(
        name + (head.includes('android.permission.DUMP') ? '（DUMP 守卫）' : ' ⚠ 无权限守卫'),
      );
    }
  });
const unguarded = exportedReceivers.filter((n) => n.includes('⚠'));
check('导出的接收器都有权限守卫', unguarded.length === 0, unguarded.join(', '));
check(
  '自己的复制接收器不导出（只能被系统通知动作触发）',
  !exportedReceivers.some((n) => n.includes('CopyReceiver')),
  exportedReceivers.join(', '),
);
if (exportedReceivers.length) notes.push('导出接收器：' + exportedReceivers.join('；'));

// ui-tooling 会带进来一个 exported 的 PreviewActivity，它只应出现在 debug 包里。
const hasPreviewActivity = /tooling\.PreviewActivity/.test(manifest);
check(
  'release 里没有 debug 专用的 PreviewActivity（ui-tooling 没被带进正式包）',
  expectRelease ? !hasPreviewActivity : true,
  hasPreviewActivity ? 'debug 包里存在（预期内，仅调试用）' : '',
);
if (!expectRelease && hasPreviewActivity) notes.push('debug 包含 ui-tooling 的 PreviewActivity（仅调试构建，release 不应有）');

/* ---------------- 资源 ---------------- */

/**
 * 取某个资源名下面的**配置限定符**列表（mdpi/hdpi/…/anydpi-v26）。
 *
 * 为什么不能直接匹配文件路径：release 包会做资源路径混淆（ic_launcher.png 会变成
 * res/9w.png 这种），按路径匹配会把「图标都在」误判成「图标全丢了」。
 * 资源表里的密度配置是系统真正读取的东西，debug/release 都一样，所以看它。
 */
function resourceConfigs(resourcesText, resourceName) {
  const out = [];
  let collecting = false;
  for (const raw of resourcesText.split('\n')) {
    const l = raw.trim();
    if (l.startsWith('resource 0x')) {
      collecting = l.endsWith(' ' + resourceName);
      continue;
    }
    if (collecting) {
      const m = l.match(/^\(([^)]*)\)/);
      if (m) out.push(m[1]);
    }
  }
  return out;
}

const dens = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];
const squareConfigs = resourceConfigs(resources, 'mipmap/ic_launcher');
const roundConfigs = resourceConfigs(resources, 'mipmap/ic_launcher_round');
const missingSquare = dens.filter((d) => !squareConfigs.includes(d));
const missingRound = dens.filter((d) => !roundConfigs.includes(d));
check(
  '方形图标 5 档密度齐全（资源表为准，不看被混淆后的路径）',
  missingSquare.length === 0,
  '缺少 ' + missingSquare.join(', ') + '；现有 ' + squareConfigs.join(','),
);
check(
  '圆形图标 5 档密度齐全（部分启动器只认 round）',
  missingRound.length === 0,
  '缺少 ' + missingRound.join(', ') + '；现有 ' + roundConfigs.join(','),
);
check(
  '有自适应图标（Android 8+ 圆形/异形遮罩才不会切坏）',
  squareConfigs.includes('anydpi-v26'),
  '配置：' + squareConfigs.join(','),
);
check(
  '状态栏小图标与自适应前景都在（通知没图标会变成白方块）',
  resources.includes('drawable/ic_stat_notes') && resources.includes('drawable/ic_launcher_foreground'),
  '',
);

const nativeCode = badging.split('\n').filter((l) => l.startsWith('native-code:'));
check('没有多余的原生库（纯 Java/Kotlin 工程）', nativeCode.length === 0, nativeCode.join(' | '));

/* ---------------- 签名 ---------------- */

try {
  const out = run(tool('apksigner.bat'), ['verify', '--print-certs', apk]);
  const dn = (out.match(/certificate DN: (.*)/) || [])[1] || '';
  const digest = (out.match(/certificate SHA-256 digest: (.*)/) || [])[1] || '';
  check('签名有效（能装到手机上）', /CN=/.test(dn), dn.slice(0, 120));
  if (digest) notes.push('证书 SHA-256：' + digest.trim().slice(0, 32) + '…');
} catch (e) {
  check('签名有效（能装到手机上）', false, String(e.message).slice(0, 200));
}

/* ---------------- 汇总 ---------------- */

console.log('');
notes.forEach((n) => console.log('  · ' + n));
console.log('');
if (failures.length === 0) {
  console.log('APK CHECK OK');
} else {
  console.log('APK CHECK FAILED（' + failures.length + ' 项）');
  failures.forEach((f) => console.log('  ── ' + f));
  process.exit(1);
}
