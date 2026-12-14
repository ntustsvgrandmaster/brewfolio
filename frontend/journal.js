const API = '/api';
const apiFetch = (...args) => window.coffeeAuth.fetch(...args);

// ── Helpers ──────────────────────────────────────────────
function fmt(val, unit = '') {
  if (val === null || val === undefined) return '<span style="color:var(--ink-faint)">—</span>';
  return `${escAttr(String(val))}<span class="param-unit">${escAttr(unit)}</span>`;
}
// Use recorded inputs; this is not beverage yield or extraction yield.
function brewRatioMarkup(brew) {
  const positive = value => value !== null && value !== undefined && String(value).trim() !== ''
    && Number.isFinite(Number(value)) && Number(value) > 0;
  if (!positive(brew.bean_weight) || !positive(brew.water_vol)) return fmt(null);
  const coffee = Number(brew.bean_weight), water = Number(brew.water_vol);
  const ratio = amount => `1:${Number((amount / coffee).toFixed(1))}`;
  return `<span>${ratio(water)}</span>${positive(brew.ice_vol)
    ? `<small class="ratio-secondary">總 ${ratio(water + Number(brew.ice_vol))}</small>` : ''}`;
}
function brewDisplayNumber(brew) {
  const number = Number(brew?.display_number);
  return Number.isInteger(number) && number > 0 ? String(number) : '—';
}
function scoreDots(val) {
  if (!val) return '—';
  let dots = '';
  for (let i = 1; i <= 5; i++) dots += `<div class="dot${i <= val ? ' filled' : ''}"></div>`;
  return `<div class="score-dots">${dots}</div><div class="score-num">${val} / 5</div>`;
}
function formatDate(str) {
  if (!str) return '—';
  const d = new Date(str);
  return d.toLocaleDateString('zh-TW', { year:'numeric', month:'2-digit', day:'2-digit' })
       + ' ' + d.toLocaleTimeString('zh-TW', { hour:'2-digit', minute:'2-digit' });
}
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2400);
}

// Notes remain text. Links use DOM properties, never HTML or inline event attributes.
function renderNotes(element, notes) {
  element.replaceChildren();
  for (const part of String(notes || '').split(/(https?:\/\/[^\s<>"']+)/g)) {
    if (/^https?:\/\//.test(part)) {
      const link = document.createElement('a');
      link.href = part;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.style.color = 'var(--accent)';
      link.textContent = part;
      element.appendChild(link);
    } else {
      element.appendChild(document.createTextNode(part));
    }
  }
}

// ── View switching ────────────────────────────────────────
function setView(id) {
  window.coffeeAuth.closePanel();
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}
function showList()   { setView('view-list');   return loadList(); }
function showDetail() { setView('view-detail'); }
function showAdd()    { setView('view-add');    initForm(); return loadBrewOptions(); }
function showBeans()  { setView('view-beans');  loadBeansList(); }
function showDrippers() { setView('view-drippers'); loadDrippersList(); }

// ── Load List ─────────────────────────────────────────────
let allBrews = [];   // master copy
const DEFAULT_SORT = 'date-desc';
let currentSort = DEFAULT_SORT;

async function loadList() {
  const errEl     = document.getElementById('list-error');
  const contentEl = document.getElementById('list-content');
  errEl.innerHTML = '';
  contentEl.innerHTML = '<div class="loading">Loading...</div>';
  try {
    const res = await apiFetch(`${API}/brews`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const brews = await res.json();
    allBrews = brews;

    populateFilterOptions(brews);
    fetchRoastOptions();

    applyFilters();
  } catch (e) {
    errEl.innerHTML = `<div class="error-msg">紀錄載入失敗（${escAttr(e.message)}）</div><button class="bean-edit-btn" onclick="loadList()">重試</button>`;
    contentEl.innerHTML = '';
  }
}

function populateFilterOptions(brews, selectedBean) {
  const beanSel = document.getElementById('filter-bean');
  selectedBean ??= beanSel.value;
  const beans = new Set(brews.map(b => b.beans_display).filter(Boolean));
  beanSel.innerHTML = '<option value="">全部</option>' +
    [...beans].sort().map(name => {
      const label = escAttr(name);
      return `<option value="${label}">${label}</option>`;
    }).join('');
  beanSel.value = beans.has(selectedBean) ? selectedBean : '';
}

function clearBeanFilter() {
  const select = document.getElementById('filter-bean');
  select.value = '';
  applyFilters();
  select.focus();
}

function syncTemperatureFilter() {
  const value = document.getElementById('filter-hi').value;
  for (const [id, option] of [['all', ''], ['hot', 'H'], ['iced', 'I']]) {
    document.getElementById(`filter-hi-${id}`).checked = value === option;
  }
}

function setTemperatureFilter(value) {
  if (!['', 'H', 'I'].includes(value)) return;
  document.getElementById('filter-hi').value = value;
  applyFilters();
}

function toggleRecordFilters() {
  const panel = document.getElementById('record-filter-panel');
  const expanded = panel.classList.toggle('is-open');
  document.getElementById('mobile-filter-toggle').setAttribute('aria-expanded', String(expanded));
}

function syncRecordFilterPresentation() {
  const count = ['filter-bean', 'filter-roast', 'filter-hi'].filter(id => document.getElementById(id).value).length
    + Number(document.getElementById('filter-starred-btn').classList.contains('on'));
  document.getElementById('mobile-filter-count').textContent = count ? ` ${count}` : '';
  document.getElementById('mobile-sort').value = currentSort;
}

function resetListFilters() {
  for (const id of ['filter-bean', 'filter-hi', 'filter-roast', 'filter-notes']) {
    document.getElementById(id).value = '';
  }
  syncTemperatureFilter();
  document.getElementById('filter-starred-btn').classList.remove('on');
  document.getElementById('filter-starred-btn').setAttribute('aria-pressed', 'false');
  syncRecordFilterPresentation();
}

function showHome() {
  resetListFilters();
  setSort(DEFAULT_SORT);
  return showList();
}

function showBeanBrews() {
  if (!currentBrew?.beans_display) return;
  resetListFilters();
  populateFilterOptions([...allBrews, currentBrew], currentBrew.beans_display);
  document.getElementById('clear-bean-filter').hidden = false;
  return showList();
}

async function fetchRoastOptions() {
  try {
    const res   = await apiFetch(`${API}/beans`);
    const beans = await res.json();
    if (!Array.isArray(beans)) throw new Error('豆款格式錯誤');
    const roastSel  = document.getElementById('filter-roast');
    const prevRoast = roastSel.value;
    const roasts    = [...new Set(beans.map(b => b.roast_level).filter(Boolean))].sort();
    roastSel.innerHTML = '<option value="">全部</option>' +
      roasts.map(r => `<option value="${escAttr(r)}">${escAttr(r)}</option>`).join('');
    if (roasts.includes(prevRoast)) roastSel.value = prevRoast;
  } catch (_) {}
}

function toggleStarFilter() {
  const btn = document.getElementById('filter-starred-btn');
  btn.classList.toggle('on');
  applyFilters();
}

function setSort(key) {
  currentSort = key;
  applyFilters();
}

function toggleTableSort(field) {
  if (field === 'date') setSort(currentSort === 'date-desc' ? 'date-asc' : 'date-desc');
  if (field === 'bean') setSort(currentSort === 'bean-az' ? 'bean-za' : 'bean-az');
}

function renderSortHeader(field) {
  const isDate = field === 'date';
  const label = isDate ? '沖泡日期' : '咖啡豆';
  const ascendingKey = isDate ? 'date-asc' : 'bean-az';
  const descendingKey = isDate ? 'date-desc' : 'bean-za';
  const active = currentSort === ascendingKey || currentSort === descendingKey;
  const ascending = currentSort === ascendingKey;
  const currentDirection = isDate ? (ascending ? '舊到新' : '新到舊') : (ascending ? '字典順序' : '反向字典順序');
  const nextDirection = isDate ? (ascending ? '新到舊' : '舊到新') : (ascending ? '反向字典順序' : '字典順序');
  const title = active ? `依${label}排序：${currentDirection}（點擊切換為${nextDirection}）`
    : `依${label}排序（點擊使用${isDate ? '新到舊' : '字典順序'}）`;
  return `<th role="columnheader" class="${active ? 'is-sorted' : ''}" aria-sort="${active ? (ascending ? 'ascending' : 'descending') : 'none'}"><button type="button" class="table-sort${active ? ' active' : ''}" onclick="toggleTableSort('${field}')" title="${title}">${label}<span class="sort-arrow${active ? '' : ' sort-arrow--inactive'}" aria-hidden="true">${active ? (ascending ? '↑' : '↓') : '⇅'}</span></button></th>`;
}

function applyFilters() {
  syncTemperatureFilter();
  const filterBean    = document.getElementById('filter-bean')?.value    || '';
  const filterHI      = document.getElementById('filter-hi')?.value      || '';
  const filterRoast   = document.getElementById('filter-roast')?.value   || '';
  const filterStarred = document.getElementById('filter-starred-btn')?.classList.contains('on');
  document.getElementById('filter-starred-btn').setAttribute('aria-pressed', String(Boolean(filterStarred)));
  const filterNotes   = (document.getElementById('filter-notes')?.value  || '').trim().toLowerCase();
  document.getElementById('clear-bean-filter').hidden = !filterBean;
  syncRecordFilterPresentation();

  let list = allBrews.filter(b => {
    if (filterBean    && b.beans_display !== filterBean)               return false;
    if (filterHI      && (b.H_I ?? b.h_i) !== filterHI)               return false;
    if (filterRoast   && !(b.beans_display || '').includes(filterRoast)) return false;
    if (filterStarred && !b.starred) return false;
    if (filterNotes   && !(b.notes || '').toLowerCase().includes(filterNotes)) return false;
    return true;
  });

  // 排序
  list = [...list].sort((a, b) => {
    if (currentSort === 'date-desc') return new Date(b.brewed_at) - new Date(a.brewed_at);
    if (currentSort === 'date-asc')  return new Date(a.brewed_at) - new Date(b.brewed_at);
    if (currentSort === 'bean-az')   return (a.beans_display||'').localeCompare(b.beans_display||'', 'zh-TW');
    if (currentSort === 'bean-za')   return (b.beans_display||'').localeCompare(a.beans_display||'', 'zh-TW');
    return 0;
  });

  // 顯示筆數
  const countEl = document.getElementById('list-count');
  if (countEl) {
    const total = allBrews.length;
    countEl.textContent = list.length === total
      ? `共 ${total} 筆`
      : `${list.length} / ${total} 筆`;
  }

  const contentEl = document.getElementById('list-content');
  if (!list.length) {
    contentEl.innerHTML = allBrews.length
      ? '<div class="empty-state">沒有符合條件的紀錄</div>'
      : '<div class="empty-state">尚無沖煮紀錄</div>';
    return;
  }
  contentEl.innerHTML = `
    <table class="brew-table" role="table">
      <thead role="rowgroup"><tr role="row"><th class="th-star" role="columnheader" title="標註"><span aria-hidden="true">★</span><span class="visually-hidden">標註</span></th><th role="columnheader">編號</th>
        ${renderSortHeader('date')}
        ${renderSortHeader('bean')}
        </tr></thead>
      <tbody role="rowgroup">
        ${list.map(b => `
          <tr role="row" onclick="loadDetail(${b.id})">
            <td class="td-star" role="cell"><span class="star-icon${b.starred ? ' filled' : ''}"${b.starred ? ' title="已標註"' : ''}>${b.starred ? '★' : ''}</span></td>
            <td class="td-id" role="cell"><span class="brew-id">#${brewDisplayNumber(b)}</span></td>
            <td class="td-date" role="cell"><span class="brew-date">${formatDate(b.brewed_at)}</span></td>
            <td class="td-beans" role="cell"><span class="brew-beans">${escAttr(b.beans_display || '-')}</span></td>
          </tr>`).join('')}
      </tbody>
    </table>`;
}

// ── Load Detail ───────────────────────────────────────────
let currentMode  = 'individual';
let currentPours = [];
let currentBrew  = null;

async function loadDetail(id) {
  showDetail();
  document.getElementById('detail-content').innerHTML = '<div class="loading">Loading...</div>';
  try {
    const res = await apiFetch(`${API}/brews/${id}`);
    if (res.status===404) {
      document.getElementById('detail-content').innerHTML = '<div class="empty-state">找不到這筆紀錄</div>';
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const b = await res.json();
    currentBrew  = b;
    currentPours = b.pours || [];
    currentMode  = 'individual';
    try { renderDetail(b); }
    catch (renderErr) {
      console.error('renderDetail error:', renderErr);
      document.getElementById('detail-content').innerHTML =
        `<div class="error-msg">⚠ 顯示紀錄失敗，請重新整理後再試。</div>`;
    }
  } catch (e) {
    document.getElementById('detail-content').innerHTML =
      `<div class="error-msg">⚠ 載入失敗：${escAttr(e.message)}</div>`;
  }
}

function renderDetail(b) {
  const hi = b.H_I ?? b.h_i ?? b['H/I'] ?? null;
  const h_i = hi === 'H' ? 'HOT' : hi === 'I' ? 'ICED' : null;
  const totalTime = currentPours.reduce((s, p) => s + (p.duration_s||0) + (p.wait_s||0), 0);
  const beanBrewCount = b.beans_display
    ? allBrews.filter(brew => brew.beans_display === b.beans_display).length
    : 0;

  const title = b.beans_display || b.beans_name || '未知豆款';
  const titleMatch = /^(.*?)(\S+)(\s*)$/s.exec(title);
  let titlePrefix = titleMatch ? titleMatch[1] : '';
  let titleTail = titleMatch ? titleMatch[2] + titleMatch[3] : title;
  // Keep normal final words with the star; let exceptionally long words wrap.
  const tailSegments = [...new Intl.Segmenter('zh-Hant', { granularity: 'grapheme' }).segment(titleTail)];
  if (tailSegments.length > 8) {
    const tailStart = tailSegments.at(-1).index;
    titlePrefix += titleTail.slice(0, tailStart);
    titleTail = titleTail.slice(tailStart);
  }

  document.getElementById('detail-content').innerHTML = `
    <div class="detail-header">
      <div class="detail-header-row">
        <div class="detail-beans">${escAttr(titlePrefix)}<span class="detail-title-tail">${escAttr(titleTail)}<button class="detail-star-btn${b.starred ? ' filled' : ''}"
                  id="detail-star-btn"
                  onclick="toggleStarred(${b.id}, this)"
                  title="${b.starred ? '移除標注' : '標注為佳作'}">★</button></span></div>
        <button class="delete-btn" onclick="openDeleteModal(currentBrew.id, currentBrew.beans_display || currentBrew.beans_name || '')">刪除紀錄</button>
      </div>
      <div class="detail-meta">
        <span class="detail-date">${formatDate(b.brewed_at)}</span>
        <span class="hi-badge">${h_i || '—'}</span>
        <span class="detail-date" style="color:var(--ink-faint)">紀錄 #${brewDisplayNumber(b)}</span>
      </div>
      <div class="detail-actions">
        <button type="button" class="add-btn brew-action" onclick="brewAgain()">再煮一杯</button>
        <button type="button" class="notes-edit-btn brew-action" onclick="editBrew()">編輯紀錄</button>
        ${beanBrewCount > 0 ? `<button type="button" class="notes-edit-btn brew-action" onclick="showBeanBrews()">查看全部紀錄 (${beanBrewCount})</button>` : ''}
        ${b.source_brew_id ? `<button type="button" class="notes-edit-btn" onclick="loadDetail(${Number(b.source_brew_id)})">沿用紀錄 #${brewDisplayNumber({display_number:b.source_display_number})} →</button>` : ''}
      </div>
    </div>

    <div class="detail-section accent-border">
      <div class="detail-section-title">沖煮參數</div>
      <div class="param-group">
        <div class="param-group-title">豆子</div>
        <div class="param-items">
          <div class="param-item"><span class="param-label">處理法</span><span class="param-value">${escAttr(b.process) || fmt(null)}</span></div>
          <div class="param-item"><span class="param-label">烘焙度</span><span class="param-value">${escAttr(b.roast_level) || fmt(null)}</span></div>
        </div>
      </div>
      <div class="param-group">
        <div class="param-group-title">配方</div>
        <div class="param-items">
          <div class="param-item"><span class="param-label">豆量</span><span class="param-value param-numeric">${fmt(b.bean_weight,' g')}</span></div>
          <div class="param-item"><span class="param-label">總注水量</span><span class="param-value param-numeric">${fmt(b.water_vol,' ml')}</span></div>
          <div class="param-item param-item-ratio"><span class="param-label">粉水比</span><span class="param-value brew-ratio" title="注水量 ÷ 豆量；含冰比例另加冰塊重量，以水 1 ml 約為 1 g 估算">${brewRatioMarkup(b)}</span></div>
        </div>
      </div>
      <div class="param-group">
        <div class="param-group-title">條件與器具</div>
        <div class="param-items">
          <div class="param-item"><span class="param-label">水溫</span><span class="param-value param-numeric">${fmt(b.water_temp,' °C')}</span></div>
          <div class="param-item"><span class="param-label">研磨度</span><span class="param-value">${fmt(b.grind)}</span></div>
          <div class="param-item"><span class="param-label">冰塊</span><span class="param-value param-numeric">${fmt(b.ice_vol,' g')}</span></div>
          ${grindSummary(b.grinding)}
          <div class="param-item detail-dripper">
            <span class="param-label">濾杯</span>
            <span class="param-value" id="detail-dripper-label">${escAttr(brewDripperLabel(b))}</span>
            <button type="button" class="notes-edit-btn" id="detail-dripper-edit" onclick="openBrewDripperEditor(this)">${b.dripper_id ? '更換濾杯' : '補記濾杯'}</button>
          <form class="form-field" id="detail-dripper-form" onsubmit="saveBrewDripper(event)" hidden>
            <label for="detail-dripper-select">使用濾杯</label>
            <select id="detail-dripper-select"></select>
            <div class="bean-edit-btns">
              <button class="bean-save-btn" id="detail-dripper-save">儲存</button>
              <button type="button" class="bean-edit-cancel-btn" onclick="closeBrewDripperEditor(this.form)">取消</button>
            </div>
          </form>
            <div class="bean-edit-error" id="detail-dripper-error" role="status"></div>
          </div>
        </div>
      </div>
    </div>

    <div class="detail-section">
      <div class="detail-section-title">注水細節</div>
      <div class="pours-toggle">
        <button class="toggle-btn ${currentMode==='individual'?'active':''}" onclick="setMode('individual')">每次單獨</button>
        <button class="toggle-btn ${currentMode==='cumulative'?'active':''}" onclick="setMode('cumulative')">累積</button>
      </div>
      <div id="pours-table-wrap">${renderPoursTable(currentPours, currentMode)}</div>
      ${totalTime ? `<div class="total-time-row">
        <span class="total-time-label">總萃取時間</span>
        <span class="total-time-val">${totalTime} 秒</span>
      </div>` : ''}
    </div>

    <div class="detail-section">
      <div class="detail-section-title">風味評分</div>
      <div class="scores-grid">
        ${[['酸度','sour'],['甜度','sweet'],['苦味','bitter'],['濃郁度','richness'],['香氣','aroma']].map(([label,key]) => `
          <div class="score-item">
            <div class="score-label">${label}</div>
            ${scoreDots(b[key])}
          </div>`).join('')}
      </div>
    </div>

    ${b.notes ? `
    <div class="detail-section" id="notes-section">
      <div class="detail-section-title">備註</div>
      <div class="detail-note" id="detail-notes-content"></div>
      <textarea class="notes-textarea" id="notes-textarea"></textarea>
      <div class="notes-edit-actions" id="notes-edit-actions">
        <button class="notes-save-btn" onclick="saveNotes(${b.id})">儲存</button>
        <button class="notes-cancel-btn" onclick="cancelNotesEdit()">取消</button>
      </div>
      <button class="notes-edit-btn" id="notes-edit-btn" onclick="startNotesEdit()">編輯備註</button>
    </div>` : `
    <div class="detail-section" id="notes-section">
      <textarea class="notes-textarea" id="notes-textarea"></textarea>
      <div class="notes-edit-actions" id="notes-edit-actions">
        <button class="notes-save-btn" onclick="saveNotes(${b.id})">儲存</button>
        <button class="notes-cancel-btn" onclick="cancelNotesEdit()">取消</button>
      </div>
      <button class="notes-edit-btn" id="notes-edit-btn" onclick="startNotesEdit()">新增備註</button>
    </div>`}`;

  // 安全插入 notes（避免 XSS）
  if (b.notes) {
    const el = document.getElementById('detail-notes-content');
    renderNotes(el, b.notes);
  }
  // 把目前 notes 存到 textarea 備用
  const ta = document.getElementById('notes-textarea');
  if (ta && b.notes) ta.value = b.notes;
}

function renderPoursTable(pours, mode) {
  if (!pours.length) return '<div style="color:var(--ink-faint);font-size:0.8rem">無注水紀錄</div>';
  let cumVol=0, cumDur=0, cumWait=0;
  const rows = pours.map(p => {
    const isBloom = p.pour_order === 0;
    const label = isBloom ? '悶蒸' : `第 ${p.pour_order} 注`;
    cumVol  += (p.volume_ml  || 0);
    cumDur  += (p.duration_s || 0);
    cumWait += (p.wait_s     || 0);
    const vol  = mode==='cumulative' ? cumVol  : p.volume_ml;
    const dur  = mode==='cumulative' ? cumDur  : p.duration_s;
    const wait = mode==='cumulative' ? cumWait : p.wait_s;
    const tag  = mode==='cumulative' ? '<span class="cumulative-tag">累計</span>' : '';
    const waitLabel = isBloom ? '悶蒸時間' : '萃取時間';
    return `<tr>
      <td><span class="pour-label ${isBloom?'bloom':''}">${label}</span></td>
      <td><span class="pour-val">${vol??'—'}</span><span class="pour-unit">ml</span>${tag}</td>
      <td><span class="pour-val">${dur??'—'}</span><span class="pour-unit">s</span>${tag}</td>
      <td>
        <span style="font-size:0.62rem;color:var(--ink-faint);display:block;margin-bottom:2px">${waitLabel}</span>
        <span class="pour-val">${wait??'—'}</span><span class="pour-unit">s</span>${tag}
      </td>
    </tr>`;
  }).join('');
  return `<table class="pours-table">
    <thead><tr><th></th><th>水量 (ml)</th><th>注水時間 (s)</th><th>等待時間 (s)</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function setMode(mode) {
  currentMode = mode;
  document.getElementById('pours-table-wrap').innerHTML = renderPoursTable(currentPours, mode);
  document.querySelectorAll('.toggle-btn').forEach(btn => {
    btn.classList.toggle('active',
      (mode==='individual' && btn.textContent.includes('單獨')) ||
      (mode==='cumulative' && btn.textContent.includes('累積')));
  });
}

// ── Add Form ──────────────────────────────────────────────
const SCORE_FIELDS = [['酸度','sour'],['甜度','sweet'],['苦味','bitter'],['濃郁度','richness'],['香氣','aroma']];
const scoreValues = {};
let sourceBrewId = null;
let editingBrewId = null;
const editingPourOrders = new Map();
let formRevision = 0;
let beansReady = false;
let drippersReady = false;

function clearBrewSource() {
  sourceBrewId = null;
  document.getElementById('brew-source').hidden = true;
  document.getElementById('brew-source-label').textContent = '';
}

function setBrewTemperature(value, resetIce = true) {
  document.getElementById('f-hi-hot').checked = value === 'H';
  document.getElementById('f-hi-iced').checked = value === 'I';
  if (resetIce && value === 'H') {
    document.getElementById('f-ice-vol').value = '0';
  }
}

async function brewAgain() {
  if (!currentBrew) return;
  const source = currentBrew;
  setView('view-add');
  initForm();
  sourceBrewId = source.id;
  document.getElementById('brew-source').hidden = false;
  document.getElementById('brew-source-label').textContent = `沿用紀錄 #${brewDisplayNumber(source)} 的配方；時間、評分與心得請重新記錄。`;
  const fields = { 'f-bean-weight': 'bean_weight', 'f-grind': 'grind', 'f-water-vol': 'water_vol', 'f-water-temp': 'water_temp', 'f-ice-vol': 'ice_vol' };
  Object.entries(fields).forEach(([id, key]) => document.getElementById(id).value = source[key] ?? '');
  setBrewTemperature(source.H_I ?? source.h_i ?? 'H');
  if (source.pours?.length) {
    document.getElementById('pour-rows').innerHTML = '';
    addBloomRow();
    [...source.pours].sort((a, b) => a.pour_order - b.pour_order).forEach(p => {
      if (p.pour_order !== 0) addPourRow();
      document.getElementById(`pour-${p.pour_order === 0 ? 0 : pourCount}-vol`).value = p.volume_ml ?? '';
    });
  }
  await loadBrewOptions(source);
}

function cancelBrewForm() {
  return editingBrewId === null ? showList() : loadDetail(editingBrewId);
}

async function editBrew() {
  if (!currentBrew) return;
  const brew = currentBrew;
  setView('view-add');
  initForm({ editing: true });
  editingBrewId = brew.id;
  document.getElementById('brew-edit-sync-hint').hidden = false;
  document.getElementById('brew-form-title').textContent = `編輯沖煮紀錄 #${brewDisplayNumber(brew)}`;
  document.getElementById('submit-btn').textContent = '儲存修改';
  const fields = { 'f-bean-weight': 'bean_weight', 'f-grind': 'grind', 'f-water-vol': 'water_vol',
    'f-water-temp': 'water_temp', 'f-ice-vol': 'ice_vol' };
  for (const [id, key] of Object.entries(fields)) document.getElementById(id).value = brew[key] ?? '';
  setBrewTemperature(brew.H_I ?? brew.h_i ?? 'H', false);
  document.getElementById('f-notes').value = brew.notes ?? '';
  for (const [, key] of SCORE_FIELDS) setScore(key, brew[key] ?? 0);
  document.getElementById('pour-rows').innerHTML = '';
  addBloomRow();
  for (const pour of [...(brew.pours || [])].sort((a, b) => a.pour_order - b.pour_order)) {
    if (pour.pour_order !== 0) addPourRow();
    const order = pour.pour_order === 0 ? 0 : pourCount;
    editingPourOrders.set(order, pour.pour_order);
    for (const [suffix, key] of [['vol', 'volume_ml'], ['dur', 'duration_s'], ['wait', 'wait_s']]) {
      document.getElementById(`pour-${order}-${suffix}`).value = pour[key] ?? '';
    }
  }
  await loadBrewOptions(brew);
}

const NOTE_HINTS = [
  '酸質明亮、尾韻偏苦，下次試試降低水溫…',
  '悶蒸 30 秒，粉層有點塌，注水可以再慢一點…',
  '養豆第 7 天，香氣最漂亮的一杯…',
  '朋友說像烏龍茶，有明顯花香…',
];

function initForm({ editing = false } = {}) {
  formRevision++;
  beansReady = false;
  drippersReady = false;
  editingBrewId = null;
  document.getElementById('brew-edit-sync-hint').hidden = true;
  editingPourOrders.clear();
  document.getElementById('brew-form-title').textContent = '新增沖煮紀錄';
  document.getElementById('submit-btn').textContent = '儲存紀錄';
  clearBrewSource();
  tReset();
  document.getElementById('timer-panel').classList.remove('open');
  // reset fields
  ['f-bean-weight','f-grind','f-water-vol','f-water-temp','f-ice-vol'].forEach(id => {
    document.getElementById(id).value = '';
  });
  document.getElementById('f-beans').value = '';
  const notes = document.getElementById('f-notes');
  notes.value = '';
  notes.placeholder = editing ? '' : NOTE_HINTS[Math.floor(Math.random() * NOTE_HINTS.length)];
  setBrewTemperature('H');
  document.getElementById('form-error').innerHTML = '';

  // reset scores
  SCORE_FIELDS.forEach(([,key]) => scoreValues[key] = 0);
  const si = document.getElementById('score-inputs');
  si.innerHTML = SCORE_FIELDS.map(([label, key]) => `
    <div class="score-input-item">
      <label>${label}</label>
      <div class="star-row" id="stars-${key}">
        ${[1,2,3,4,5].map(n =>
          `<button class="star-btn" onclick="setScore('${key}',${n})"></button>`
        ).join('')}
      </div>
    </div>`).join('');

  // reset pours: start with bloom + 1 pour
  document.getElementById('pour-rows').innerHTML = '';
  addBloomRow();
  addPourRow();
}

function setScore(key, val) {
  scoreValues[key] = val;
  const btns = document.querySelectorAll(`#stars-${key} .star-btn`);
  btns.forEach((b, i) => b.classList.toggle('on', i < val));
}

let pourCount = 0;

function addBloomRow() {
  pourCount = 0;
  const row = document.createElement('div');
  row.className = 'pour-row';
  row.id = 'pour-row-bloom';
  row.innerHTML = `
    <span class="pour-row-label bloom-label">悶蒸</span>
    <input type="number" placeholder="40" id="pour-0-vol">
    <input type="number" placeholder="10" id="pour-0-dur">
    <input type="number" placeholder="30" id="pour-0-wait">
    <span></span>`;
  document.getElementById('pour-rows').appendChild(row);
}

function addPourRow() {
  pourCount++;
  const n = pourCount;
  const row = document.createElement('div');
  row.className = 'pour-row';
  row.id = `pour-row-${n}`;
  row.innerHTML = `
    <span class="pour-row-label">第 ${n} 注</span>
    <input type="number" placeholder="" id="pour-${n}-vol">
    <input type="number" placeholder="" id="pour-${n}-dur">
    <input type="number" placeholder="" id="pour-${n}-wait">
    <button class="remove-pour-btn" onclick="removePourRow(${n})">✕</button>`;
  document.getElementById('pour-rows').appendChild(row);
}

function removePourRow(n) {
  const row = document.getElementById(`pour-row-${n}`);
  if (row) row.remove();
  // renumber remaining rows
  let idx = 1;
  document.querySelectorAll('.pour-row:not(#pour-row-bloom)').forEach(r => {
    r.querySelector('.pour-row-label').textContent = `第 ${idx} 注`;
    r.id = `pour-row-${idx}`;
    ['vol','dur','wait'].forEach(f => {
      const inp = r.querySelector(`[id$="-${f}"]`);
      if (inp) inp.id = `pour-${idx}-${f}`;
    });
    r.querySelector('.remove-pour-btn').setAttribute('onclick', `removePourRow(${idx})`);
    idx++;
  });
  pourCount = idx - 1;
}

function getInt(id) {
  const v = document.getElementById(id)?.value;
  return v !== '' && v !== undefined ? parseInt(v) : null;
}
function getFloat(id) {
  const v = document.getElementById(id)?.value;
  return v !== '' && v !== undefined ? parseFloat(v) : null;
}

async function submitBrew() {
  const btn = document.getElementById('submit-btn');
  const errEl = document.getElementById('form-error');
  errEl.innerHTML = '';
  if (fieldNode('grind-fields').hidden) { errEl.textContent = '研磨設定載入中'; return; }
  if (!beansReady) {
    errEl.textContent = '豆款尚未載入';
    return;
  }
  if (!drippersReady) {
    errEl.textContent = '濾杯尚未載入';
    return;
  }
  if (sourceBrewId !== null && !document.getElementById('f-beans').value) {
    errEl.textContent = '請選擇這次沖煮使用的豆款。';
    return;
  }

  const brew = {
    source_brew_id: sourceBrewId,
    bean_id:      parseInt(document.getElementById('f-beans').value) || null,
    dripper_id:   Number(document.getElementById('f-dripper').value) || null,
    bean_weight:  getFloat('f-bean-weight'),
    grind:        String(fieldNode('f-grind').value).trim() || null,
    grinding:     readGrinding(),
    H_I:          document.getElementById('f-hi-iced').checked ? 'I' : 'H',
    water_vol:    getInt('f-water-vol'),
    water_temp:   getInt('f-water-temp'),
    ice_vol:      getInt('f-ice-vol'),
    notes:        (editingBrewId === null
      ? document.getElementById('f-notes').value.trim()
      : document.getElementById('f-notes').value) || null,
    ...Object.fromEntries(SCORE_FIELDS.map(([,k]) => [k, scoreValues[k] || null])),
  };

  // collect pours
  const pours = [];
  // bloom
  const bvol = getInt('pour-0-vol'), bdur = getInt('pour-0-dur'), bwait = getInt('pour-0-wait');
  if (editingPourOrders.has(0) || [bvol, bdur, bwait].some(value => value !== null)) pours.push({ pour_order:0, volume_ml:bvol, duration_s:bdur, wait_s:bwait });
  // regular
  for (let i = 1; i <= pourCount; i++) {
    const el = document.getElementById(`pour-row-${i}`);
    if (!el) continue;
    const vol = getInt(`pour-${i}-vol`), dur = getInt(`pour-${i}-dur`), wait = getInt(`pour-${i}-wait`);
    if (editingPourOrders.has(i) || [vol, dur, wait].some(value => value !== null)) pours.push({ pour_order:i, volume_ml:vol, duration_s:dur, wait_s:wait });
  }
  // Existing sparse order values remain stable when correcting unrelated fields.
  if (editingBrewId !== null) {
    let nextOrder = Math.max(0, ...editingPourOrders.values()) + 1;
    for (const pour of pours) {
      if (pour.pour_order !== 0) pour.pour_order = editingPourOrders.get(pour.pour_order) ?? nextOrder++;
    }
  }

  btn.disabled = true;
  btn.textContent = '儲存中...';
  const editedId = editingBrewId;
  try {
    const res = await apiFetch(editedId === null ? `${API}/brews` : `${API}/brews/${editedId}`, {
      method: editedId === null ? 'POST' : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ brew, pours }),
    });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error || `HTTP ${res.status}`); }
    const saved = await res.json();
    const synced = saved.synced_count ? `，已同步 ${saved.synced_count} 筆沿用紀錄的豆款與濾杯` : '';
    showToast(saved.warnings?.length ? `✓ 已儲存${synced}：${saved.warnings.join('；')}` : `✓ 紀錄已儲存${synced}`);
    if (editedId === null) showList();
    else {
      await loadList();
      await loadDetail(editedId);
    }
  } catch (e) {
    errEl.innerHTML = `<div class="error-msg">⚠ 儲存失敗：${escAttr(e.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = editingBrewId === null ? '儲存紀錄' : '儲存修改';
  }
}

// ── Delete ────────────────────────────────────────────────
let deleteTargetId   = null;
let deleteTargetName = '';

function openDeleteModal(id, name) {
  deleteTargetId   = id;
  deleteTargetName = name;
  document.getElementById('modal-beans-name').textContent = name || `#${brewDisplayNumber(currentBrew)}`;
  document.getElementById('modal-confirm-input').value = '';
  document.getElementById('modal-delete-btn').disabled = true;
  document.getElementById('delete-modal').classList.add('open');
}
function closeDeleteModal() {
  document.getElementById('delete-modal').classList.remove('open');
  deleteTargetId = null;
}
function checkDeleteConfirm() {
  const val = document.getElementById('modal-confirm-input').value;
  document.getElementById('modal-delete-btn').disabled = (val !== deleteTargetName);
}
async function confirmDelete() {
  if (!deleteTargetId) return;
  try {
    const res = await apiFetch(`${API}/brews/${deleteTargetId}`, { method: 'DELETE' });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error || `HTTP ${res.status}`); }
    closeDeleteModal();
    showToast('✓ 已刪除');
    showList();
  } catch (e) {
    alert(`刪除失敗：${e.message}`);
  }
}

// ── Notes edit ────────────────────────────────────────────
function startNotesEdit() {
  const content  = document.getElementById('detail-notes-content');
  const ta       = document.getElementById('notes-textarea');
  const actions  = document.getElementById('notes-edit-actions');
  const editBtn  = document.getElementById('notes-edit-btn');
  if (content) content.style.display = 'none';
  ta.style.display = 'block';
  actions.style.display = 'flex';
  editBtn.style.display = 'none';
  ta.focus();
}

function cancelNotesEdit() {
  const content  = document.getElementById('detail-notes-content');
  const ta       = document.getElementById('notes-textarea');
  const actions  = document.getElementById('notes-edit-actions');
  const editBtn  = document.getElementById('notes-edit-btn');
  if (content) content.style.display = '';
  ta.style.display = 'none';
  actions.style.display = 'none';
  editBtn.style.display = '';
  // 還原 textarea 內容
  if (content) ta.value = content.textContent;
}

async function saveNotes(id) {
  const ta      = document.getElementById('notes-textarea');
  const newNotes = ta.value.trim() || null;
  try {
    const res = await apiFetch(`${API}/brews/${id}/notes`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes: newNotes }),
    });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error); }

    // 更新 currentBrew 快取
    if (currentBrew) currentBrew.notes = newNotes;

    // 重新渲染 notes 區塊
    const content = document.getElementById('detail-notes-content');
    const editBtn = document.getElementById('notes-edit-btn');
    const actions = document.getElementById('notes-edit-actions');

    if (newNotes) {
      if (!content) {
        // 原本沒有 notes content div，補上
        const section = document.getElementById('notes-section');
        const div = document.createElement('div');
        div.className = 'detail-note';
        div.id = 'detail-notes-content';
        section.insertBefore(div, section.querySelector('textarea'));
        // 加上標題（原本沒有）
        const title = document.createElement('div');
        title.className = 'detail-section-title';
        title.textContent = '備註';
        section.insertBefore(title, div);
      }
      const el = document.getElementById('detail-notes-content');
      renderNotes(el, newNotes);
      el.style.display = '';
      editBtn.textContent = '編輯備註';
    } else {
      if (content) content.style.display = 'none';
      editBtn.textContent = '新增備註';
    }

    ta.style.display = 'none';
    actions.style.display = 'none';
    editBtn.style.display = '';
    showToast('✓ 備註已儲存');
  } catch (e) {
    alert(`儲存失敗：${e.message}`);
  }
}

// ── Starred ───────────────────────────────────────────────
async function toggleStarred(id, btnEl) {
  const isNowStarred = !btnEl.classList.contains('filled');
  try {
    const res = await apiFetch(`${API}/brews/${id}/starred`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ starred: isNowStarred }),
    });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error); }
    btnEl.classList.toggle('filled', isNowStarred);
    btnEl.title = isNowStarred ? '移除標注' : '標注為佳作';
    // 同步更新 allBrews 快取，讓回列表時不需重新 fetch
    const brew = allBrews.find(b => b.id === id);
    if (brew) brew.starred = isNowStarred ? 1 : 0;
    showToast(isNowStarred ? '★ 已標注' : '☆ 已移除標注');
  } catch (e) {
    alert(`更新失敗：${e.message}`);
  }
}

// ── Drippers ─────────────────────────────────────────────
let drippers = [];
let editingDripperId = null;

function dripperLabel({ name, material }) {
  return material ? `${name}（${material}）` : name;
}

function brewDripperLabel(brew) {
  return brew.dripper_name
    ? dripperLabel({ name: brew.dripper_name, material: brew.dripper_material })
    : '未記錄';
}

async function dripperRequest(path, method = 'GET', body) {
  const options = { method };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await apiFetch(`${API}${path}`, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function fillDripperSelect(select, items, selectedId) {
  select.innerHTML = '<option value="">未記錄</option>' + items.map(dripper =>
    `<option value="${Number(dripper.id)}" data-name="${escAttr(dripper.name)}" data-material="${escAttr(dripper.material)}">${escAttr(dripperLabel(dripper))}</option>`
  ).join('');
  select.value = items.some(dripper => dripper.id === selectedId) ? String(selectedId) : '';
}

async function loadBrewOptions(source = {}) {
  const revision = formRevision;
  beanOptions = [];
  fieldNode('grind-fields').hidden = true;
  await Promise.all([
    loadBeansIntoSelect(source.bean_id, revision),
    loadDrippersIntoBrew(source.dripper_id, revision),
    readMachines().catch(error => {
      if (revision === formRevision && error.message === '資料庫需更新至 V008') machineError = '需更新至 V008';
    }),
  ]);
  if (revision !== formRevision) return;
  const sameBean = (Number(fieldNode('f-beans').value) || null) === (source.bean_id ?? null);
  const preserve = source.grinding || source.grind != null || editingBrewId !== null;
  selectBeanProfile(sameBean && preserve ? source : null);
  fieldNode('grind-fields').hidden = false;
}

async function loadDrippersIntoBrew(selectedId, revision) {
  const select = document.getElementById('f-dripper');
  const status = document.getElementById('brew-dripper-status');
  drippersReady = false;
  select.disabled = true;
  select.innerHTML = '<option value="">載入濾杯中…</option>';
  status.textContent = '';
  try {
    const items = await dripperRequest('/drippers');
    if (revision !== formRevision) return;
    fillDripperSelect(select, items, selectedId);
    select.disabled = false;
    drippersReady = true;
  } catch (e) {
    if (revision === formRevision) {
      drippersReady = selectedId == null;
      select.innerHTML = '<option value="">載入失敗</option>';
      status.innerHTML = '<button type="button" class="notes-edit-btn">重新載入濾杯</button>';
      status.firstElementChild.onclick = () => loadDrippersIntoBrew(selectedId, revision);
    }
  }
}

async function openBrewDripperEditor(button) {
  const brew = currentBrew;
  const form = document.getElementById('detail-dripper-form');
  const select = document.getElementById('detail-dripper-select');
  const error = document.getElementById('detail-dripper-error');
  button.disabled = true;
  error.textContent = '';
  try {
    const items = await dripperRequest('/drippers');
    if (currentBrew !== brew || !form.isConnected) return;
    fillDripperSelect(select, items, brew.dripper_id);
    button.hidden = true;
    form.hidden = false;
    select.focus();
  } catch (e) {
    error.textContent = `濾杯載入失敗：${e.message}`;
  } finally {
    button.disabled = false;
  }
}

function closeBrewDripperEditor(form) {
  if (document.getElementById('detail-dripper-save').disabled) return;
  form.hidden = true;
  const button = document.getElementById('detail-dripper-edit');
  button.hidden = false;
  button.focus();
  document.getElementById('detail-dripper-error').textContent = '';
}

async function saveBrewDripper(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const brew = currentBrew;
  const select = document.getElementById('detail-dripper-select');
  const save = document.getElementById('detail-dripper-save');
  const error = document.getElementById('detail-dripper-error');
  if (save.disabled) return;
  const id = Number(select.value) || null;
  const { name = null, material = null } = select.selectedOptions[0].dataset;
  save.disabled = true;
  select.disabled = true;
  error.textContent = '';
  try {
    const saved = await dripperRequest(`/brews/${brew.id}/dripper`, 'PATCH', { dripper_id: id });
    if (currentBrew !== brew || !form.isConnected) return;
    Object.assign(brew, { dripper_id: id, dripper_name: name, dripper_material: material || null });
    document.getElementById('detail-dripper-label').textContent = brewDripperLabel(brew);
    document.getElementById('detail-dripper-edit').textContent = id ? '更換濾杯' : '補記濾杯';
    save.disabled = false;
    closeBrewDripperEditor(form);
    showToast(saved.synced_count ? `✓ 濾杯已更新，已同步 ${saved.synced_count} 筆沿用紀錄` : '✓ 濾杯已更新');
  } catch (e) {
    error.textContent = e.message;
  } finally {
    save.disabled = false;
    select.disabled = false;
  }
}

async function loadDrippersList() {
  const list = document.getElementById('drippers-list');
  list.innerHTML = '<div class="loading">Loading...</div>';
  try {
    drippers = await dripperRequest('/drippers');
    list.innerHTML = drippers.map(dripper => `
      <div class="bean-item">
        <span class="bean-name">${escAttr(dripperLabel(dripper))}</span>
        <div class="bean-actions">
          <button class="bean-edit-btn" onclick="editDripper(${Number(dripper.id)})">編輯</button>
          <button class="bean-del-btn" onclick="deleteDripper(${Number(dripper.id)}, this)">刪除</button>
        </div>
      </div>`).join('') || '<div class="empty-state">尚無濾杯</div>';
  } catch (e) {
    list.textContent = `濾杯載入失敗：${e.message}`;
  }
}

function editDripper(id = null) {
  if (document.getElementById('dripper-submit').disabled) return;
  const dripper = drippers.find(item => item.id === id);
  editingDripperId = dripper?.id ?? null;
  document.getElementById('dripper-form-title').textContent = dripper ? '編輯濾杯' : '新增濾杯';
  const name = document.getElementById('dripper-name');
  name.value = dripper?.name ?? '';
  document.getElementById('dripper-material').value = dripper?.material ?? '';
  document.getElementById('dripper-cancel').hidden = !dripper;
  document.getElementById('dripper-form-error').textContent = '';
  name.focus();
}

async function saveDripper(event) {
  event.preventDefault();
  const submit = document.getElementById('dripper-submit');
  if (submit.disabled) return;
  const name = document.getElementById('dripper-name');
  const material = document.getElementById('dripper-material');
  const error = document.getElementById('dripper-form-error');
  const id = editingDripperId;
  submit.disabled = name.disabled = material.disabled = true;
  error.textContent = '';
  try {
    await dripperRequest(id === null ? '/drippers' : `/drippers/${id}`, id === null ? 'POST' : 'PUT',
      { name: name.value.trim(), material: material.value.trim() || null });
  } catch (e) {
    error.textContent = e.message;
    return;
  } finally {
    submit.disabled = name.disabled = material.disabled = false;
  }
  editDripper();
  showToast('✓ 濾杯已儲存');
  await loadDrippersList();
}

async function deleteDripper(id, button) {
  if (document.getElementById('dripper-submit').disabled) return;
  const dripper = drippers.find(item => item.id === id);
  if (!dripper || !confirm(`確定刪除「${dripperLabel(dripper)}」？`)) return;
  const error = document.getElementById('drippers-list-error');
  error.textContent = '';
  button.disabled = true;
  try {
    await dripperRequest(`/drippers/${id}`, 'DELETE');
    if (editingDripperId === id) editDripper();
    showToast('✓ 濾杯已刪除');
    await loadDrippersList();
  } catch (e) {
    error.textContent = e.message;
  } finally {
    button.disabled = false;
  }
}

// ── Beans management ─────────────────────────────────────
async function loadBeansIntoSelect(selectedBeanId = null, revision = formRevision) {
  const sel = document.getElementById('f-beans');
  sel.disabled = true;
  sel.innerHTML = '<option value="">載入豆款中…</option>';
  try {
    const res = await apiFetch(`${API}/beans`);
    if (!res.ok) throw new Error('無法載入豆款');
    const beans = await res.json();
    if (!Array.isArray(beans)) throw new Error('豆款格式錯誤');
    if (revision !== formRevision) return;
    beanOptions = beans;
    sel.innerHTML = (beans.length ? '<option value="">— 選擇豆款 —</option>' : '<option value="">尚無豆款</option>') +
      beans.map(b => {
        const label = [b.beans_name, b.process, b.roast_level].filter(Boolean).join(' ');
        return `<option value="${b.id}">${escAttr(label)}${b.is_finished ? '（已用完）' : ''}</option>`;
      }).join('');
    if (selectedBeanId != null) sel.value = String(selectedBeanId);
    beansReady = true;
    if (sourceBrewId !== null && !sel.value) {
      document.getElementById('form-error').textContent = '原豆款已不在豆款清單，請重新選擇豆款。';
    }
  } catch (e) {
    if (revision === formRevision) {
      sel.innerHTML = '<option value="">豆款載入失敗</option>';
      document.getElementById('form-error').textContent = '請重新開啟表單';
    }
  } finally {
    if (revision === formRevision) sel.disabled = false;
  }
}

async function loadBeansList() {
  const el = document.getElementById('beans-list');
  el.innerHTML = '<div class="loading">Loading...</div>';
  try {
    const res = await apiFetch(`${API}/beans`);
    if (!res.ok) throw new Error('無法載入豆款');
    const beans = await res.json();
    if (!Array.isArray(beans)) throw new Error('豆款格式錯誤');
    if (!beans.length) {
      el.innerHTML = '<div class="empty-state">尚無豆款</div>';
      return;
    }
    el.innerHTML = beans.map(b => `
      <div class="bean-item" id="bean-item-${b.id}">
        <button type="button" class="bean-name bean-open" title="${escAttr([b.details?.flavor,b.details?.stock && b.details.stock+' g',b.details?.profiles?.[0]?.shop,'點選開啟豆款詳情'].filter(Boolean).join(' · '))}" aria-haspopup="dialog" onclick="toggleBeanEdit(${b.id})">${[b.beans_name, b.process, b.roast_level].filter(Boolean).map(escAttr).join(' · ')}${b.is_finished ? '（已用完）' : ''}</button>
        <button class="bean-edit-btn" onclick="toggleBeanEdit(${b.id})">詳情</button>
      </div>
      <dialog class="setup-dialog" aria-label="豆款詳情" id="bean-edit-form-${b.id}">
        <div class="bean-dialog-heading">
          <h2 class="form-title">豆款詳情</h2>
          <button type="button" class="bean-edit-btn" onclick="toggleBeanFinished(${b.id}, ${b.is_finished ? 'false' : 'true'})">${b.is_finished ? '標示仍有豆子' : '標示已用完'}</button>
        </div>
        <div class="bean-edit-grid">
          <div><label>豆款名稱 *</label><input type="text" id="bean-edit-name-${b.id}" value="${escAttr(b.beans_name)}"></div>
          <div><label>處理法</label><input type="text" id="bean-edit-process-${b.id}" value="${escAttr(b.process||'')}"></div>
          <div><label>烘焙度</label><input type="text" id="bean-edit-roast-${b.id}" value="${escAttr(b.roast_level||'')}"></div>
        </div>
        ${b.details_available === false ? '<p class="setup-hint">進階設定需更新至 V008</p>' : `<div class="setup-grid">
          <label>烘焙日期<input type="date" data-key="roasted" value="${escAttr(b.details?.roasted)}"></label>
          <label>開封日期<input type="date" data-key="opened" value="${escAttr(b.details?.opened)}"></label>
          <label>剩餘庫存（g，手動）<input type="number" min="0" step="any" data-key="stock" value="${escAttr(b.details?.stock)}"></label>
          <label>包裝風味描述<input maxlength="500" data-key="flavor" value="${escAttr(b.details?.flavor)}"></label>
        </div>
        <h3 class="setup-block">原豆與代磨設定</h3>
        <p class="setup-hint">第一組為預設</p>
        <div id="profiles-${b.id}">${(b.details?.profiles||[]).map(profileRow).join('')}</div>
        <div class="setup-row">
          <button class="bean-edit-btn" onclick="addProfile(${b.id},'shop')">＋ 商家代磨</button>
          <button class="bean-edit-btn" onclick="addProfile(${b.id},'self')">＋ 原豆</button>
        </div>`}
        <div class="bean-edit-error" id="bean-edit-error-${b.id}" role="alert"></div>
        <div class="bean-dialog-footer setup-block">
          <button type="button" class="bean-del-btn" data-bean-name="${escAttr(b.beans_name)}" onclick="deleteBean(${b.id}, this.dataset.beanName)">刪除</button>
          <button type="button" class="bean-edit-cancel-btn" onclick="toggleBeanEdit(${b.id})">取消</button>
          <button type="button" class="bean-save-btn" onclick="saveBean(${b.id})">儲存</button>
        </div>
      </dialog>`).join('');
  } catch (e) {
    el.innerHTML = `<div class="error-msg">${escAttr(e.message)}</div><button class="bean-edit-btn" onclick="loadBeansList()">重試</button>`;
  }
}

function escAttr(str) {
  return String(str ?? '').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function profileRow(p) {
  return `<div class="setup-block" data-source="${p.source}">
    <div class="setup-row"><strong>${p.source==='shop'?'商家代磨':'原豆'}</strong>
    <button class="bean-edit-btn" onclick="this.closest('dialog').dataset.dirty=1;const row=this.closest('[data-source]');row.parentElement.prepend(row)">移到第一組</button>
    <button class="bean-del-btn" onclick="this.closest('dialog').dataset.dirty=1;this.closest('[data-source]').remove()">移除</button></div>
    <div class="setup-grid">
    <label>分裝名稱<input data-profile="label" maxlength="80" value="${escAttr(p.label)}" placeholder="例如，開封第一包"></label>
    ${p.source==='shop'?`<label>商家<input data-profile="shop" maxlength="100" value="${escAttr(p.shop)}"></label>
    <label>研磨設定<input data-profile="setting" maxlength="48" value="${escAttr(p.setting)}" placeholder="例如，手沖用"></label>`:''}</div>
  </div>`;
}
function addProfile(id,source) {
  fieldNode('bean-edit-form-'+id).dataset.dirty='1';
  fieldNode('profiles-'+id).insertAdjacentHTML('beforeend',profileRow({source}));
}
function toggleBeanEdit(id) {
  const dialog = fieldNode('bean-edit-form-'+id);
  if (dialog.open) return dialog.close();
  const original = dialog.innerHTML;
  dialog.dataset.dirty = '';
  dialog.oninput = () => { dialog.dataset.dirty = '1'; };
  dialog.onclose = () => { dialog.innerHTML = original; };
  dialog.showModal();
}

async function saveBean(id) {
  const dialog = fieldNode('bean-edit-form-'+id);
  const details = Object.fromEntries([...dialog.querySelectorAll('[data-key]')].map(el=>[el.dataset.key,el.value.trim()]));
  details.profiles = [...dialog.querySelectorAll('[data-source]')].map(row=>({
    source:row.dataset.source,
    ...Object.fromEntries([...row.querySelectorAll('[data-profile]')].map(el=>[el.dataset.profile,el.value.trim()])),
  }));
  const nameEl    = document.getElementById(`bean-edit-name-${id}`);
  const processEl = document.getElementById(`bean-edit-process-${id}`);
  const roastEl   = document.getElementById(`bean-edit-roast-${id}`);
  const errEl     = document.getElementById(`bean-edit-error-${id}`);
  errEl.textContent = '';
  const beans_name = nameEl.value.trim();
  if (!beans_name) { errEl.textContent = '請輸入豆款名稱'; return; }
  try {
    const res = await apiFetch(`${API}/beans/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        beans_name, details: dialog.querySelector('[data-key]') ? details : undefined,
        process:     processEl.value.trim() || null,
        roast_level: roastEl.value.trim()   || null,
      }),
    });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error); }
    showToast('✓ 豆款已更新');
    loadBeansList();
  } catch (e) {
    errEl.textContent = `⚠ ${e.message}`;
  }
}

async function addBean() {
  const nameEl    = document.getElementById('new-bean-name');
  const processEl = document.getElementById('new-bean-process');
  const roastEl   = document.getElementById('new-bean-roast');
  const errEl     = document.getElementById('bean-form-error');
  errEl.innerHTML = '';
  const beans_name = nameEl.value.trim();
  if (!beans_name) { errEl.innerHTML = '<div class="error-msg">請輸入豆款名稱</div>'; return; }
  try {
    const res = await apiFetch(`${API}/beans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        beans_name,
        process:     processEl.value.trim() || null,
        roast_level: roastEl.value.trim()   || null,
      }),
    });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error); }
    nameEl.value = ''; processEl.value = ''; roastEl.value = '';
    showToast('✓ 豆款已新增');
    loadBeansList();
  } catch (e) {
    errEl.innerHTML = `<div class="error-msg">⚠ ${escAttr(e.message)}</div>`;
  }
}

async function toggleBeanFinished(id, is_finished) {
  if (fieldNode('bean-edit-form-'+id).dataset?.dirty && !confirm('切換用完狀態會放棄未儲存的變更，確定繼續？')) return;
  try {
    const res = await apiFetch(`${API}/beans/${id}/finished`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_finished }),
    });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error); }
    showToast(is_finished ? '✓ 已標示用完，保留沖煮紀錄' : '✓ 已標示仍有豆子');
    await loadBeansList();
  } catch (e) {
    alert(`更新失敗：${e.message}`);
  }
}

async function deleteBean(id, name) {
  if (!confirm(`確定刪除「${name}」？`)) return;
  try {
    const res = await apiFetch(`${API}/beans/${id}`, { method: 'DELETE' });
    if (!res.ok) { const e = await res.json(); throw new Error(e.error); }
    showToast('✓ 已刪除');
    loadBeansList();
  } catch (e) {
    alert(`刪除失敗：${e.message}`);
  }
}


// ── Timer ─────────────────────────────────────────────────
let tStart = 0, tLapTime = 0, tRafId = null;
let tRunning = false, tLapCount = 0, tLaps = [];

function toggleTimer() {
  const panel = document.getElementById('timer-panel');
  panel.classList.toggle('open');
}

function tFmt(ms) {
  const t = Math.floor(ms / 100);
  return `${String(Math.floor(t/600)).padStart(2,'0')}:${String(Math.floor(t/10)%60).padStart(2,'0')}.${t%10}`;
}

function tTick() {
  document.getElementById('t-display').textContent = tFmt(performance.now() - tStart);
  tRafId = requestAnimationFrame(tTick);
}

function tToggleStart() {
  const btn = document.getElementById('t-start');
  if (!tRunning) {
    tStart = performance.now() - tLapTime;
    tRunning = true;
    btn.textContent = '暫停';
    document.getElementById('t-lap').disabled = false;
    tSetPhase();
    tRafId = requestAnimationFrame(tTick);
  } else {
    tRunning = false;
    btn.textContent = '繼續';
    cancelAnimationFrame(tRafId);
  }
}

function tLap() {
  const now = performance.now();
  const elapsed = now - tStart;
  const segment = elapsed - tLapTime;
  const phase = tLapCount % 2 === 0 ? 'pour' : 'wait';
  const pourIdx = Math.floor(tLapCount / 2);

  let label;
  if      (tLapCount === 0) label = '悶蒸注水';
  else if (tLapCount === 1) label = '悶蒸等待';
  else if (phase === 'pour') label = `第 ${pourIdx} 注`;
  else                       label = `第 ${pourIdx} 注等待`;

  tLaps.push({ label, phase, pour_index: pourIdx, segment_ms: Math.round(segment), elapsed_ms: Math.round(elapsed) });
  tLapTime = elapsed;
  tLapCount++;
  tRenderLaps();
  tSetPhase();
  // enable done once we have at least one complete pour (2 laps)
  document.getElementById('t-done').disabled = tLaps.length < 2;
}

function tSetPhase() {
  const el = document.getElementById('t-phase');
  if (!tRunning) { el.textContent = '—'; el.className = 'timer-phase'; return; }
  const phase = tLapCount % 2 === 0 ? 'pour' : 'wait';
  const idx = Math.floor(tLapCount / 2);
  if (phase === 'pour') {
    el.textContent = tLapCount === 0 ? '悶蒸注水中' : `第 ${idx} 注 注水中`;
    el.className = 'timer-phase pour';
  } else {
    el.textContent = tLapCount === 1 ? '悶蒸等待中' : `第 ${idx} 注 等待中`;
    el.className = 'timer-phase wait';
  }
}

function tRenderLaps() {
  document.getElementById('t-laps').innerHTML = tLaps.map(l => {
    const cls = l.phase === 'wait' ? 'wait' : (l.pour_index === 0 ? 'bloom' : '');
    return `<div class="timer-lap-row">
      <span class="t-label ${cls}">${l.label}</span>
      <span>${tFmt(l.segment_ms)}</span>
      <span style="opacity:0.4">${tFmt(l.elapsed_ms)}</span>
    </div>`;
  }).join('');
}

function tReset() {
  tRunning = false; cancelAnimationFrame(tRafId);
  tStart = 0; tLapTime = 0; tLapCount = 0; tLaps = [];
  document.getElementById('t-display').textContent = '00:00.0';
  document.getElementById('t-start').textContent = '開始';
  document.getElementById('t-lap').disabled = true;
  document.getElementById('t-done').disabled = true;
  document.getElementById('t-laps').innerHTML = '';
  document.getElementById('t-phase').textContent = '—';
  document.getElementById('t-phase').className = 'timer-phase';
}

function timerDone() {
  // 停止計時
  tRunning = false;
  cancelAnimationFrame(tRafId);
  document.getElementById('t-start').textContent = '繼續';

  // 組成 pours 資料：每兩個 lap = 一個 pour
  const pours = [];
  for (let i = 0; i < tLaps.length; i += 2) {
    const dur  = tLaps[i];
    const wait = tLaps[i + 1];
    pours.push({
      pour_order: i / 2,
      duration_s: Math.round(dur.segment_ms / 1000),
      wait_s:     wait ? Math.round(wait.segment_ms / 1000) : 0,
    });
  }

  // 清空現有 pour rows，重新填入
  document.getElementById('pour-rows').innerHTML = '';
  pourCount = 0;

  pours.forEach((p, idx) => {
    if (idx === 0) {
      // 悶蒸
      addBloomRow();
      document.getElementById('pour-0-vol').value  = '';
      document.getElementById('pour-0-dur').value  = p.duration_s;
      document.getElementById('pour-0-wait').value = p.wait_s;
    } else {
      addPourRow();
      document.getElementById(`pour-${pourCount}-vol`).value  = '';
      document.getElementById(`pour-${pourCount}-dur`).value  = p.duration_s;
      document.getElementById(`pour-${pourCount}-wait`).value = p.wait_s;
    }
  });

  // 收起計時器
  document.getElementById('timer-panel').classList.remove('open');
}


// Grinding profiles are suggestions. Only a snapshot is stored on each brew.
const fieldNode = id => document.getElementById(id);
let machineError = '';
let machines = [], machineRevision = 0, machineRequest = 0, machinesReady = false;
let profileLabel = '', beanOptions = [], sourceMode = null, machineOptions = [], beanProfiles = [];
const sourceNames = {self:'自己磨',shop:'商家代磨',other:'其他'};
function grindSummary(g) {
  if (!g) return '';
  const m = g.grinder;
  const title = [sourceNames[g.source],g.label,m?.name,m?.model,g.shop,g.degree,g.note].filter(Boolean).join(' · ');
  const detail = m && [m.unit, m.direction==='coarser'?'數字越大越粗':m.direction==='finer'?'數字越大越細':'',m.burr,m.zero,m.note].filter(Boolean).join(' · ');
  return '<div class="grind-summary">'+escAttr(title)+(detail?'<details><summary>磨豆機設定</summary>'+escAttr(detail)+'</details>':'')+'</div>';
}
async function readMachines() {
  const request = ++machineRequest;
  machinesReady = false;
  machineError = '';
  machines = [];
  const res = await apiFetch(API+'/grinders');
  if (!res.ok) {
    const error = await res.json().catch(()=>null);
    throw new Error(error?.code==='V008_REQUIRED' ? '資料庫需更新至 V008' : '磨豆機載入失敗');
  }
  const data = await res.json();
  if (!Array.isArray(data?.items) || !Number.isSafeInteger(data.revision)) throw new Error('磨豆機資料格式錯誤');
  if (request !== machineRequest) return false;
  machines = data.items;
  machineRevision = data.revision;
  machinesReady = true;
  return true;
}
async function showMachines() {
  setView('view-machines');
  fieldNode('new-machine').disabled = true;
  fieldNode('machine-list').textContent = '載入中…';
  try { if (await readMachines()) renderMachines(); }
  catch (e) {
    fieldNode('machine-list').innerHTML = '<div class="error-msg">'+escAttr(e.message)+'</div><button class="bean-edit-btn" onclick="showMachines()">重試</button>';
  }
}
function renderMachines() {
  fieldNode('new-machine').disabled = !machinesReady;
  fieldNode('machine-list').innerHTML = machines.map((m,i)=>`
    <div class="setup-block"><strong>${escAttr(m.name)}${i===0?' · 常用':''}</strong>
    <p class="setup-hint">${escAttr([m.model,m.unit].filter(Boolean).join(' · '))}</p>
    <div class="setup-row">
      ${i?'<button class="bean-edit-btn" onclick="moveMachine('+i+')">設為常用</button>':''}
      <button class="bean-edit-btn" onclick="editMachine(${i})">編輯</button>
      <button class="bean-del-btn" onclick="moveMachine(${i},true)">移除</button>
    </div></div>`).join('') || '<div class="empty-state">尚無磨豆機</div>';
}
async function writeMachines(items) {
  const res = await apiFetch(API+'/grinders',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:machineRevision,items})});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '儲存失敗');
  machines = data.items;
  machineRevision = data.revision;
  renderMachines();
}
async function moveMachine(index,remove=false) {
  if (remove && !confirm('移除此磨豆機？過去的沖煮紀錄仍會保留。')) return;
  const next = machines.filter((_,i)=>i!==index);
  if (!remove) next.unshift(machines[index]);
  try { await writeMachines(next); } catch (e) { showToast(e.message); }
}
function editMachine(index=-1) {
  if (!machinesReady) return;
  const m = machines[index] || {};
  const dialog = fieldNode('machine-dialog');
  const input = (key,title,max=100) => `<label>${title}<input name="${key}" maxlength="${max}" value="${escAttr(m[key])}" ${key==='name'?'required':''}></label>`;
  dialog.innerHTML = `<form>
    <h2 id="machine-title" class="form-title">${index<0?'新增':'編輯'}磨豆機</h2>
    <div class="setup-grid">${input('name','顯示名稱 *',80)}${input('model','品牌／型號')}${input('unit','刻度單位（格、圈等）',20)}
    <label>數字越大<select name="direction"><option value="unknown">不清楚</option><option value="coarser">越粗</option><option value="finer">越細</option></select></label></div>
    <details class="setup-block"><summary>刀盤與校正（選填）</summary><div class="setup-grid">${input('burr','刀盤')}${input('zero','歸零點')}${input('note','器材備註',300)}</div></details>
    <p class="bean-edit-error" role="status"></p>
    <div class="bean-edit-btns"><button class="bean-save-btn">儲存</button><button type="button" class="bean-edit-cancel-btn" onclick="this.closest('dialog').close()">取消</button></div></form>`;
  const form = dialog.querySelector('form');
  form.elements.direction.value = m.direction || 'unknown';
  form.onsubmit = async event => {
    event.preventDefault();
    const item = Object.fromEntries(new FormData(form));
    item.id = m.id || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    const next = [...machines];
    next[index<0?next.length:index] = item;
    const submit = form.querySelector('.bean-save-btn');
    submit.disabled = true;
    try {
      await writeMachines(next);
      if (fieldNode('view-add').classList.contains('active')) fillMachineOptions(item);
      dialog.close();
    } catch(e) { form.querySelector('[role=status]').textContent = e.message; }
    finally { submit.disabled = false; }
  };
  dialog.showModal();
}
function fillMachineOptions(saved) {
  machineOptions = [...machines];
  let selected = saved ? machines.findIndex(m=>JSON.stringify(m)===JSON.stringify(saved)) : -1;
  if (saved && selected<0) selected = machineOptions.push(saved)-1;
  const sel = fieldNode('f-machine');
  const placeholder = !machinesReady ? (machineError || '載入失敗') : machines.length ? '未指定' : '尚無磨豆機';
  sel.disabled = !machinesReady && !saved;
  sel.innerHTML = '<option value="-1">'+escAttr(placeholder)+'</option>'+machineOptions.map((m,i)=>
    `<option value="${i}">${escAttr(m.name)}${i>=machines.length?'（原紀錄）':i===0?'（常用）':''}</option>`).join('');
  sel.value = String(selected);
  fieldNode('setting-label').textContent = saved?.unit ? '研磨設定（'+saved.unit+'）' : '研磨設定';
}
function changeMachine() {
  fieldNode('f-grind').value='';
  fillMachineOptions(machineOptions[fieldNode('f-machine').value]);
}
function renderGrinding(g,setting) {
  profileLabel = g?.label || '';
  sourceMode = g?.source || null;
  for (const mode of Object.keys(sourceNames)) fieldNode('g-'+mode).checked = sourceMode===mode;
  fieldNode('machine-label').hidden = sourceMode!=='self';
  fieldNode('quick-machine').hidden = sourceMode!=='self' || !machinesReady;
  fieldNode('shop-label').hidden = sourceMode!=='shop';
  fillMachineOptions(g?.grinder);
  fieldNode('f-shop').value = g?.shop || '';
  fieldNode('f-grind').value = setting ?? '';
  fieldNode('f-degree').value = g?.degree || '';
  fieldNode('f-grind-note').value = g?.note || '';
  fieldNode('grind-advanced').open = !!(g?.degree || g?.note);
}
function readGrinding() {
  const degree = fieldNode('f-degree').value;
  const note = fieldNode('f-grind-note').value.trim();
  if (!sourceMode && !degree && !note) return null;
  const g = {source:sourceMode || 'other',degree,note};
  if (profileLabel) g.label = profileLabel;
  if (sourceMode==='self') g.grinder = machineOptions[fieldNode('f-machine').value] || null;
  if (sourceMode==='shop') g.shop = fieldNode('f-shop').value.trim();
  return g;
}
function changeSource(source) {
  const select = fieldNode('f-profile');
  select.value = '';
  if (select.options?.length) select.options[0].textContent = '本次自訂';
  renderGrinding({source,grinder:source==='self'?machines[0]:null},sourceMode?null:fieldNode('f-grind').value);
}
function applyProfile(index) {
  const p = beanProfiles[index];
  renderGrinding(p?.source==='shop'?p:{source:'self',label:p?.label,grinder:machines[0]},p?.setting);
}
function selectBeanProfile(saved=null) {
  const bean = beanOptions.find(b=>b.id===Number(fieldNode('f-beans').value));
  beanProfiles = bean?.details?.profiles || [];
  fieldNode('profile-label').hidden = !beanProfiles.length;
  const sel = fieldNode('f-profile');
  sel.innerHTML = '<option value="">本次自訂</option>'+beanProfiles.map((p,i)=>
    `<option value="${i}">${escAttr([p.label,p.shop || sourceNames[p.source],p.setting].filter(Boolean).join(' · '))}${i===0?'（預設）':''}</option>`).join('');
  sel.value = saved || !beanProfiles.length ? '' : '0';
  if (saved?.grinding?.label && sel.options?.length) sel.options[0].textContent = saved.grinding.label+'（原紀錄）';
  if (saved) renderGrinding(saved.grinding,saved.grind);
  else applyProfile(sel.value);
}

window.coffeeAuth.start(loadList);
