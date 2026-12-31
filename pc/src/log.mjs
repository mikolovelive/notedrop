// NoteDrop 接收端 — 日志（按天分文件，控制台同步输出）
//
// 原则：日志只记「发生了什么」，绝不写正文全文（正文长度 + id 足够排错），
// 这样日志本身不会变成第二份需要担心的隐私副本。

import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export class Logger {
  /**
   * @param {object} opts
   * @param {string} opts.dir 日志目录
   * @param {boolean} [opts.console] 是否同时打到控制台
   * @param {number} [opts.keepDays] 保留天数
   */
  constructor({ dir, console: toConsole = true, keepDays = 30 }) {
    this.dir = dir;
    this.toConsole = toConsole;
    this.keepDays = keepDays;
    mkdirSync(dir, { recursive: true });
    this.#prune();
  }

  #prune() {
    try {
      const cutoff = Date.now() - this.keepDays * 86_400_000;
      for (const name of readdirSync(this.dir)) {
        if (!/^receiver-\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue;
        const p = join(this.dir, name);
        if (statSync(p).mtimeMs < cutoff) {
          try {
            unlinkSync(p);
          } catch {
            /* 占用中就算了 */
          }
        }
      }
    } catch {
      /* 目录都不在就算了 */
    }
  }

  #path() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return join(this.dir, `receiver-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.log`);
  }

  line(level, message) {
    const stamp = new Date().toISOString();
    const text = `${stamp} [${level}] ${message}`;
    try {
      appendFileSync(this.#path(), `${text}\n`, 'utf8');
    } catch {
      /* 日志写不了不能影响接收 */
    }
    if (!this.toConsole) return;
    if (level === 'ERROR') console.error(text);
    else console.log(text);
  }

  info(message) {
    this.line('INFO', message);
  }

  warn(message) {
    this.line('WARN', message);
  }

  error(message) {
    this.line('ERROR', message);
  }
}

export function shortText(text, max = 24) {
  const oneLine = String(text ?? '').replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

export function logPathExists(path) {
  return existsSync(path);
}
