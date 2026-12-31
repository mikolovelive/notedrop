// NoteDrop — HTML → PDF（零依赖）
//
// 借用本机已装的 Edge / Chrome 的无头打印能力，不额外安装任何东西：
//   msedge.exe --headless --disable-gpu --print-to-pdf=<out.pdf> --print-to-pdf-no-header <in.html>
//
// 两个容易踩的坑，这里都处理了：
//   1) 中文路径：Chromium 打印对非 ASCII 路径不稳，先把 HTML 复制到纯 ASCII 的临时目录再打印；
//   2) 静默失败：浏览器可能退出码为 0 却没产出文件，所以必须校验产物（存在 + 非空 + PDF 头）。

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

/** @returns {string|null} 第一个存在的浏览器可执行文件 */
export function findBrowser() {
  for (const p of CANDIDATES) {
    if (existsSync(p)) return p;
  }
  return null;
}

function asciiScratch() {
  // 优先系统临时目录（通常是 C:\Users\<n>\AppData\Local\Temp，纯 ASCII 用户名下没问题）
  const base = join(tmpdir(), 'notedrop-pdf');
  mkdirSync(base, { recursive: true });
  return base;
}

/**
 * 把 HTML 文件渲染成 PDF。
 *
 * @param {string} htmlPath 源 HTML
 * @param {string} outPdf  目标 PDF（可以是非 ASCII 路径）
 * @param {{browser?:string, timeoutMs?:number}} [opts]
 * @returns {{pdf:string, browser:string, bytes:number}}
 */
export function renderPdf(htmlPath, outPdf, opts = {}) {
  const browser = opts.browser ?? findBrowser();
  if (!browser) {
    throw new Error('未找到 Edge / Chrome，无法导出 PDF。请安装其中之一，或改用 HTML 导出。');
  }
  if (!existsSync(htmlPath)) throw new Error(`html-not-found:${htmlPath}`);

  const scratch = asciiScratch();
  const stamp = Date.now().toString(36);
  const scratchHtml = join(scratch, `in-${stamp}.html`);
  const scratchPdf = join(scratch, `out-${stamp}.pdf`);
  copyFileSync(htmlPath, scratchHtml);

  try {
    execFileSync(
      browser,
      [
        '--headless',
        '--disable-gpu',
        '--no-sandbox',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${join(scratch, `profile-${stamp}`)}`,
        '--print-to-pdf-no-header',
        `--print-to-pdf=${scratchPdf}`,
        pathToFileUrl(scratchHtml),
      ],
      { stdio: 'ignore', timeout: opts.timeoutMs ?? 60_000, windowsHide: true },
    );

    // 校验产物：浏览器退出码为 0 也可能什么都没写
    if (!existsSync(scratchPdf)) throw new Error('pdf-not-produced');
    const bytes = statSync(scratchPdf).size;
    if (bytes < 1024) throw new Error(`pdf-too-small:${bytes}`);
    const head = readFileSync(scratchPdf).subarray(0, 5).toString('latin1');
    if (head !== '%PDF-') throw new Error(`pdf-bad-header:${head}`);

    mkdirSync(join(outPdf, '..'), { recursive: true });
    writeFileSync(outPdf, readFileSync(scratchPdf));
    return { pdf: outPdf, browser, bytes };
  } finally {
    cleanup(scratchHtml);
    cleanup(scratchPdf);
    cleanup(join(scratch, `profile-${stamp}`));
  }
}

function cleanup(path) {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    /* 临时文件清不掉不影响结果 */
  }
}

export function pathToFileUrl(path) {
  const normalized = path.replace(/\\/g, '/');
  const withSlash = normalized.startsWith('/') ? normalized : `/${normalized}`;
  return `file://${encodeURI(withSlash).replace(/[?#]/g, encodeURIComponent)}`;
}
