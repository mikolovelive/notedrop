// 浏览器归档的筛选与回顾。过期只影响本机视图，不写入同步墓碑。
export const reviews = {
  today: '历史上的今天', week: '近七天', todo: '未完成待办', duplicates: '重复内容',
  random: '随机回顾', expired: '已过期',
};

function localDay(d) {
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}

export function archiveView(entries, params, now = new Date()) {
  const filter = params.get('review');
  const review = Object.hasOwn(reviews, filter) ? filter : '';
  const date = /^\d{4}-\d\d(-\d\d)?$/.test(params.get('date')) ? params.get('date') : '';
  const days = key => [1,7,30].includes(Number(params.get(key))) ? Number(params.get(key)) : 0;
  const general = days('general'), direct = days('direct');
  const today = localDay(now);
  const week = new Date(now.getFullYear(),now.getMonth(),now.getDate()-6);
  const counts = new Map();
  const key = e => String(e.localOnly) + ':' + e.text.trim();
  if (review === 'duplicates') {
    for (const e of entries) counts.set(key(e), (counts.get(key(e)) || 0) + 1);
  }
  const matches = entries.filter(e => {
    const period = e.localOnly ? direct : general;
    const expired = period > 0 && e.lane === 'chat' && !e.pinned && e.updatedAt <= now - period * 86400000;
    if (expired !== (review === 'expired')) return false;
    const day = localDay(new Date(e.createdAt));
    if (!day.startsWith(date)) return false;
    switch (review) {
      case 'today': return day < today && day.slice(5) === today.slice(5);
      case 'week': return e.createdAt >= week && e.createdAt <= now;
      case 'todo': return /^\s*[-*]\s+\[ \]\s+/m.test(e.text);
      case 'duplicates': return e.text.trim() && counts.get(key(e)) > 1;
      default: return true;
    }
  });
  const total = matches.length;
  const page = Math.max(1, Math.min(Math.ceil(total/50), Math.trunc(Number(params.get('page'))) || 1));
  const entriesOnPage = review === 'random' && total ? [matches[Math.floor(Math.random()*total)]]
    : matches.slice((page-1)*50, page*50);
  return { entries: entriesOnPage, total, page, date, review, general, direct };
}

// 在 indexPage 中内嵌，所有用户数据经 DOM 或 URLSearchParams 传入。
export function archiveBrowser() {
  if (location.protocol === 'file:') return;
  const url = new URL(location.href);
  const params = url.searchParams;
  const feed = document.getElementById('archiveFeed');
  const controls = document.getElementById('archiveTools');
  const next = document.getElementById('archiveNav');
  try {
    for (const mode of ['direct','general']) {
      const days = localStorage.getItem('retention-' + mode);
      if (days && days !== '0' && !params.has(mode)) params.set(mode, days);
    }
    if (url.href !== location.href) { location.replace(url); return; }
  } catch {}
  controls.onchange = event => {
    const {name, value} = event.target;
    if (!name) return;
    if (name === 'direct' || name === 'general') {
      try { localStorage.setItem('retention-' + name, value); } catch {}
    }
    params.delete('page');
    if (value) params.set(name, value); else params.delete(name);
    location.assign(url);
  };
  const backup = document.getElementById('backup');
  backup.onclick = async event => {
    event.preventDefault();
    const status = document.getElementById('backupStatus');
    if (backup.getAttribute('aria-busy') === 'true') return;
    backup.setAttribute('aria-busy','true');
    status.textContent = '正在打包并校验附件…';
    try {
      const filename = 'NoteDrop-' + new Date().toISOString().slice(0,10) + '.zip';
      const handle = window.showSaveFilePicker && window.isSecureContext
        ? await window.showSaveFilePicker({suggestedName:filename, types:[{description:'ZIP', accept:{'application/zip':['.zip']}}]})
        : null;
      const result = await fetch(backup.href);
      if (!result.ok) {
        const error = await result.json();
        status.textContent = error.missing ? '备份未完成，缺失或损坏 ' + error.missing.length + ' 项：' + error.missing[0]
          : error.error === 'zip64-required' ? '超出 ZIP 容量，请直接备份数据目录' : '备份失败，请检查磁盘空间';
        return;
      }
      if (handle) {
        const total = Number(result.headers.get('Content-Length'));
        let received = 0;
        const progress = new TransformStream({
          transform(chunk, controller) {
            received += chunk.length;
            status.textContent = '保存中 ' + Math.floor(100*received/total) + '%';
            controller.enqueue(chunk);
          }
        });
        await result.body.pipeThrough(progress).pipeTo(await handle.createWritable());
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await result.blob());
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      }
      status.textContent = '已校验并打包 ' + result.headers.get('X-Records') + ' 条记录，' + result.headers.get('X-Attachments') + ' 个附件';
    } catch (error) { status.textContent = error.name === 'AbortError' ? '已取消' : '下载失败，请重试'; }
    finally { backup.removeAttribute('aria-busy'); }
  };
  feed.addEventListener('click', async event => {
    const button = event.target.closest('[data-promote]');
    if (!button) return;
    button.disabled = true;
    try {
      const response = await fetch('/api/v1/messages/' + encodeURIComponent(button.dataset.promote) + '/promote',
        { method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' });
      if (!response.ok) throw new Error();
      location.reload();
    } catch { button.disabled = false; toast('转为随记失败'); }
  });
  let busy = false;
  const pages = [url.href];
  async function update(append) {
    if (busy || document.hidden || paused || (!append && params.get('review') === 'random')) return;
    busy = true;
    try {
      const link = next.querySelector('[rel=next]');
      if (append && !link) return;
      if (!append) {
        const res = await fetch('/api/v1/archive-version', {cache:'no-store'});
        if (!res.ok || String((await res.json()).version) === feed.dataset.version) return;
      }
      const targets = append ? [link.href] : pages;
      const results = [];
      for (const target of targets) {
        const res = await fetch(target, {cache:'no-store'});
        if (!res.ok) return;
        results.push(new DOMParser().parseFromString(await res.text(), 'text/html'));
      }
      if (paused || (!append && feed.querySelector('details[open]'))) return;
      const first = results[0], last = results.at(-1);
      if (append) pages.push(link.href);
      else {
        feed.dataset.version = first.getElementById('archiveFeed').dataset.version;
        document.querySelector('.hero-grid').replaceWith(first.querySelector('.hero-grid'));
      }
      const cards = new Map([...feed.querySelectorAll('article')].map(el => [el.dataset.id,el]));
      const seen = new Set();
      const items = [];
      for (const doc of results) for (const el of doc.querySelectorAll('#archiveFeed article')) {
        const id = el.dataset.id;
        if (seen.has(id) || (append && cards.has(id))) continue;
        seen.add(id);
        const old = cards.get(id);
        items.push(old?.isEqualNode(el) ? old : el);
      }
      if (append) feed.append(...items);
      else feed.replaceChildren(...(items.length ? items : first.getElementById('archiveFeed').children));
      next.innerHTML = last.getElementById('archiveNav').innerHTML;
      document.getElementById('matchCount').textContent = first.getElementById('matchCount').textContent;
    } catch { /* 离线时保留现有列表 */ }
    finally { busy = false; }
  }
  if ('IntersectionObserver' in window && params.get('review') !== 'random') {
    new IntersectionObserver(([entry]) => { if (entry.isIntersecting) update(true); }).observe(next);
  }
  if (REFRESH > 0) setInterval(() => update(false), REFRESH*1000);
}
