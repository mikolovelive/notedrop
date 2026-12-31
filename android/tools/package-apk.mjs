// 把构建出来的 release APK 投放进项目的 dist/ 交付目录。
//
// 为什么要有这一步：交付物埋在 android/app/build/outputs/ 里有两个问题 ——
//   1. `gradlew clean` 一跑就没了；
//   2. 人手拷贝一定会忘了更新，结果 dist 里躺着的是旧包（这次就发生了：
//      dist 里的 0.1.0 不含通知与上传超时的修复，装上去等于没修）。
// 所以打包做成脚本，并由 scripts/verify-android.cmd 在验证通过后自动调用。
//
// 用法：node android/tools/package-apk.mjs

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const buildArg = process.argv.indexOf('--build-dir');
const BUILD = buildArg >= 0 ? resolve(process.argv[buildArg + 1]) : join(ROOT, 'android', 'app', 'build');
const APK = join(BUILD, 'outputs', 'apk', 'release', 'app-release.apk');
const META = join(BUILD, 'outputs', 'apk', 'release', 'output-metadata.json');
const DIST = join(ROOT, 'dist');
const GRADLE = join(ROOT, 'android', 'app', 'build.gradle');

if (!existsSync(APK)) {
  console.error(`[package] 找不到构建产物：${APK}`);
  console.error('[package] 先跑 scripts\\build-apk.cmd 或 scripts\\verify-android.cmd');
  process.exit(1);
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * 版本号必须取自 **APK 自己的构建元数据**，不能取 build.gradle。
 *
 * 这次的教训：改完 build.gradle 的版本号后没有重新构建，脚本按 gradle 把旧包命名成
 * 0.2.0，装上去其实还是 0.1.0 —— 交付物和名字不符，比没有 dist 更糟。
 * 所以读 Gradle 写出的 output-metadata.json，并和 build.gradle 对比：
 * 不一致就直接失败，要求重新构建。
 */
function readApkVersion() {
  if (!existsSync(META)) {
    console.error(`[package] 找不到构建元数据：${META}`);
    console.error('[package] 先重新构建（scripts\\build-apk.cmd），不要直接打包旧的 app-release.apk');
    process.exit(1);
  }
  const el = JSON.parse(readFileSync(META, 'utf8')).elements?.[0];
  if (!el) {
    console.error('[package] output-metadata.json 里没有 APK 条目');
    process.exit(1);
  }
  const gradle = readFileSync(GRADLE, 'utf8');
  const gName = /versionName\s+'([^']+)'/.exec(gradle)?.[1];
  const gCode = /versionCode\s+(\d+)/.exec(gradle)?.[1];
  if (String(el.versionName) !== String(gName) || String(el.versionCode) !== String(gCode)) {
    console.error('[package] 构建产物与 build.gradle 的版本号不一致，拒绝交付：');
    console.error(`[package]   APK    : ${el.versionName} (code ${el.versionCode})`);
    console.error(`[package]   gradle : ${gName} (code ${gCode})`);
    console.error('[package] 说明这个 APK 是改版本号之前的旧构建，先重新构建再打包。');
    process.exit(1);
  }
  return { name: String(el.versionName), code: String(el.versionCode) };
}

function stamp(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
}

const { name, code } = readApkVersion();
mkdirSync(DIST, { recursive: true });

/** dist 里现有的 APK，按时间倒序。 */
function currentApks() {
  return readdirSync(DIST)
    .filter((f) => /^NoteDrop-.*\.apk$/.test(f))
    .map((f) => ({ f, path: join(DIST, f), t: statSync(join(DIST, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
}

// 幂等：同样的二进制已经在 dist 里就不再堆一份新文件；
// 否则反复跑验证会留下一堆内容相同、只有时间戳不同的包，反而让人挑错。
const srcHash = sha256(APK);
const existing = currentApks().find((a) => sha256(a.path) === srcHash);

let target;
if (existing) {
  target = existing.path;
  console.log(`[package] dist 里已有相同内容的包，跳过复制：${existing.f}`);
} else {
  target = join(DIST, `NoteDrop-${name}-${stamp(new Date())}.apk`);
  copyFileSync(APK, target);
  console.log(`[package] 已投放：${target}`);
}

const sizeKb = Math.round(statSync(target).size / 1024);
const targetName = target.split('\\').pop();

// 保留历史交付物，当前推荐安装的版本由 README 标明。
const apks = currentApks();

const readme = `随记 / NoteDrop —— 交付目录
================================

本目录由 android/tools/package-apk.mjs 自动生成，请勿手工改。
每次 scripts\\verify-android.cmd 验证通过后，都会确保这里是最新构建。

${targetName}
  包名      com.yuka.notes
  版本      ${name}  (versionCode ${code})
  大小      ${sizeKb} KB
  SHA-256   ${srcHash}

安装（二选一）
--------------
1) 数据线连电脑，在项目根目录执行：
     adb install -r "dist\\${targetName}"

2) 直接把 .apk 拷进手机点开安装。
   覆盖安装会保留配对信息与本地内容，不用重新配对。

校验
----
  certutil -hashfile "<文件名>" SHA256        （Windows）
  sha256sum <文件名>                          （Linux / macOS）
  与上面 SHA-256 一致即为完整包。

其它文件
--------
  SHA256SUMS.txt                     本目录所有文件的校验和
  notedrop-relay-*.zip               云中转服务端的部署包（走 Tailscale 时用不到）

注意
----
  · 保留历史 APK，当前推荐版本是本文件上方列出的 APK。
  · 同内容的包不会重复堆放（按 SHA-256 判重）。
  · 手机装的是旧版时覆盖安装即可升级；务必确认「版本」与本文件一致。
`;
writeFileSync(join(DIST, 'README.txt'), readme, 'utf8');

// README 更新后再生成清单，确保它自身的校验和也准确。
const files = readdirSync(DIST)
  .filter((f) => f !== 'SHA256SUMS.txt' && statSync(join(DIST, f)).isFile())
  .sort();
writeFileSync(join(DIST, 'SHA256SUMS.txt'),
  files.map((f) => `${sha256(join(DIST, f))}  ${f}`).join('\n') + '\n', 'utf8');

console.log(`[package] 版本 ${name} (code ${code})，${sizeKb} KB`);
console.log(`[package] SHA-256 ${srcHash}`);
console.log(`[package] dist 现有 APK ${apks.length} 个，清单已更新`);
