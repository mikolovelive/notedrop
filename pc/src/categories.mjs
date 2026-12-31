// NoteDrop — 双模式独立分类目录管理（private / general 严格隔离）
//
// 磁盘位置：
//   <archiveRoot>/state/categories-private.json
//   <archiveRoot>/state/categories-general.json
//
// 安全红线：
//   - private 分类目录只在直连/本机读写，严禁生成公网中转控制帧；
//   - 首次读取且文件不存在时，自动初始化为默认 4 预设；
//   - 一旦文件已存在（哪怕用户主动删空 items: []），严格尊重用户选择，不再塞回预设。

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './config.mjs';

export const CATEGORY_SCHEMA = 'note.categories.v1';
export const CATEGORY_CONTROL_TAG = 'notedrop:categories:v1';
export const DEFAULT_CATEGORIES = Object.freeze(['日常', '灵感', '工作', '收藏']);
export const MAX_CATEGORY_LENGTH = 24;
export const MAX_CATEGORY_COUNT = 50;

export function normalizeCategoryName(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ').trim();
  if (!cleaned) return '';
  if (cleaned === '全部' || cleaned === '未分类' || cleaned === '__uncategorized__') return '';
  return cleaned.length > MAX_CATEGORY_LENGTH ? cleaned.slice(0, MAX_CATEGORY_LENGTH).trim() : cleaned;
}

export function normalizeCategoryList(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of items) {
    const name = normalizeCategoryName(raw);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= MAX_CATEGORY_COUNT) break;
  }
  return out;
}

export function normalizeCategoryMode(mode) {
  if (mode === true || mode === 'private' || mode === 'direct') return 'private';
  if (mode === false || mode === 'general' || mode === 'cloud') return 'general';
  return null;
}

export function categoryFilePath(root, mode) {
  const m = normalizeCategoryMode(mode);
  if (!m) throw new Error('invalid-category-mode');
  return join(root, 'state', `categories-${m}.json`);
}

function writeCatalog(root, mode, catalog) {
  const stateDir = join(root, 'state');
  mkdirSync(stateDir, { recursive: true });
  const file = categoryFilePath(root, mode);
  const payload = {
    schema: CATEGORY_SCHEMA,
    mode,
    updatedAt: Number.isSafeInteger(catalog.updatedAt) && catalog.updatedAt > 0 ? catalog.updatedAt : Date.now(),
    items: normalizeCategoryList(catalog.items),
  };
  writeFileAtomic(file, `${JSON.stringify(payload, null, 2)}\n`);
  return payload;
}

export function readCategories(root, mode) {
  const m = normalizeCategoryMode(mode);
  if (!m) throw new Error('invalid-category-mode');
  const file = categoryFilePath(root, m);
  if (!existsSync(file)) {
    return {
      schema: CATEGORY_SCHEMA,
      mode: m,
      updatedAt: 0,
      items: [...DEFAULT_CATEGORIES],
    };
  }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) {
      return {
        schema: CATEGORY_SCHEMA,
        mode: m,
        updatedAt: 0,
        items: [...DEFAULT_CATEGORIES],
      };
    }
    return {
      schema: CATEGORY_SCHEMA,
      mode: m,
      updatedAt: Number.isSafeInteger(raw.updatedAt) && raw.updatedAt >= 0 ? raw.updatedAt : 0,
      items: normalizeCategoryList(raw.items),
    };
  } catch {
    return {
      schema: CATEGORY_SCHEMA,
      mode: m,
      updatedAt: 0,
      items: [...DEFAULT_CATEGORIES],
    };
  }
}

export function addCategory(root, mode, rawName) {
  const m = normalizeCategoryMode(mode);
  if (!m) return { ok: false, error: 'invalid-category-mode' };
  const name = normalizeCategoryName(rawName);
  if (!name) return { ok: false, error: 'invalid-category-name' };
  const current = readCategories(root, m);
  if (current.items.includes(name)) {
    return { ok: true, changed: false, catalog: current };
  }
  if (current.items.length >= MAX_CATEGORY_COUNT) {
    return { ok: false, error: 'too-many-categories' };
  }
  const catalog = writeCatalog(root, m, {
    updatedAt: Math.max(Date.now(), current.updatedAt + 1),
    items: [...current.items, name],
  });
  return { ok: true, changed: true, name, catalog };
}

export function renameCategory(root, mode, rawOldName, rawNewName) {
  const m = normalizeCategoryMode(mode);
  if (!m) return { ok: false, error: 'invalid-category-mode' };
  const oldName = normalizeCategoryName(rawOldName);
  const newName = normalizeCategoryName(rawNewName);
  if (!oldName || !newName) return { ok: false, error: 'invalid-category-name' };
  const current = readCategories(root, m);
  const idx = current.items.indexOf(oldName);
  if (idx < 0) return { ok: false, error: 'category-not-found' };
  if (oldName === newName) return { ok: true, changed: false, oldName, newName, catalog: current };
  if (current.items.includes(newName)) return { ok: false, error: 'category-already-exists' };
  const next = [...current.items];
  next[idx] = newName;
  const catalog = writeCatalog(root, m, {
    updatedAt: Math.max(Date.now(), current.updatedAt + 1),
    items: next,
  });
  return { ok: true, changed: true, oldName, newName, catalog };
}

export function deleteCategory(root, mode, rawName) {
  const m = normalizeCategoryMode(mode);
  if (!m) return { ok: false, error: 'invalid-category-mode' };
  const name = normalizeCategoryName(rawName);
  if (!name) return { ok: false, error: 'invalid-category-name' };
  const current = readCategories(root, m);
  if (!current.items.includes(name)) return { ok: false, error: 'category-not-found' };
  const next = current.items.filter((item) => item !== name);
  const catalog = writeCatalog(root, m, {
    updatedAt: Math.max(Date.now(), current.updatedAt + 1),
    items: next,
  });
  return { ok: true, changed: true, name, catalog };
}

export function reorderCategories(root, mode, rawItems) {
  const m = normalizeCategoryMode(mode);
  if (!m) return { ok: false, error: 'invalid-category-mode' };
  const next = normalizeCategoryList(rawItems);
  const current = readCategories(root, m);
  const catalog = writeCatalog(root, m, {
    updatedAt: Math.max(Date.now(), current.updatedAt + 1),
    items: next,
  });
  return { ok: true, changed: true, catalog };
}

export function mergeRemoteCategories(root, mode, remote) {
  const m = normalizeCategoryMode(mode);
  if (!m) return { ok: false, error: 'invalid-category-mode' };
  if (!remote || typeof remote !== 'object' || !Array.isArray(remote.items)) {
    return { ok: false, error: 'invalid-category-catalog' };
  }
  const remoteUpdatedAt = Number.isSafeInteger(remote.updatedAt) && remote.updatedAt >= 0 ? remote.updatedAt : 0;
  const current = readCategories(root, m);
  if (remoteUpdatedAt > current.updatedAt) {
    const catalog = writeCatalog(root, m, {
      updatedAt: remoteUpdatedAt,
      items: remote.items,
    });
    return { ok: true, updated: true, catalog };
  }
  return { ok: true, updated: false, catalog: current };
}

/** 仅允许 general 模式生成中转同步控制帧；private 模式直接拒绝。 */
export function buildGeneralCategoryControlPayload(catalog) {
  if (!catalog || catalog.mode !== 'general') {
    throw new Error('private-categories-cannot-use-relay');
  }
  return JSON.stringify({
    schema: CATEGORY_SCHEMA,
    mode: 'general',
    updatedAt: catalog.updatedAt,
    items: normalizeCategoryList(catalog.items),
  });
}

export function isCategoryControl(message) {
  return Boolean(message && Array.isArray(message.tags) && message.tags.includes(CATEGORY_CONTROL_TAG));
}

export function parseGeneralCategoryControl(message) {
  if (!isCategoryControl(message)) return null;
  if (message.localOnly === true) return null;
  try {
    const parsed = JSON.parse(message.text);
    if (parsed?.schema !== CATEGORY_SCHEMA || parsed?.mode !== 'general' || !Array.isArray(parsed.items)) {
      return null;
    }
    return {
      schema: CATEGORY_SCHEMA,
      mode: 'general',
      updatedAt: Number.isSafeInteger(parsed.updatedAt) && parsed.updatedAt >= 0 ? parsed.updatedAt : 0,
      items: normalizeCategoryList(parsed.items),
    };
  } catch {
    return null;
  }
}
