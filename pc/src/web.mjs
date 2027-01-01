// NoteDrop 接收端 — 本地网页（服务端渲染，零依赖，无外部资源）
//
// 视觉风格：樱花奶油 × Material You（与 PC 原生托盘 Theme.cs 同源配色）
// 三个页面：
//   /            归档索引：统计、12 周热力图、#标签与分类筛选、置顶、搜索、导出
//   /peek        速传复制页：最新内容、一键复制（键盘 1..9）、置顶、待办勾选、发回手机
//   /message/<id> 单条详情：完整正文、行内待办勾选、原图、导出
// 全部样式内联，不加载任何 CDN 资源 —— 断网也能正常工作。

import { archiveBrowser, reviews } from './archive-view.mjs';
import { renderQrSvg } from './qrcode.mjs';

const BASE_CSS = `
:root{
  --bg:#fdf6f9;
  --surface:#ffffff;
  --surface-2:#fff5f8;
  --surface-3:#faeef4;
  --line:#f2e2ea;
  --line-strong:#e8cedb;
  --fg:#4a4453;
  --fg-dim:#847b90;
  --fg-faint:#a89fb4;
  --accent:#ff8fb1;
  --accent-strong:#e86a92;
  --accent-soft:#ffeaf1;
  --lavender:#b9a7ff;
  --lavender-soft:#f2eeff;
  --lavender-fg:#6752b8;
  --ok:#6fc99b;
  --ok-soft:#e8f8f0;
  --ok-fg:#2d8559;
  --warn:#f0a66e;
  --warn-soft:#fff3e8;
  --warn-fg:#b6682c;
  --shadow:0 4px 18px rgba(154,104,128,.07);
  --shadow-hover:0 8px 24px rgba(154,104,128,.12);
  --radius:20px;
  --radius-sm:14px;
  --mono:ui-monospace,"Cascadia Mono","SF Mono",Consolas,"Liberation Mono",monospace;
  --sans:"Microsoft YaHei UI","Segoe UI Variable Text","Segoe UI",-apple-system,system-ui,sans-serif;
}
@media (prefers-color-scheme:dark){
  :root{
    --bg:#19151e;
    --surface:#241e2c;
    --surface-2:#2c2536;
    --surface-3:#362d42;
    --line:#3a3146;
    --line-strong:#4d415d;
    --fg:#f3ecf6;
    --fg-dim:#b9aec8;
    --fg-faint:#8a7f99;
    --accent:#ff9ebc;
    --accent-strong:#ffb4cb;
    --accent-soft:#432837;
    --lavender:#c7b8ff;
    --lavender-soft:#322a49;
    --lavender-fg:#d7ccff;
    --ok:#7fd9ab;
    --ok-soft:#20382e;
    --ok-fg:#9be5be;
    --warn:#f3b584;
    --warn-soft:#3b2c21;
    --warn-fg:#f8c8a2;
    --shadow:0 6px 22px rgba(0,0,0,.28);
    --shadow-hover:0 10px 28px rgba(0,0,0,.38);
  }
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{
  background:var(--bg);
  color:var(--fg);
  font-family:var(--sans);
  font-size:15px;
  line-height:1.65;
  -webkit-font-smoothing:antialiased;
}
a{color:var(--accent-strong);text-decoration:none}
a:hover{text-decoration:underline}

header.top{
  position:sticky;top:0;z-index:20;
  display:flex;align-items:center;gap:10px;
  padding:12px 20px;
  background:color-mix(in srgb, var(--bg) 86%, transparent);
  backdrop-filter:blur(14px);
  border-bottom:1px solid var(--line);
}
header.top .brand{
  font-weight:700;font-size:16px;letter-spacing:.01em;
  display:inline-flex;align-items:center;gap:8px;color:var(--fg);
}
header.top .brand-dot{
  width:10px;height:10px;border-radius:999px;
  background:linear-gradient(135deg,var(--accent),var(--lavender));
  display:inline-block;
}
header.top .spacer{flex:1}
header.top .stat{font-family:var(--mono);font-size:12px;color:var(--fg-dim)}

main{max-width:980px;margin:0 auto;padding:22px 18px 88px}
.muted{color:var(--fg-dim)}
.faint{color:var(--fg-faint)}
.mono{font-family:var(--mono)}

button,.btn{
  font-family:inherit;font-size:13px;font-weight:500;
  color:var(--fg);background:var(--surface);
  border:1px solid var(--line);border-radius:999px;
  padding:7px 14px;cursor:pointer;
  display:inline-flex;align-items:center;gap:5px;
  transition:background .15s,border-color .15s,transform .1s,color .15s;
}
button:hover,.btn:hover{
  background:var(--surface-2);border-color:var(--accent);
  color:var(--accent-strong);text-decoration:none;
}
button:active,.btn:active{transform:scale(.98)}
button.primary,.btn.primary{
  background:var(--accent-soft);border-color:var(--accent);color:var(--accent-strong);
}
button.primary:hover,.btn.primary:hover{
  background:var(--accent);color:#fff;border-color:var(--accent);
}
button.ghost,.btn.ghost{background:transparent}
button.icon-btn{padding:5px 10px;font-size:12px}

input,textarea{
  font-family:inherit;font-size:14px;color:var(--fg);
  background:var(--surface);border:1.5px solid var(--line);
  border-radius:var(--radius-sm);padding:10px 14px;width:100%;
  transition:border-color .15s,box-shadow .15s;
}
input:focus,textarea:focus{
  outline:none;border-color:var(--accent);
  box-shadow:0 0 0 3px var(--accent-soft);
}
textarea{resize:vertical}

.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}

.chip{
  font-size:11.5px;font-weight:500;
  padding:2px 10px;border-radius:999px;
  background:var(--surface-2);border:1px solid var(--line);
  color:var(--fg-dim);display:inline-flex;align-items:center;gap:4px;
}
.chip.chat{background:var(--accent-soft);border-color:transparent;color:var(--accent-strong)}
.chip.note{background:var(--warn-soft);border-color:transparent;color:var(--warn-fg)}
.chip.pc{background:var(--ok-soft);border-color:transparent;color:var(--ok-fg)}
.chip.priv{background:var(--lavender-soft);border-color:transparent;color:var(--lavender-fg)}
.chip.cloud{background:var(--ok-soft);border-color:transparent;color:var(--ok-fg)}
.chip.pin{background:var(--accent-soft);border-color:var(--accent);color:var(--accent-strong)}
.chip.tag{background:var(--lavender-soft);border-color:transparent;color:var(--lavender-fg);font-family:var(--mono)}
a.chip:hover{filter:brightness(.96);text-decoration:none}

.card{
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:var(--radius);
  padding:18px 20px;
  box-shadow:var(--shadow);
}

.feed{display:flex;flex-direction:column;gap:14px}

.msg{
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:var(--radius);
  padding:16px 18px;
  box-shadow:var(--shadow);
  transition:border-color .16s,box-shadow .16s,transform .16s;
}
.msg:hover{border-color:var(--line-strong);box-shadow:var(--shadow-hover)}
.msg.pinned{
  border-color:var(--accent);
  background:linear-gradient(180deg, color-mix(in srgb, var(--accent-soft) 45%, var(--surface)), var(--surface) 64px);
}
.msg .meta{
  display:flex;gap:7px;align-items:center;flex-wrap:wrap;
  font-size:12px;color:var(--fg-faint);
  font-family:var(--mono);margin-bottom:10px;
}
.msg .text{white-space:pre-wrap;word-break:break-word;color:var(--fg);font-size:15px}
.msg .text a.msg-link{color:inherit;text-decoration:none;display:block}
.msg .text a.msg-link:hover{color:var(--accent-strong)}
.msg .text.clamp{
  max-height:9.8em;overflow:hidden;
  mask-image:linear-gradient(180deg,#000 72%,transparent);
}
.msg .actions{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;align-items:center}

.todo-line{display:flex;align-items:flex-start;gap:8px;margin:2px 0}
.todo-line input[type="checkbox"]{
  width:16px;height:16px;margin:4px 0 0;padding:0;
  accent-color:var(--accent-strong);cursor:pointer;flex:0 0 auto;border-radius:5px;
}
.todo-line.done .todo-label{text-decoration:line-through;color:var(--fg-faint)}

.thumbs{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(130px,1fr));
  gap:10px;margin-top:12px;max-width:560px;
}
.thumbs.single{grid-template-columns:minmax(0,320px)}
.thumbs a{
  display:block;border:1px solid var(--line);border-radius:var(--radius-sm);
  overflow:hidden;background:var(--surface-2);aspect-ratio:4/3;
}
.thumbs.single a{aspect-ratio:auto;max-height:260px}
.thumbs img{display:block;width:100%;height:100%;object-fit:cover}
.thumbs.single img{object-fit:contain;max-height:260px}

/* 热力图（12 周 × 7 天） */
.hero-grid{display:grid;grid-template-columns:1fr auto;gap:18px;align-items:center}
@media (max-width:740px){.hero-grid{grid-template-columns:1fr}}
.stat-pills{display:flex;gap:10px;flex-wrap:wrap;margin-top:8px}
.stat-pill{
  background:var(--surface-2);border:1px solid var(--line);
  border-radius:var(--radius-sm);padding:8px 14px;min-width:86px;
}
.stat-pill .num{font-size:18px;font-weight:700;color:var(--fg);line-height:1.2}
.stat-pill .lbl{font-size:11.5px;color:var(--fg-dim);margin-top:2px}
.heatmap-wrap{display:flex;flex-direction:column;align-items:flex-end;gap:6px}
@media (max-width:740px){.heatmap-wrap{align-items:flex-start}}
.heatmap{
  display:grid;grid-template-rows:repeat(7,11px);grid-auto-flow:column;
  gap:3px;padding:8px 10px;background:var(--surface-2);
  border:1px solid var(--line);border-radius:var(--radius-sm);
}
.hm-cell{width:11px;height:11px;border-radius:3px;background:var(--surface-3)}
.hm-cell.l1{background:color-mix(in srgb, var(--accent) 32%, var(--surface-3))}
.hm-cell.l2{background:color-mix(in srgb, var(--accent) 56%, var(--surface-3))}
.hm-cell.l3{background:color-mix(in srgb, var(--accent) 80%, var(--surface-3))}
.hm-cell.l4{background:var(--accent-strong)}
.hm-legend{display:flex;align-items:center;gap:4px;font-size:11px;color:var(--fg-faint)}

.filter-panel{
  background:var(--surface);border:1px solid var(--line);
  border-radius:var(--radius);padding:14px 16px;margin:16px 0 18px;
  display:flex;flex-direction:column;gap:10px;box-shadow:var(--shadow);
}
.filter-label{font-size:12px;color:var(--fg-dim);font-weight:600;min-width:42px}

.copybox{position:absolute;left:-9999px;top:0}
#toast{
  position:fixed;left:50%;transform:translateX(-50%) translateY(8px);bottom:28px;z-index:50;
  background:var(--fg);color:var(--bg);
  padding:10px 18px;border-radius:999px;font-size:13px;font-weight:500;
  box-shadow:0 8px 24px rgba(0,0,0,.18);
  opacity:0;transition:opacity .18s,transform .18s;pointer-events:none;
}
#toast.show{opacity:1;transform:translateX(-50%) translateY(0)}
.empty{
  text-align:center;color:var(--fg-faint);
  background:var(--surface);border:1px dashed var(--line-strong);
  border-radius:var(--radius);padding:52px 20px;
}
kbd{
  font-family:var(--mono);font-size:11px;
  background:var(--surface-2);border:1px solid var(--line-strong);
  border-bottom-width:2px;border-radius:6px;padding:1px 6px;color:var(--fg-dim);
}
`;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// JSON embedded in a script must not allow user text to close the script element.
function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

const COPY_SCRIPT = `
async function writeClipboard(text){
  if(navigator.clipboard?.writeText){
    try{await navigator.clipboard.writeText(text);return;}catch{}
  }
  const active=document.activeElement;
  const box=document.createElement('textarea');
  box.value=text;box.style.cssText='position:fixed;left:-9999px;top:0';
  document.body.appendChild(box);box.select();
  try{if(!document.execCommand('copy'))throw new Error('copy failed');}
  finally{box.remove();active?.focus();}
}
`;

function laneChip(lane, laneNames) {
  const label = laneNames[lane] ?? lane;
  return `<span class="chip ${lane === 'note' ? 'note' : 'chat'}">${esc(label)}</span>`;
}

function sourceChip(source) {
  return source === 'desktop' ? '<span class="chip pc">电脑</span>' : '';
}

function modeChip(localOnly) {
  return localOnly === true
    ? '<span class="chip priv" title="仅局域网直连，不经云端">🔒 隐私</span>'
    : '<span class="chip cloud" title="通用模式">☁️ 通用</span>';
}

function categoryChip(category) {
  return category ? `<span class="chip">${esc(category)}</span>` : '';
}

function pinChip(pinned) {
  return pinned === true ? '<span class="chip pin">📌 置顶</span>' : '';
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function renderText(value) {
  return esc(value).replace(/\r\n/g, '\n');
}

/** 渲染带行内待办勾选框的正文（用于服务端渲染的归档页/详情页）。 */
function renderInteractiveText(value, id, interactive = true) {
  const lines = String(value ?? '').replace(/\r\n/g, '\n').split('\n');
  let hasTodo = false;
  const html = lines.map((line, idx) => {
    const m = /^(\s*)[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (!m) return esc(line);
    hasTodo = true;
    const checked = m[2] !== ' ';
    if (!interactive) {
      return `<div class="todo-line${checked ? ' done' : ''}"><span>${checked ? '☑' : '☐'}</span><span class="todo-label">${esc(m[3])}</span></div>`;
    }
    return `<label class="todo-line${checked ? ' done' : ''}"><input type="checkbox" data-todo-id="${esc(id)}" data-todo-line="${idx}"${checked ? ' checked' : ''}><span class="todo-label">${esc(m[3])}</span></label>`;
  });
  return hasTodo ? html.join('\n') : esc(String(value ?? '').replace(/\r\n/g, '\n'));
}

function renderHeatmap(heatmap) {
  if (!heatmap || !Array.isArray(heatmap.cells) || heatmap.cells.length === 0) return '';
  const max = Math.max(1, heatmap.max || 1);
  const cells = heatmap.cells.map((c) => {
    let lv = '';
    if (c.count > 0) {
      const ratio = c.count / max;
      lv = ratio >= 0.75 ? ' l4' : ratio >= 0.5 ? ' l3' : ratio >= 0.25 ? ' l2' : ' l1';
    }
    return `<a class="hm-cell${lv}" href="/?date=${encodeURIComponent(c.date)}" title="${esc(c.date)} · ${c.count} 条"></a>`;
  }).join('');
  return `<div class="heatmap-wrap">
    <div class="heatmap" aria-label="近 ${heatmap.days} 天记录热力图">${cells}</div>
    <div class="hm-legend"><span>近 ${heatmap.days} 天</span><span class="hm-cell"></span><span class="hm-cell l1"></span><span class="hm-cell l2"></span><span class="hm-cell l3"></span><span class="hm-cell l4"></span><span>多</span></div>
  </div>`;
}

function head(title, extraCss = '') {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>${BASE_CSS}${extraCss}</style>
</head><body>`;
}

/* ------------------------------------------------------------------ 复制页 /peek */

export function peekPage({ laneNames, serverTime, localWrite = false }) {
  return `${head('NoteDrop · 速传')}
<header class="top">
  <span class="brand"><span class="brand-dot"></span>NoteDrop</span>
  <span class="chip" id="conn">连接中…</span>
  <span class="stat" id="stat"></span>
  <span class="spacer"></span>
  <a class="btn" href="/">归档</a>
  ${localWrite ? '<button id="sendToggle" class="primary">发回手机</button>' : ''}
</header>
<main>
  ${
    localWrite
      ? `<form id="sendForm" class="card" style="display:none;margin-bottom:18px">
    <textarea id="sendText" rows="3" placeholder="打一句发回手机（Ctrl+Enter 发送，支持 #标签 和 - [ ] 待办）"></textarea>
    <div class="row" style="margin-top:10px">
      <label class="btn">添加图片<input id="sendImages" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" multiple style="display:none"></label>
      <button id="sendRemove" type="button">清除图片</button>
      <span id="sendImageInfo" class="faint" style="font-size:12.5px">也可拖入图片或粘贴截图；最多 8 张 / 总计 20 MB</span>
    </div>
    <div class="row" style="margin-top:10px">
      <button class="primary" type="submit">发送</button>
      <span class="faint mono" style="font-size:12px">电脑保存后，手机上线会自动同步</span>
    </div>
  </form>`
      : ''
  }
  <div class="row" style="margin-bottom:14px">
    <span class="muted" style="font-size:13.5px">最新内容 · 点「复制」或按 <kbd>1</kbd>…<kbd>9</kbd> 直接复制对应条目</span>
  </div>
  <div id="feed" class="feed"><div class="empty">正在加载…</div></div>
</main>
<div id="toast"></div>
<script>
const LANE_NAMES = ${scriptJson(laneNames)};
const SERVER_TIME = ${Number(serverTime)};
const LOCAL_WRITE = ${localWrite ? 'true' : 'false'};
const ACCESS_TOKEN = new URLSearchParams(location.search).get('token') ?? '';
const TOKEN_QUERY = ACCESS_TOKEN ? '?token='+encodeURIComponent(ACCESS_TOKEN) : '';
let items = [];
let lastSeen = 0;
let sending = false;
let sendImages = [];
${COPY_SCRIPT}

function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function fullTime(ms){const d=new Date(ms);const p=n=>String(n).padStart(2,'0');
  return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds());}
function rel(ms){const s=Math.max(0,Math.round((Date.now()-ms)/1000));if(s<5)return'刚刚';
  if(s<60)return s+' 秒前';const m=Math.floor(s/60);if(m<60)return m+' 分钟前';
  const h=Math.floor(m/60);if(h<24)return h+' 小时前';return fullTime(ms);}
function toast(text){const t=document.getElementById('toast');t.textContent=text;t.classList.add('show');
  clearTimeout(toast._t);toast._t=setTimeout(()=>t.classList.remove('show'),1600);}

async function copyText(text, label){
  try{await writeClipboard(text);toast('已复制'+(label?(' · '+label):''));}
  catch{toast('复制失败，请手动选中正文复制');}
}

function renderBodyHtml(m){
  const text = String(m.text ?? '').replace(/\\r\\n/g, '\\n');
  const lines = text.split('\\n');
  let hasTodo = false;
  const out = lines.map((line, idx) => {
    const match = /^(\\s*)[-*]\\s+\\[([ xX])\\]\\s+(.*)$/.exec(line);
    if(!match) return esc(line);
    hasTodo = true;
    const checked = match[2] !== ' ';
    if(!LOCAL_WRITE) return '<div class="todo-line'+(checked?' done':'')+'"><span>'+(checked?'☑':'☐')+'</span><span class="todo-label">'+esc(match[3])+'</span></div>';
    return '<label class="todo-line'+(checked?' done':'')+'"><input type="checkbox" data-todo-line="'+idx+'"'+(checked?' checked':'')+'><span class="todo-label">'+esc(match[3])+'</span></label>';
  });
  return hasTodo ? out.join('\\n') : esc(text);
}

function renderRow(m, index){
  const text = m.text ?? '';
  const long = text.length > 600 || text.split('\\n').length > 8;
  const imgList = m.images ?? [];
  const imgs = imgList.map(img =>
    '<a href="/file/'+encodeURIComponent(m.id)+'/'+encodeURIComponent(img.name)+TOKEN_QUERY+'" target="_blank" title="点击查看原图">'+
    '<img src="/file/'+encodeURIComponent(m.id)+'/'+encodeURIComponent(img.name)+TOKEN_QUERY+'" alt=""></a>').join('');
  const allTags = [];
  const seenTag = new Set();
  for(const t of [...(m.tags ?? []), ...(m.inlineTags ?? [])]){
    if(!t || t.startsWith('_')) continue;
    const k = t.toLowerCase();
    if(seenTag.has(k)) continue;
    seenTag.add(k);
    allTags.push(t);
  }
  return '<article class="msg'+(m.pinned?' pinned':'')+'" data-id="'+esc(m.id)+'">'
    + '<div class="meta"><span>'+fullTime(m.updatedAt)+'</span><span>'+rel(m.updatedAt)+'</span>'
    + (m.pinned?'<span class="chip pin">📌 置顶</span>':'')
    + (m.lane==='note'?'<span class="chip note">'+esc(LANE_NAMES.note||'随记')+'</span>':'<span class="chip chat">'+esc(LANE_NAMES.chat||'速传')+'</span>')
    + (m.localOnly?'<span class="chip priv">🔒 隐私</span>':'')
    + (m.category?'<span class="chip">'+esc(m.category)+'</span>':'')
    + (m.source==='desktop'?'<span class="chip pc">电脑发出</span>':'')
    + (allTags.length?allTags.map(t=>'<span class="chip tag">#'+esc(t)+'</span>').join(''):'')
    + '<span class="faint" style="margin-left:auto">#'+(index+1)+'</span></div>'
    + '<div class="text'+(long?' clamp':'')+'" id="t-'+esc(m.id)+'">'+renderBodyHtml(m)+'</div>'
    + (imgs?'<div class="thumbs'+(imgList.length===1?' single':'')+'">'+imgs+'</div>':'')
    + '<div class="actions">'
    + '<button class="primary" data-action="copy">复制</button>'
    + (long?'<button data-action="expand">展开全文</button>':'')
    + (text.includes('\\n')?'<button data-action="single-line">复制为单行</button>':'')
    + (LOCAL_WRITE?'<button class="icon-btn" data-action="pin">'+(m.pinned?'取消置顶':'置顶')+'</button>':'')
    + '<a class="btn" href="/message/'+encodeURIComponent(m.id)+TOKEN_QUERY+'">详情</a>'
    + '</div></article>';
}

function toggleClamp(btn, id){
  const el = document.getElementById('t-'+id);
  el.classList.toggle('clamp');
  btn.textContent = el.classList.contains('clamp') ? '展开全文' : '收起';
}

async function togglePin(m){
  try{
    const res = await fetch('/api/v1/messages/'+encodeURIComponent(m.id)+'/pin', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({pinned: !m.pinned})
    });
    if(!res.ok) throw new Error('http '+res.status);
    toast(m.pinned ? '已取消置顶' : '已置顶');
    load(false, true);
  }catch(e){toast('置顶操作失败');}
}

async function toggleTodo(id, line, cb){
  try{
    const res = await fetch('/api/v1/messages/'+encodeURIComponent(id)+'/checklist', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({line})
    });
    if(!res.ok) throw new Error('http '+res.status);
    load(false, true);
  }catch(e){
    if(cb) cb.checked = !cb.checked;
    toast('更新待办失败');
  }
}

document.getElementById('feed').addEventListener('change', e=>{
  const cb = e.target.closest('input[data-todo-line]');
  if(!cb) return;
  const row = cb.closest('article[data-id]');
  if(row) toggleTodo(row.dataset.id, Number(cb.dataset.todoLine), cb);
});

document.getElementById('feed').addEventListener('click', e=>{
  const btn=e.target.closest('button[data-action]');
  if(!btn)return;
  const row=btn.closest('article[data-id]');
  const m=items.find(m=>m.id===row.dataset.id);
  if(!m)return;
  if(btn.dataset.action==='expand'){toggleClamp(btn,m.id);return;}
  if(btn.dataset.action==='pin'){togglePin(m);return;}
  const text=btn.dataset.action==='single-line'?(m.text??'').replace(/\\s*\\r?\\n\\s*/g,' '):(m.text??'');
  copyText(text,btn.dataset.action==='single-line'?'单行':'');
});

function render(){
  const feed = document.getElementById('feed');
  if(!items.length){feed.innerHTML='<div class="empty">还没有收到任何内容。<br>手机端连上后，这里会实时出现。</div>';return;}
  feed.innerHTML = items.map(renderRow).join('');
}

async function load(first, silent){
  try{
    const res = await fetch('/api/v1/messages?limit=30&pinnedFirst=1', {cache:'no-store',
      headers: ACCESS_TOKEN ? {'X-Note-Token':ACCESS_TOKEN} : {}});
    if(!res.ok) throw new Error('http '+res.status);
    const data = await res.json();
    const prevMax = items.reduce((m, x) => Math.max(m, x.updatedAt || 0), 0);
    const next = data.messages ?? [];
    if(JSON.stringify(next)!==JSON.stringify(items)){items=next;render();}
    const nextMax = items.reduce((m, x) => Math.max(m, x.updatedAt || 0), 0);
    document.getElementById('conn').textContent = '已连接';
    document.getElementById('conn').className = 'chip pc';
    document.getElementById('stat').textContent =
      '共 '+data.stats.total+' 条 · 今日 '+data.stats.today+' 条';
    if(!first && !silent && nextMax > lastSeen){toast('新内容：'+fullTime(nextMax));}
    lastSeen = Math.max(lastSeen, nextMax);
    if(!first && !silent && prevMax && nextMax > prevMax){window.scrollTo({top:0,behavior:'smooth'});}
  }catch(e){
    document.getElementById('conn').textContent = '服务未响应';
    document.getElementById('conn').className = 'chip';
  }
}

document.addEventListener('keydown', e=>{
  if(e.isComposing||e.repeat||e.altKey||e.metaKey) return;
  if(e.target.tagName==='TEXTAREA'||e.target.tagName==='INPUT'){
    if(e.ctrlKey&&e.key==='Enter'&&e.target.id==='sendText'){e.preventDefault();sendBack();}
    return;
  }
  if(e.ctrlKey){ if(e.key==='Enter'&&items[0]){e.preventDefault();copyText(items[0].text,'最新一条');} return; }
  const n = Number(e.key);
  if(Number.isInteger(n)&&n>=1&&n<=9&&items[n-1]) copyText(items[n-1].text,'第 '+n+' 条');
});

document.getElementById('sendToggle')?.addEventListener('click',()=>{
  const f=document.getElementById('sendForm');
  const show = f.style.display==='none';
  f.style.display = show?'block':'none';
  if(show) document.getElementById('sendText').focus();
});
document.getElementById('sendForm')?.addEventListener('submit', e=>{e.preventDefault();sendBack();});
function addSendImages(files){
  if(sending)return;
  for(const file of files){
    if(!/[.](png|jpe?g|webp|gif|bmp)$/i.test(file.name)&&!/^image[/](png|jpeg|webp|gif|bmp)$/.test(file.type)){toast('请选择支持的图片格式');continue;}
    if(sendImages.length>=8||file.size>10*1024*1024||sendImages.reduce((n,f)=>n+f.size,0)+file.size>20*1024*1024){toast('最多8张，单张10 MB，总计20 MB');break;}
    sendImages.push(file);
  }
  document.getElementById('sendImageInfo').textContent=sendImages.length ? sendImages.map(f=>f.name).join('、') : '未选择图片';
}
document.getElementById('sendImages')?.addEventListener('change',e=>{addSendImages(Array.from(e.target.files));e.target.value='';});
document.getElementById('sendRemove')?.addEventListener('click',()=>{if(!sending){sendImages=[];document.getElementById('sendImageInfo').textContent='未选择图片';}});
document.getElementById('sendForm')?.addEventListener('dragover',e=>e.preventDefault());
document.getElementById('sendForm')?.addEventListener('drop',e=>{e.preventDefault();addSendImages(Array.from(e.dataTransfer.files));});
document.getElementById('sendText')?.addEventListener('paste',e=>{
  const files=Array.from(e.clipboardData?.items??[]).filter(i=>i.type.startsWith('image/')).map(i=>i.getAsFile()).filter(Boolean);
  if(files.length){e.preventDefault();addSendImages(files);}
});
function imageBase64(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('读图失败'));reader.onload=()=>resolve({base64:String(reader.result).split(',')[1]});reader.readAsDataURL(file);});}

async function sendBack(){
  const box=document.getElementById('sendText');
  if(!box||sending) return;
  const text=box.value;
  if(!text.trim()&&!sendImages.length) return;
  sending=true;
  const button=document.querySelector('#sendForm button[type="submit"]');
  button.disabled=true;button.textContent='发送中…';
  try{
    const images=await Promise.all(sendImages.map(imageBase64));
    const res=await fetch('/api/v1/desktop-message',{method:'POST',
      headers:{'Content-Type':'application/json','X-Note-Token':''},
      body:JSON.stringify(images.length?{text,images}:{text})});
    if(!res.ok) throw new Error('http '+res.status);
    if(box.value===text)box.value='';
    sendImages=[];document.getElementById('sendImageInfo').textContent='未选择图片';
    toast('已发送，等待手机同步');
    setTimeout(()=>load(false),400);
  }catch(e){ toast('发送失败，草稿已保留：'+e.message); }
  finally{sending=false;button.disabled=false;button.textContent='发送';}
}

render();
load(true);
setInterval(()=>load(false),2000);
</script></body></html>`;
}

/* ------------------------------------------------------------------ 归档索引 / */

export function indexPage({
  entries,
  stats = {},
  heatmap = null,
  allTags = [],
  tag = '',
  lane = '',
  query = '',
  category = '',
  categories = [],
  laneNames = { chat: '速传', note: '随记' },
  volumeBytes = 0,
  baseUrl = '',
  ocr = {}, version = '', total = entries.length, page = 1, date = '', review = '', general = 0, direct = 0,
  refreshSeconds = 0,
}) {
  const buildHref = (overrides = {}) => {
    const state = { lane, q: query, category, tag, date, review, general, direct, ...overrides };
    const params = new URLSearchParams();
    for (const k of ['date','review','page','general','direct']) if (state[k]) params.set(k, state[k]);
    if (state.lane) params.set('lane', state.lane);
    if (state.q) params.set('q', state.q);
    if (state.category) params.set('category', state.category);
    if (state.tag) params.set('tag', state.tag);
    const qs = params.toString();
    return '/' + (qs ? '?' + qs : '');
  };

  const rows = entries
    .map((e) => {
      const hasText = Boolean(e.excerpt || e.text);
      const bodySource = e.text && e.text.length <= 260 ? e.text : e.excerpt;
      const bodyHtml = hasText
        ? renderInteractiveText(bodySource, e.id, true)
        : '<span class="faint">（无文字）</span>';
      const imgTag = e.imageCount ? `<span class="chip">${e.imageCount} 图</span>` : '';
      const mergedTags = [];
      const seen = new Set();
      for (const t of [...(e.tags ?? []), ...(e.inlineTags ?? [])]) {
        if (!t || t.startsWith('_')) continue;
        const k = t.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        mergedTags.push(t);
      }
      const tagChips = mergedTags
        .map((t) => `<a class="chip tag" href="${esc(buildHref({ tag: t }))}">#${esc(t)}</a>`)
        .join('');
      return `<article class="msg${e.pinned ? ' pinned' : ''}" data-id="${esc(e.id)}">
  <div class="meta">
    <span>${esc(new Date(e.updatedAt).toLocaleString('zh-CN', { hour12: false }))}</span>
    ${pinChip(e.pinned)}${laneChip(e.lane, laneNames)}${modeChip(e.localOnly)}${categoryChip(e.category)}${sourceChip(e.source)}${imgTag}${tagChips}
  </div>
  <div class="text">${bodyHtml}</div>
  ${ocr[e.id]?.text && ocr[e.id].seq === e.seq ? `<details><summary>图片文字</summary><div class="text">${esc(ocr[e.id].text)}</div></details>` : ''}
  <div class="actions">
    <a class="btn" href="/message/${encodeURIComponent(e.id)}">详情</a>
    ${e.lane === 'chat' ? `<button class="icon-btn" data-promote="${esc(e.id)}">转为随记</button>` : ''}
    <button class="icon-btn" data-pin-id="${esc(e.id)}" data-pinned="${e.pinned ? '1' : '0'}">${e.pinned ? '取消置顶' : '📌 置顶'}</button>
  </div>
</article>`;
    })
    .join('');

  const retention = (key, label, value) => `<label>${label} <select name="${key}">
    ${[0,1,7,30].map(n => `<option value="${n}" ${n === value ? 'selected' : ''}>${n ? n+' 天' : '永久'}</option>`).join('')}
  </select></label>`;
  const catLink = (val, label) => {
    const active = category === val ? ' primary' : '';
    return `<a class="btn${active}" href="${esc(buildHref({ category: val }))}">${esc(label)}</a>`;
  };
  const catButtons = [
    catLink('', '全部'),
    catLink('__uncategorized__', '未分类'),
    ...categories.map((c) => catLink(c, c)),
  ].join(' ');

  const tagButtons = allTags.length
    ? `<div class="row">
        <span class="filter-label">#标签</span>
        <a class="btn${tag === '' ? ' primary' : ''}" href="${esc(buildHref({ tag: '' }))}">全部</a>
        ${allTags
          .map((t) => {
            const active = tag.toLowerCase() === t.name.toLowerCase() ? ' primary' : '';
            return `<a class="btn${active}" href="${esc(buildHref({ tag: t.name }))}">#${esc(t.name)} <span class="faint">${t.count}</span></a>`;
          })
          .join(' ')}
      </div>`
    : '';

  return `${head('NoteDrop · 归档')}
<header class="top">
  <span class="brand"><span class="brand-dot"></span>NoteDrop 归档</span>
  <span class="spacer"></span>
  <a class="btn" href="/pair">扫码配对</a>
  <a class="btn primary" href="/peek">速传／复制页</a>
</header>
<main>
  <section class="card hero-grid">
    <div>
      <div class="row" style="justify-content:space-between">
        <span style="font-weight:700;font-size:15.5px">本地归档总览</span>
        <span class="faint mono" style="font-size:12px">${esc(baseUrl)}</span>
      </div>
      <div class="stat-pills">
        <div class="stat-pill"><div class="num">${stats.total ?? 0}</div><div class="lbl">总条数</div></div>
        <div class="stat-pill"><div class="num">${stats.today ?? 0}</div><div class="lbl">今日新增</div></div>
        <div class="stat-pill"><div class="num">${stats.attachments ?? 0}</div><div class="lbl">图片附件</div></div>
        <div class="stat-pill"><div class="num">${formatBytes(volumeBytes) || '0 B'}</div><div class="lbl">本地占用</div></div>
      </div>
    </div>
    ${renderHeatmap(heatmap)}
  </section>

  <section class="filter-panel">
    <form method="get" action="/" class="row">
      ${lane ? `<input type="hidden" name="lane" value="${esc(lane)}">` : ''}
      ${category ? `<input type="hidden" name="category" value="${esc(category)}">` : ''}
      ${tag ? `<input type="hidden" name="tag" value="${esc(tag)}">` : ''}
      ${date ? `<input type="hidden" name="date" value="${esc(date)}">` : ''}
      ${review ? `<input type="hidden" name="review" value="${esc(review)}">` : ''}
      <input type="search" name="q" value="${esc(query)}" placeholder="搜索正文、分类、#标签或 id…" style="flex:1;min-width:220px">
      <button class="primary" type="submit">搜索</button>
      <a class="btn${lane === '' ? ' primary' : ''}" href="${esc(buildHref({ lane: '' }))}">全部</a>
      <a class="btn${lane === 'chat' ? ' primary' : ''}" href="${esc(buildHref({ lane: 'chat' }))}">${esc(laneNames.chat)}</a>
      <a class="btn${lane === 'note' ? ' primary' : ''}" href="${esc(buildHref({ lane: 'note' }))}">${esc(laneNames.note)}</a>
    </form>
    <div class="row">
      <span class="filter-label">分类</span>
      ${catButtons}
    </div>
    ${tagButtons}
    <div id="archiveTools">
      <div class="row">
        <span class="filter-label">回顾</span>
        <a class="btn${review || date ? '' : ' primary'}" href="${esc(buildHref({review:'',date:''}))}">全部日期</a>
        ${Object.entries(reviews).map(([id,label]) => `<a class="btn${review===id?' primary':''}" href="${esc(buildHref({review:id,date:''}))}">${label}</a>`).join('')}
        <input aria-label="按月查看" style="width:auto;max-width:100%" type="month" name="date" value="${esc(date.slice(0,7))}">
        <strong class="faint" style="font-size:13px" id="matchCount">${esc(date)} 共 ${total} 条</strong>
      </div>
      <details style="margin-top:10px"><summary>速传保留时间</summary>
        <div class="row">${retention('general','通用',general)} ${retention('direct','隐私',direct)}
        <span class="faint">仅此浏览器。到期移入「已过期」，置顶可找回。原件保留并参与备份。</span></div>
      </details>
    </div>
    <div class="row" style="padding-top:4px;border-top:1px solid var(--line)">
      <span class="filter-label">导出</span>
      <a class="btn" href="/api/v1/export?format=md&download=1">合并 Markdown</a>
      <a class="btn" href="/api/v1/export?format=html&download=1">全库单文件 HTML</a>
      <a class="btn" id="backup" href="/api/v1/export?format=zip&download=1">整库 ZIP 备份</a>
      <span class="faint" style="font-size:12px" id="backupStatus" role="status">同时留档于 <span class="mono">exports/</span></span>
    </div>
  </section>

  <div class="feed" id="archiveFeed" data-version="${esc(version)}">
    ${entries.length ? rows : '<div class="empty">没有匹配的内容</div>'}
  </div>
  <nav class="row" id="archiveNav">
    ${page>1 ? `<a class="btn" href="${esc(buildHref({page:page-1}))}">上一页</a>` : ''}
    ${review !== 'random' && page*50<total ? `<a class="btn" rel="next" href="${esc(buildHref({page:page+1}))}">下一页</a>` : ''}
  </nav>
</main>
<div id="toast"></div>
<script>
const REFRESH = ${Number(refreshSeconds) || 0};
let paused = false;
function toast(text){const t=document.getElementById('toast');if(!t)return;t.textContent=text;t.classList.add('show');
  clearTimeout(toast._t);toast._t=setTimeout(()=>t.classList.remove('show'),1600);}
for(const el of document.querySelectorAll?.('input[type="search"],textarea') ?? []){
  el.addEventListener('focus', ()=>{paused = true;});
  el.addEventListener('blur', ()=>{paused = false;});
}
document.getElementById('archiveFeed')?.addEventListener('click', async e=>{
  const btn = e.target.closest('button[data-pin-id]');
  if(!btn) return;
  const id = btn.dataset.pinId;
  const nextPinned = btn.dataset.pinned !== '1';
  try{
    const res = await fetch('/api/v1/messages/'+encodeURIComponent(id)+'/pin', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({pinned: nextPinned})
    });
    if(!res.ok) throw new Error('http '+res.status);
    toast(nextPinned ? '已置顶' : '已取消置顶');
    setTimeout(()=>location.reload(), 260);
  }catch{toast('置顶操作失败');}
});
document.getElementById('archiveFeed')?.addEventListener('change', async e=>{
  const cb = e.target.closest('input[data-todo-id]');
  if(!cb) return;
  try{
    const res = await fetch('/api/v1/messages/'+encodeURIComponent(cb.dataset.todoId)+'/checklist', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({line: Number(cb.dataset.todoLine)})
    });
    if(!res.ok) throw new Error('http '+res.status);
    cb.closest('.todo-line')?.classList.toggle('done', cb.checked);
    toast('待办已更新');
  }catch{
    cb.checked = !cb.checked;
    toast('更新待办失败');
  }
});
(${archiveBrowser.toString()})();
</script>
</body></html>`;
}

/* ------------------------------------------------------------------ 单条详情 */

export function messagePage({ payload, laneNames, pathInfo, tzOffsetMin = null, accessToken = '' }) {
  const tokenQuery = accessToken ? '?token='+encodeURIComponent(accessToken) : '';
  const tokenParam = accessToken ? '&token='+encodeURIComponent(accessToken) : '';
  const canEdit = !accessToken && !payload.deletedAt;
  const images = (payload.images ?? [])
    .map(
      (img) => `<figure style="margin:0 0 14px">
  <a href="/file/${encodeURIComponent(payload.id)}/${encodeURIComponent(img.name)}${tokenQuery}" target="_blank">
    <img src="/file/${encodeURIComponent(payload.id)}/${encodeURIComponent(img.name)}${tokenQuery}"
         style="max-width:100%;border:1px solid var(--line);border-radius:16px" alt=""></a>
  <figcaption class="faint mono" style="font-size:12px;margin-top:6px">${esc(img.name)}
    ${img.bytes ? `· ${formatBytes(img.bytes)}` : ''}${img.w && img.h ? ` · ${img.w}×${img.h}` : ''}</figcaption>
</figure>`,
    )
    .join('');

  return `${head(`NoteDrop · ${payload.id}`)}
<header class="top">
  <a class="btn" href="/${tokenQuery}">← 归档</a>
  <span class="spacer"></span>
  <a class="btn primary" href="/peek${tokenQuery}">速传页</a>
</header>
<main>
  <div class="row" style="margin-bottom:14px">
    ${pinChip(payload.pinned)}${laneChip(payload.lane, laneNames)}${modeChip(payload.localOnly)}${categoryChip(payload.category)}${sourceChip(payload.source)}
    <span class="mono faint" style="font-size:12px">${esc(payload.id)}</span>
  </div>
  <div class="card" style="margin-bottom:16px">
    <div class="muted mono" style="font-size:12px">
      created ${esc(String(payload.createdAt))} · updated ${esc(String(payload.updatedAt))}
      ${payload.tzOffsetMin !== null ? ` · tz ${esc(String(payload.tzOffsetMin))}min` : ''}
      ${payload.deletedAt ? ' · <b>已删除（墓碑）</b>' : ''}
    </div>
    <div class="text" id="body-text" style="white-space:pre-wrap;margin-top:12px">${renderInteractiveText(payload.text, payload.id, canEdit)}</div>
  </div>
  ${images}
  <div class="row">
    <button class="primary" id="copyBody">复制正文</button>
    ${canEdit ? `<button id="pinBody" data-pinned="${payload.pinned ? '1' : '0'}">${payload.pinned ? '取消置顶' : '📌 置顶'}</button>` : ''}
    <a class="btn" href="/api/v1/export?format=html&download=1&id=${encodeURIComponent(payload.id)}${tokenParam}">导出单文件 HTML</a>
    <a class="btn" href="/api/v1/export?format=pdf&download=1&id=${encodeURIComponent(payload.id)}${tokenParam}">导出 PDF</a>
  </div>
  <p class="faint mono" style="margin-top:18px;font-size:12px">归档文件：${esc(pathInfo.archiveMarkdown)}</p>
</main>
<div id="toast"></div>
<script>
let bodyText = ${scriptJson(payload.text ?? '')};
const MSG_ID = ${scriptJson(payload.id ?? '')};
${COPY_SCRIPT}
function showToast(msg){const el=document.getElementById('toast');el.textContent=msg;el.classList.add('show');
  clearTimeout(showToast._t);showToast._t=setTimeout(()=>el.classList.remove('show'),2000);}
document.getElementById('copyBody').addEventListener('click',async()=>{
  let message='已复制';
  try{await writeClipboard(bodyText);}catch{message='复制失败，请手动选中正文复制';}
  showToast(message);
});
document.getElementById('pinBody')?.addEventListener('click',async e=>{
  const btn=e.currentTarget;
  const nextPinned=btn.dataset.pinned!=='1';
  try{
    const res=await fetch('/api/v1/messages/'+encodeURIComponent(MSG_ID)+'/pin',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pinned:nextPinned})
    });
    if(!res.ok) throw new Error('http '+res.status);
    btn.dataset.pinned=nextPinned?'1':'0';
    btn.textContent=nextPinned?'取消置顶':'📌 置顶';
    showToast(nextPinned?'已置顶':'已取消置顶');
  }catch{showToast('置顶操作失败');}
});
document.getElementById('body-text')?.addEventListener('change',async e=>{
  const cb=e.target.closest('input[data-todo-line]');
  if(!cb)return;
  try{
    const res=await fetch('/api/v1/messages/'+encodeURIComponent(MSG_ID)+'/checklist',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({line:Number(cb.dataset.todoLine)})
    });
    if(!res.ok) throw new Error('http '+res.status);
    const data=await res.json();
    if(typeof data?.text==='string') bodyText=data.text;
    cb.closest('.todo-line')?.classList.toggle('done',cb.checked);
    showToast('待办已更新');
  }catch{
    cb.checked=!cb.checked;
    showToast('更新待办失败');
  }
});
</script></body></html>`;
}

export function pairPage({
  addresses = [],
  port = 18788,
  token = '',
  relayPairing = '',
  archiveRoot = '',
}) {
  const items = [];
  for (const a of addresses) {
    const pairing = `NOTE1 http://${a.ip}:${port} ${token}`;
    items.push({
      key: `lan-${a.ip}`,
      label: a.kind === 'tailscale' ? `Tailscale 直连 · ${a.ip}` : `局域网直连 · ${a.ip}`,
      badge: a.kind === 'tailscale' ? '隐私 · Tailscale' : '隐私 · 局域网',
      pairing,
      svg: renderQrSvg(pairing, { size: 224 }),
    });
  }
  if (relayPairing) {
    items.push({
      key: 'relay',
      label: '公网中转 · HTTPS',
      badge: '通用 · 云中转',
      pairing: relayPairing,
      svg: renderQrSvg(relayPairing, { size: 224 }),
    });
  }
  const tabsHtml = items
    .map(
      (it, idx) =>
        `<button class="btn${idx === 0 ? ' primary' : ''}" data-pair-tab="${idx}">${esc(it.label)}</button>`,
    )
    .join(' ');
  const panelsHtml = items.length
    ? items
        .map(
          (it, idx) => `<div class="pair-panel" data-pair-panel="${idx}" style="${idx === 0 ? '' : 'display:none'}">
  <div style="display:flex;flex-wrap:wrap;gap:20px;align-items:center;margin-top:12px">
    <div style="background:#fff;padding:12px;border-radius:16px;border:1px solid var(--border);box-shadow:0 2px 10px rgba(74,49,56,.06);line-height:0">${it.svg}</div>
    <div style="flex:1;min-width:240px">
      <div class="row" style="margin-bottom:8px"><span class="chip">${esc(it.badge)}</span><span style="font-weight:600">${esc(it.label)}</span></div>
      <p class="muted" style="margin:0 0 10px;font-size:13px">打开手机 <b>随记 App → 设置 → 拍照扫码配对</b>，对准左侧二维码即可自动完成配对与连接测试。</p>
      <div class="mono" style="background:var(--chip);padding:10px 12px;border-radius:10px;font-size:12px;word-break:break-all;margin-bottom:10px">${esc(it.pairing)}</div>
      <button class="btn primary" data-copy-pair="${idx}">复制配对串</button>
    </div>
  </div>
</div>`,
        )
        .join('')
    : '<p class="muted">未检测到可用的局域网 IPv4 地址，请确认电脑已连接 Wi-Fi 或开启 Tailscale。</p>';
  const fwCmd = `netsh advfirewall firewall add rule name="NoteDrop" dir=in action=allow protocol=TCP localport=${port} profile=private`;

  return `${head('NoteDrop · 扫码配对与诊断')}
<header class="top">
  <span class="brand"><span class="brand-dot"></span>NoteDrop 配对与诊断</span>
  <span class="spacer"></span>
  <a class="btn" href="/">归档总览</a>
  <a class="btn primary" href="/peek">速传／复制页</a>
</header>
<main>
  <section class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <h2 style="margin:0;font-size:17px">📱 扫码配对</h2>
      <span class="faint" style="font-size:12px">仅本机可见 · 请勿外传二维码</span>
    </div>
    <div class="row" style="gap:6px;flex-wrap:wrap">${tabsHtml}</div>
    ${panelsHtml}
  </section>

  <section class="card" style="margin-top:16px">
    <div class="row" style="justify-content:space-between;margin-bottom:10px">
      <h2 style="margin:0;font-size:17px">🩺 一键连接诊断</h2>
      <button class="btn primary" id="runDiag">重新检测</button>
    </div>
    <div id="diagResult" class="muted" style="font-size:13px">正在检测本机环境与网络状态…</div>
    <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border)">
      <div class="faint" style="font-size:12px;margin-bottom:6px">如果手机提示无法连接电脑，以管理员身份运行以下命令放行防火墙端口 ${port}：</div>
      <div class="row" style="gap:8px;align-items:center">
        <code class="mono" style="flex:1;background:var(--chip);padding:8px 10px;border-radius:8px;font-size:12px;word-break:break-all">${esc(fwCmd)}</code>
        <button class="btn" id="copyFw">复制命令</button>
      </div>
    </div>
  </section>
  <p class="faint mono" style="margin-top:14px;font-size:12px">归档目录：${esc(archiveRoot)}</p>
</main>
<div id="toast"></div>
<script>
const PAIR_STRINGS = ${scriptJson(items.map((it) => it.pairing))};
const FW_CMD = ${scriptJson(fwCmd)};
${COPY_SCRIPT}
function showToast(msg){const el=document.getElementById('toast');el.textContent=msg;el.classList.add('show');
  clearTimeout(showToast._t);showToast._t=setTimeout(()=>el.classList.remove('show'),2000);}
document.querySelectorAll('[data-pair-tab]').forEach(btn=>{
  btn.addEventListener('click',()=>{
    const idx=btn.dataset.pairTab;
    document.querySelectorAll('[data-pair-tab]').forEach(b=>b.classList.toggle('primary',b.dataset.pairTab===idx));
    document.querySelectorAll('[data-pair-panel]').forEach(p=>p.style.display=p.dataset.pairPanel===idx?'':'none');
  });
});
document.querySelectorAll('[data-copy-pair]').forEach(btn=>{
  btn.addEventListener('click',async()=>{
    try{await writeClipboard(PAIR_STRINGS[Number(btn.dataset.copyPair)]||'');showToast('配对串已复制');}
    catch{showToast('复制失败，请手动选中复制');}
  });
});
document.getElementById('copyFw')?.addEventListener('click',async()=>{
  try{await writeClipboard(FW_CMD);showToast('防火墙放行命令已复制');}
  catch{showToast('复制失败');}
});
function escHtml(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
async function runDiagnostics(){
  const box=document.getElementById('diagResult');
  box.textContent='正在检测…';
  try{
    const res=await fetch('/api/v1/diagnostics',{cache:'no-store'});
    if(!res.ok) throw new Error('HTTP '+res.status);
    const d=await res.json();
    const rows=[
      ['Node.js 版本', d.node.version + (d.node.recommended ? '（符合要求）' : '（建议升级至 Node.js 22 或 24）'), d.node.recommended],
      ['本机监听端口', '0.0.0.0:' + d.port + '（运行正常）', true],
      ['可用私网地址', d.addresses.length ? d.addresses.map(a=>a.ip+'（'+(a.kind==='tailscale'?'Tailscale':'局域网')+'）').join('、') : '未检测到私有 IPv4', d.addresses.length>0],
      ['Windows 防火墙', d.firewall.detail, d.firewall.ok !== false],
      ['云中转桥接', d.relay.detail, true],
    ];
    box.innerHTML=rows.map(([k,v,ok])=>'<div style="display:flex;gap:10px;padding:6px 0;border-bottom:1px dashed var(--border)"><span style="min-width:116px;font-weight:600">'+(ok?'✅ ':'⚠️ ')+escHtml(k)+'</span><span style="flex:1;word-break:break-all">'+escHtml(v)+'</span></div>').join('');
  }catch(e){
    box.textContent='诊断失败：'+(e?.message||e);
  }
}
document.getElementById('runDiag')?.addEventListener('click',runDiagnostics);
runDiagnostics();
</script></body></html>`;
}

export function errorPage(status, message) {
  return `${head(`NoteDrop · ${status}`)}
<main><div class="card"><h2 style="margin-top:0">${status}</h2><p class="muted">${esc(message)}</p>
<p><a class="btn primary" href="/peek">返回速传页</a></p></div></main></body></html>`;
}
