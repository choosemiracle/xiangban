/* 香伴这一年 · 召集人后台（纯前端，依赖同源 Worker API） */
(() => {
  const $ = (id) => document.getElementById(id);
  const $$ = (sel) => [...document.querySelectorAll(sel)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    photos: [], duplicates: [], title: '香伴这一年', moderation: true,
    selected: new Set(), editing: null, dragId: null,
    show: { list: [], index: 0, playing: true, timer: null, tick: null, loop: true, effect: 'fade', interval: 5, activeLayer: 'a', music: false, idle: null },
  };

  function toast(msg, ms = 2800) {
    const el = $('toast'); el.textContent = msg; el.classList.remove('hidden');
    clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.add('hidden'), ms);
  }
  async function api(path, opts = {}) {
    const r = await fetch(path, { credentials: 'same-origin', ...opts });
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('权限不足'), { status: r.status });
    if (!r.ok) throw new Error('请求失败：' + r.status);
    return r.json();
  }
  async function jsonApi(path, method, body) {
    return api(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
  function fmtDate(s) {
    if (!s) return '';
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    return m ? `${m[1]}.${m[2]}.${m[3]}` : new Date(s).toLocaleDateString('zh-CN');
  }
  function fmtTime(s) {
    if (!s) return '';
    return new Date(s).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }
  function photoUrl(p) { return '/' + p.key; }
  function statusLabel(s) { return s === 'pending' ? '待审核' : s === 'rejected' ? '已驳回' : '已通过'; }
  function exportProgress(msg, pct) {
    const w = $('export-progress');
    if (msg === null) { w.classList.add('hidden'); return; }
    w.classList.remove('hidden');
    $('export-msg').textContent = msg;
    $('export-bar').style.width = (pct || 0) + '%';
  }
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function fetchBlob(url, onProgress) {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) throw new Error('无法读取 ' + url);
    if (!r.body || !onProgress) return await r.blob();
    const total = Number(r.headers.get('Content-Length')) || 0;
    const reader = r.body.getReader(), chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); loaded += value.length;
      if (total) onProgress(Math.round(loaded / total * 100));
    }
    return new Blob(chunks, { type: r.headers.get('Content-Type') || 'application/octet-stream' });
  }

  /* ---------- 登录与加载 ---------- */
  async function boot() {
    try {
      const me = await api('/api/me');
      if (!me.admin) { showLogin(me.mode); return; }
      $('login').classList.add('hidden'); $('app').classList.remove('hidden');
      await load();
      await initServerExport();
      if (new URLSearchParams(location.search).get('show') === '1') showStart();
    } catch (e) { showLogin('password'); }
  }
  function showLogin(mode) {
    $('app').classList.add('hidden'); $('login').classList.remove('hidden');
    const form = $('login-form');
    if (mode === 'gateway') {
      form.querySelector('input[type=password]').hidden = true;
      form.querySelector('button[type=submit]').hidden = true;
      $('login-msg').innerHTML = '本站点由召集人账号统一登录。<a href="/signin-with-chatgpt?return_to=%2Fadmin" style="color:var(--sage)">前往登录</a>';
    } else if (mode === 'none') {
      $('login-msg').textContent = '尚未配置管理员密码，请先在 Worker 设置 ADMIN_PASSWORD。';
    }
  }
  $('login-form').onsubmit = async (e) => {
    e.preventDefault();
    $('login-msg').textContent = '';
    try {
      const r = await jsonApi('/api/login', 'POST', { password: $('password').value });
      if (!r.ok) throw new Error(r.reason === 'rate_limited' ? '尝试过多，请稍后再试' : '密码不正确');
      $('password').value = '';
      await boot();
    } catch (err) { $('login-msg').textContent = err.message; }
  };
  $('logout').onclick = async () => { await api('/api/logout', { method: 'POST' }).catch(() => {}); location.reload(); };

  async function load() {
    const data = await api('/api/photos');
    state.photos = data.photos || [];
    state.duplicates = data.duplicates || [];
    state.title = data.title || '香伴这一年';
    state.moderation = data.moderation !== false;
    renderAll();
  }
  $('refresh').onclick = () => load().then(() => toast('已刷新')).catch((e) => toast(e.message));

  /* ---------- 筛选与展示 ---------- */
  function filtered() {
    const f = {
      status: $('f-status').value, featured: $('f-featured').value,
      author: $('f-author').value, range: $('f-shot-range').value,
      sort: $('f-sort').value, q: $('f-q').value.trim().toLowerCase(),
    };
    let list = state.photos.filter((p) => {
      if (f.status !== 'all' && p.status !== f.status) return false;
      if (f.featured === 'yes' && !p.featured) return false;
      if (f.featured === 'no' && p.featured) return false;
      if (f.author !== 'all' && (p.name || '匿名') !== f.author) return false;
      const year = new Date().getFullYear();
      if (f.range === 'undated' && p.shotAt) return false;
      if (f.range === 'this-year' && (!p.shotAt || fmtDate(p.shotAt).slice(0, 4) !== String(year))) return false;
      if (f.range === 'last-year' && (!p.shotAt || fmtDate(p.shotAt).slice(0, 4) !== String(year - 1))) return false;
      if (f.q && ![p.name, p.note, p.wish, p.key, fmtDate(p.shotAt)].join(' ').toLowerCase().includes(f.q)) return false;
      return true;
    });
    const comparators = {
      'shot-desc': (a, b) => String(b.shotAt || '').localeCompare(String(a.shotAt || '')),
      'shot-asc': (a, b) => String(a.shotAt || '9999').localeCompare(String(b.shotAt || '9999')),
      'submit-desc': (a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')),
      'submit-asc': (a, b) => String(a.submittedAt || '').localeCompare(String(b.submittedAt || '')),
      author: (a, b) => (a.name || '匿名').localeCompare(b.name || '匿名', 'zh-CN'),
    };
    if (comparators[f.sort]) list.sort(comparators[f.sort]);
    return list;
  }

  function renderAll() {
    const all = state.photos;
    const dupIds = new Set(state.duplicates.flat());
    $('stats').innerHTML = [
      ['收到的照片', all.length],
      ['待审核', all.filter((p) => p.status === 'pending').length],
      ['已通过', all.filter((p) => p.status === 'approved').length],
      ['精选', all.filter((p) => p.featured).length],
      ['疑似重复', dupIds.size],
    ].map(([label, n]) => `<div class="stat"><b>${n}</b><span>${label}</span></div>`).join('');

    const authors = [...new Set(all.map((p) => p.name || '匿名'))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const cur = $('f-author').value;
    $('f-author').innerHTML = '<option value="all">全部</option>' + authors.map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
    $('f-author').value = authors.includes(cur) ? cur : 'all';

    renderGallery();
    renderDupes();
  }

  function renderGallery() {
    const list = filtered();
    const dupIds = new Set(state.duplicates.flat());
    const g = $('gallery');
    g.innerHTML = list.map((p) => {
      const sel = state.selected.has(p.id);
      const badges = [
        `<span class="badge ${p.status}">${statusLabel(p.status)}</span>`,
        p.featured ? '<span class="badge featured">精选</span>' : '',
        dupIds.has(p.id) ? '<span class="badge dupe">疑似重复</span>' : '',
      ].join('');
      return `<article class="card ${sel ? 'selected' : ''}" data-id="${p.id}" draggable="true">
        <div class="pic"><img loading="lazy" src="${photoUrl(p)}" alt="照片">
          <div class="ph hidden">原图暂不支持预览</div>
          <label class="sel"><input type="checkbox" data-sel="${p.id}" ${sel ? 'checked' : ''}></label>
          <div class="badges">${badges}</div>
        </div>
        <div class="info">
          <div class="who"><span>${esc(p.name || '匿名')}</span><small>${fmtDate(p.shotAt) ? '拍摄 ' + fmtDate(p.shotAt) : '无拍摄时间'}</small></div>
          <p class="note">${esc(p.note) || '<span style="color:#aaa">无留言</span>'}</p>
          ${p.wish ? '<p class="wish">寄语：' + esc(p.wish) + '</p>' : ''}
          <div class="foot"><span>提交 ${fmtTime(p.submittedAt)}</span><span><button data-edit="${p.id}">编辑</button><button class="del" data-del="${p.id}">删除</button></span></div>
        </div></article>`;
    }).join('');
    g.querySelectorAll('img').forEach((img) => { img.onerror = () => { img.style.display = 'none'; img.parentElement.querySelector('.ph').classList.remove('hidden'); }; });
    $('empty').classList.toggle('hidden', list.length > 0);
    $('sel-count').textContent = state.selected.size ? '（' + state.selected.size + '）' : '';
    $('sort-hint').textContent = $('f-sort').value === 'order'
      ? '可拖拽卡片调整播放顺序' : '切回「手动排序」后可拖拽调整顺序';
  }

  function renderDupes() {
    const box = $('dupes');
    if (!state.duplicates.length) { box.innerHTML = '<h3>重复照片</h3><p class="hint">未发现内容相同的照片。</p>'; return; }
    const byId = new Map(state.photos.map((p) => [p.id, p]));
    box.innerHTML = '<h3>疑似重复照片 · ' + state.duplicates.length + ' 组</h3>' +
      state.duplicates.map((ids, gi) => '<div class="dupe-group">' +
        ids.map((id, i) => {
          const p = byId.get(id); if (!p) return '';
          return `<img src="${photoUrl(p)}" title="${esc(p.name || '匿名')} · ${fmtTime(p.submittedAt)}">` +
            `<span class="hint">${i === 0 ? '保留' : '重复'} · ${esc(p.name || '匿名')}<br>${fmtTime(p.submittedAt)}</span>`;
        }).join('') +
        `<span class="dupe-actions"><button class="btn small danger" data-dedupe="${gi}">仅保留第一张</button></span></div>`).join('');
  }

  ['f-status', 'f-featured', 'f-author', 'f-shot-range', 'f-sort', 'f-q'].forEach((id) => {
    $(id).addEventListener('input', renderGallery);
  });
  $('toggle-dupes').onclick = () => $('dupes').classList.toggle('hidden');
  $('select-all').onchange = (e) => {
    state.selected = e.target.checked ? new Set(filtered().map((p) => p.id)) : new Set();
    renderGallery();
  };

  $('gallery').addEventListener('change', (e) => {
    const id = e.target.dataset.sel;
    if (!id) return;
    if (e.target.checked) state.selected.add(id); else state.selected.delete(id);
    renderGallery();
  });
  $('gallery').addEventListener('click', async (e) => {
    const edit = e.target.dataset.edit, del = e.target.dataset.del;
    if (edit) { openEdit(state.photos.find((p) => p.id === edit)); return; }
    if (del) {
      const p = state.photos.find((x) => x.id === del);
      if (!p || !confirm('确定删除这张照片？此操作不可恢复。')) return;
      try { await api('/api/photos/' + del, { method: 'DELETE' }); await load(); toast('已删除'); }
      catch (err) { toast(err.message); }
    }
  });
  $('dupes').addEventListener('click', async (e) => {
    const gi = e.target.dataset.dedupe;
    if (gi === undefined) return;
    const ids = state.duplicates[Number(gi)].slice(1);
    if (!confirm('删除该组中 ' + ids.length + ' 张重复照片，仅保留第一张？')) return;
    try { await jsonApi('/api/batch', 'POST', { action: 'delete', ids }); await load(); toast('已清理重复照片'); }
    catch (err) { toast(err.message); }
  });

  /* ---------- 批量操作 ---------- */
  $$('[data-batch]').forEach((btn) => btn.onclick = async () => {
    const action = btn.dataset.batch;
    const ids = [...state.selected];
    if (!ids.length) { toast('请先勾选照片'); return; }
    if (action === 'delete' && !confirm('确定删除选中的 ' + ids.length + ' 张照片？此操作不可恢复。')) return;
    try {
      await jsonApi('/api/batch', 'POST', { action, ids });
      state.selected.clear(); $('select-all').checked = false;
      await load(); toast('已处理 ' + ids.length + ' 张');
    } catch (err) { toast(err.message); }
  });

  /* ---------- 拖拽排序 ---------- */
  $('gallery').addEventListener('dragstart', (e) => {
    const card = e.target.closest('.card'); if (!card) return;
    state.dragId = card.dataset.id; card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', state.dragId);
  });
  $('gallery').addEventListener('dragend', () => { state.dragId = null; $$('.card').forEach((c) => c.classList.remove('dragging', 'dragover')); });
  $('gallery').addEventListener('dragover', (e) => {
    const card = e.target.closest('.card');
    if (!card || !state.dragId || card.dataset.id === state.dragId) return;
    e.preventDefault(); $$('.card.dragover').forEach((c) => c.classList.remove('dragover'));
    card.classList.add('dragover');
  });
  $('gallery').addEventListener('drop', async (e) => {
    const card = e.target.closest('.card');
    if (!card || !state.dragId) return;
    e.preventDefault();
    if ($('f-sort').value !== 'order') { toast('请先切回「手动排序」'); return; }
    const from = state.dragId, to = card.dataset.id;
    const ids = filtered().map((p) => p.id);
    const a = ids.indexOf(from), b = ids.indexOf(to);
    if (a < 0 || b < 0 || a === b) return;
    ids.splice(a, 1); ids.splice(b, 0, from);
    try { await jsonApi('/api/batch', 'POST', { action: 'reorder', ids }); await load(); toast('顺序已保存'); }
    catch (err) { toast(err.message); }
  });

  /* ---------- 编辑弹窗 ---------- */
  function openEdit(p) {
    if (!p) return;
    state.editing = p;
    $('e-name').value = p.name || '';
    $('e-note').value = p.note || '';
    $('e-wish').value = p.wish || '';
    $('e-shot').value = p.shotAt || '';
    $('e-status').value = p.status;
    $('e-featured').checked = !!p.featured;
    $('e-meta').textContent = (p.width && p.height ? p.width + '×' + p.height + ' · ' : '') +
      (p.size ? (p.size / 1024 / 1024).toFixed(1) + ' MB · ' : '') + '提交 ' + fmtTime(p.submittedAt);
    $('modal').classList.remove('hidden');
  }
  $('modal-close').onclick = () => $('modal').classList.add('hidden');
  $('modal').onclick = (e) => { if (e.target === $('modal')) $('modal').classList.add('hidden'); };
  $('e-save').onclick = async () => {
    const p = state.editing; if (!p) return;
    let shot = $('e-shot').value.trim();
    if (shot && !/^\d{4}-\d{2}-\d{2}/.test(shot)) { toast('拍摄时间格式应为 YYYY-MM-DD'); return; }
    try {
      await jsonApi('/api/photos/' + p.id, 'PATCH', {
        name: $('e-name').value, note: $('e-note').value, wish: $('e-wish').value,
        status: $('e-status').value, featured: $('e-featured').checked, shotAt: shot,
      });
      $('modal').classList.add('hidden'); await load(); toast('已保存');
    } catch (err) { toast(err.message); }
  };
  $('e-delete').onclick = async () => {
    const p = state.editing; if (!p || !confirm('确定删除这张照片？')) return;
    try { await api('/api/photos/' + p.id, { method: 'DELETE' }); $('modal').classList.add('hidden'); await load(); toast('已删除'); }
    catch (err) { toast(err.message); }
  };

  /* ---------- 全屏轮播 ---------- */
  const show = state.show;
  function showList() {
    const chosen = state.photos.filter((p) => state.selected.has(p.id));
    const source = chosen.length ? chosen : state.photos.filter((p) => p.status === 'approved');
    return source.length ? source : state.photos.filter((p) => p.status !== 'rejected');
  }
  const layerA = $('layer-a'), layerB = $('layer-b');
  function showStep(delta) {
    if (!show.list.length) return;
    show.index = (show.index + delta + show.list.length) % show.list.length;
    const p = show.list[show.index], next = show.activeLayer === 'a' ? layerB : layerA;
    const prev = show.activeLayer === 'a' ? layerA : layerB;
    const img = next.querySelector('img');
    img.className = 'slide-img kb';
    img.style.setProperty('--kb-dur', (show.interval + 3) + 's');
    img.style.animationPlayState = show.playing ? 'running' : 'paused';
    img.onerror = () => { img.classList.remove('kb'); img.alt = '照片加载失败'; };
    img.src = photoUrl(p);
    if (show.effect === 'fade') { next.classList.add('active'); prev.classList.remove('active'); }
    else { prev.classList.remove('active'); next.classList.add('active'); }
    show.activeLayer = show.activeLayer === 'a' ? 'b' : 'a';
    $('slide-caption').querySelector('.note').textContent = p.note || '';
    $('slide-caption').querySelector('.author').textContent = [p.name || '匿名', p.shotAt ? fmtDate(p.shotAt) : ''].filter(Boolean).join(' · ');
    $('slide-count').textContent = (show.index + 1) + ' / ' + show.list.length;
    $('slide-bar').style.transition = 'none'; $('slide-bar').style.width = '0%';
    requestAnimationFrame(() => {
      $('slide-bar').style.transition = 'width ' + show.interval + 's linear';
      $('slide-bar').style.width = '100%';
    });
    preload(show.index + 1);
  }
  function preload(i) {
    const p = show.list[(i + show.list.length) % show.list.length];
    if (p) { const im = new Image(); im.src = photoUrl(p); }
  }
  function showSchedule() {
    clearInterval(show.timer);
    if (!show.playing) return;
    show.timer = setInterval(() => {
      if (show.index >= show.list.length - 1 && !show.loop) { showPause(); return; }
      showStep(1);
    }, show.interval * 1000);
  }
  function showPause() {
    show.playing = false; clearInterval(show.timer);
    $('slide-play').textContent = '播放';
    $$('#slideshow .slide-img').forEach((i) => { i.style.animationPlayState = 'paused'; });
  }
  function showPlay() {
    show.playing = true; $('slide-play').textContent = '暂停';
    $$('#slideshow .slide-img').forEach((i) => { i.style.animationPlayState = 'running'; });
    showSchedule();
  }
  function showStart() {
    show.list = showList();
    if (!show.list.length) { toast('暂无可放映的照片，请先审核通过若干照片'); return; }
    show.index = 0; show.interval = Number($('show-interval').value) || 5;
    show.effect = $('show-effect').value;
    $('slideshow').classList.remove('hidden'); $('slideshow').focus();
    layerA.classList.add('active'); layerB.classList.remove('active'); show.activeLayer = 'a';
    showPlay(); showStep(0);
  }
  function showStop() {
    showPause(); $('slideshow').classList.add('hidden');
    $('slide-audio').pause();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  $('start-show').onclick = () => { $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === 'export')); $('tab-photos').classList.add('hidden'); $('tab-export').classList.remove('hidden'); showStart(); };
  $('show-start').onclick = showStart;
  $('slide-close').onclick = showStop;
  $('slide-prev').onclick = () => showStep(-1);
  $('slide-next').onclick = () => showStep(1);
  $('slide-play').onclick = () => show.playing ? showPause() : showPlay();
  $('slide-loop').onclick = () => { show.loop = !show.loop; $('slide-loop').textContent = '循环：' + (show.loop ? '开' : '关'); };
  $('slide-music').onclick = () => {
    const a = $('slide-audio');
    if (show.music) { a.pause(); show.music = false; $('slide-music').textContent = '音乐：关'; return; }
    if (!a.src) { toast('请先在「回忆展映与导出」中选择背景音乐'); return; }
    a.play().then(() => { show.music = true; $('slide-music').textContent = '音乐：开'; }).catch(() => toast('浏览器阻止了自动播放，请再点一次'));
  };
  $('slide-fs').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else $('slideshow').requestFullscreen?.().catch(() => toast('当前环境不支持全屏'));
  };
  $('bgm-file').onchange = (e) => {
    const f = e.target.files[0]; if (!f) return;
    $('slide-audio').src = URL.createObjectURL(f);
    toast('背景音乐已就绪，放映时点「音乐」开启');
  };
  $('slideshow').addEventListener('mousemove', () => {
    $('slideshow').classList.remove('idle');
    clearTimeout(show.idle);
    if (show.playing) show.idle = setTimeout(() => $('slideshow').classList.add('idle'), 3200);
  });
  document.addEventListener('keydown', (e) => {
    if ($('slideshow').classList.contains('hidden') || !$('modal').classList.contains('hidden')) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); showStep(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); showStep(-1); }
    else if (e.key === ' ') { e.preventDefault(); show.playing ? showPause() : showPlay(); }
    else if (e.key === 'Escape') showStop();
    else if (e.key === 'f' || e.key === 'F') $('slide-fs').click();
    else if (e.key === 'l' || e.key === 'L') $('slide-loop').click();
    else if (e.key === 'm' || e.key === 'M') $('slide-music').click();
  });

  /* ---------- 标签页 ---------- */
  $$('.tab').forEach((t) => t.onclick = () => {
    $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
    $('tab-photos').classList.toggle('hidden', t.dataset.tab !== 'photos');
    $('tab-export').classList.toggle('hidden', t.dataset.tab !== 'export');
  });

  /* ---------- 通用：计算等比尺寸（不裁切） ---------- */
  async function imageSize(p, blob) {
    if (p.width && p.height) return { w: p.width, h: p.height };
    try {
      const url = URL.createObjectURL(blob);
      const img = new Image(); img.src = url;
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
      const d = { w: img.naturalWidth, h: img.naturalHeight }; URL.revokeObjectURL(url); return d;
    } catch { return { w: 4, h: 3 }; }
  }
  function fit(w, h, maxW, maxH) {
    const s = Math.min(maxW / w, maxH / h);
    return { w: w * s, h: h * s };
  }
  function toDataUrl(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob);
    });
  }
  function exportScope() {
    const approvedOnly = state.photos.filter((p) => p.status === 'approved');
    return approvedOnly.length ? approvedOnly : state.photos.filter((p) => p.status !== 'rejected');
  }

  /* ---------- PPTX 导出 ---------- */
  $('do-ppt').onclick = async () => {
    let list = exportScope();
    if ($('ppt-featured').checked) list = list.filter((p) => p.featured);
    if (!list.length) { toast('没有可导出的照片'); return; }
    if (typeof PptxGenJS === 'undefined') { toast('PPTX 组件未加载'); return; }
    exportProgress('正在生成 PPTX…', 0);
    try {
      const pptx = new PptxGenJS();
      pptx.layout = 'LAYOUT_16x9';
      pptx.author = '香伴觉知空间';
      pptx.subject = state.title;
      const W = 13.333, H = 7.5;
      const cover = pptx.addSlide();
      cover.background = { color: 'F7F5EE' };
      cover.addText('香伴觉知空间', { x: 1, y: 1.6, w: 11.3, h: 0.5, fontSize: 14, fontFace: 'Songti SC', color: '405B38', charSpacing: 6, align: 'center' });
      cover.addText(state.title, { x: 1, y: 2.3, w: 11.3, h: 1.4, fontSize: 46, fontFace: 'Songti SC', color: '2C3027', align: 'center', charSpacing: 8 });
      cover.addShape(pptx.ShapeType.line, { x: 5.9, y: 4.0, w: 1.5, h: 0, line: { color: 'B08B4F', width: 1 } });
      cover.addText('一炷香、一幅字、一杯茶、一顿饭、一次围坐、一个欢笑的瞬间', { x: 1, y: 4.4, w: 11.3, h: 0.7, fontSize: 16, fontFace: 'Songti SC', color: '787B70', align: 'center', charSpacing: 3 });
      cover.addText(String(new Date().getFullYear()), { x: 1, y: 6.3, w: 11.3, h: 0.4, fontSize: 12, color: '9A9C92', align: 'center' });

      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        exportProgress('正在排版第 ' + (i + 1) + ' / ' + list.length + ' 张…', Math.round(i / list.length * 90));
        const blob = await fetchBlob(photoUrl(p));
        const dim = await imageSize(p, blob);
        const box = fit(dim.w, dim.h, 10.6, 4.85);
        const slide = pptx.addSlide();
        slide.background = { color: 'F7F5EE' };
        slide.addImage({ data: await toDataUrl(blob), x: (W - box.w) / 2, y: 0.45 + (4.85 - box.h) / 2, w: box.w, h: box.h });
        if (p.note) slide.addText(p.note, { x: 1.2, y: 5.55, w: 10.9, h: 1.15, fontSize: 20, fontFace: 'Songti SC', color: '2C3027', align: 'center', valign: 'mid', breakLine: false });
        const by = [p.name || '匿名', p.shotAt ? fmtDate(p.shotAt) : ''].filter(Boolean).join('  ·  ');
        slide.addText(by, { x: 1.2, y: 6.8, w: 10.9, h: 0.35, fontSize: 11, fontFace: 'Songti SC', color: '8B8D83', align: 'center', charSpacing: 2 });
      }
      const end = pptx.addSlide();
      end.background = { color: 'F7F5EE' };
      end.addText('谢谢你，让这一年有迹可循', { x: 1, y: 3.0, w: 11.3, h: 1.0, fontSize: 30, fontFace: 'Songti SC', color: '405B38', align: 'center', charSpacing: 6 });
      end.addText('香伴觉知空间', { x: 1, y: 4.3, w: 11.3, h: 0.5, fontSize: 13, color: '9A9C92', align: 'center', charSpacing: 4 });
      await pptx.writeFile({ fileName: state.title + '.pptx' });
      exportProgress('PPTX 已生成', 100);
      setTimeout(() => exportProgress(null), 1800);
    } catch (err) { exportProgress(null); toast('PPTX 生成失败：' + err.message, 4000); }
  };

  /* ---------- ZIP 与清单 ---------- */
  function csvEscape(v) {
    const s = String(v ?? '');
    return '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
  }
  function manifestCsv(list) {
    const head = ['文件名', '署名', '寄语', '留言', '拍摄时间', '提交时间', '审核状态', '精选'];
    const rows = list.map((p) => [p.key.slice(7), p.name || '匿名', p.wish || '', p.note, p.shotAt || '',
      p.submittedAt ? new Date(p.submittedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '',
      p.status, p.featured ? '是' : '否'].map(csvEscape).join(','));
    return '\uFEFF' + head.map(csvEscape).join(',') + '\r\n' + rows.join('\r\n');
  }
  async function zipPhotos(list, opts = {}) {
    if (typeof JSZip === 'undefined') throw new Error('ZIP 组件未加载');
    const zip = new JSZip();
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      exportProgress('正在打包 ' + (i + 1) + ' / ' + list.length + ' 张…', Math.round(i / list.length * (opts.bundle ? 70 : 95)));
      const blob = await fetchBlob(photoUrl(p));
      zip.file('photos/' + p.key.slice(7), blob, { compression: 'STORE' });
    }
    const manifest = {
      title: state.title, exportedAt: new Date().toISOString(),
      photos: list.map((p) => ({
        file: 'photos/' + p.key.slice(7), name: p.name, author: p.name || '匿名', note: p.note, wish: p.wish || '',
        shotAt: p.shotAt, submittedAt: p.submittedAt, status: p.status, featured: p.featured,
        width: p.width, height: p.height, sha256: p.sha256,
      })),
    };
    zip.file('manifest.json', JSON.stringify(manifest, null, 2));
    zip.file('manifest.csv', manifestCsv(list));
    if (opts.bundle) {
      zip.file('README.txt', opts.bundle);
    }
    return await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 1 } },
      (meta) => { if (meta.percent > 90) exportProgress('正在压缩归档…', meta.percent); });
  }
  $('do-zip').onclick = async () => {
    const list = $('zip-all').checked ? state.photos : exportScope();
    if (!list.length) { toast('没有可打包的照片'); return; }
    exportProgress('准备打包…', 0);
    try { download(await zipPhotos(list), state.title + '-原图归档.zip'); exportProgress(null); toast('ZIP 已开始下载'); }
    catch (err) { exportProgress(null); toast('打包失败：' + err.message, 4000); }
  };

  /* ---------- PDF 纪念册（打印排版） ---------- */
  $('do-book').onclick = async () => {
    let list = exportScope();
    if ($('book-featured').checked) list = list.filter((p) => p.featured);
    if (!list.length) { toast('没有可收录的照片'); return; }
    const book = $('book');
    book.innerHTML = `<div class="book-page book-cover"><div class="c-mark">香伴觉知空间</div><h1>${esc(state.title)}</h1><div class="rule"></div><p>一炷香、一幅字、一杯茶、一顿饭、一次围坐、一个欢笑的瞬间。<br>把这一年，轻轻收进纸里。</p><div class="c-foot">${new Date().getFullYear()} · 集体记忆纪念册</div></div>` +
      list.map((p, i) => `<div class="book-page book-item"><div class="img-wrap"><img src="${photoUrl(p)}" alt=""></div><div class="cap"><p class="note">${esc(p.note || '')}</p><p class="by">${esc(p.name || '匿名')}${p.shotAt ? ' · ' + fmtDate(p.shotAt) : ''}</p></div><span class="pg">${i + 2}</span></div>`).join('') +
      `<div class="book-page book-end"><h2>谢谢你<br>让这一年有迹可循</h2><p>香伴觉知空间 · ${new Date().getFullYear()}</p></div>`;
    book.classList.remove('hidden');
    await Promise.all([...book.images].map((img) => img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = r; })));
    toast('纪念册已排版，请在打印窗口选择「存储为 PDF」', 4000);
    setTimeout(() => window.print(), 300);
  };
  window.addEventListener('afterprint', () => $('book').classList.add('hidden'));

  /* ---------- 视频工程包（FFmpeg CLI） ---------- */
  $('do-videobundle').onclick = async () => {
    const list = exportScope();
    if (!list.length) { toast('没有可导出的照片'); return; }
    const aspect = $('video-aspect').value, interval = $('video-interval').value;
    const bgm = $('video-bgm').files[0];
    const cmd = `python3 tools/export/export.py --bundle xiangban-video.zip --aspect ${aspect.replace(':', '')} --interval ${interval}${bgm ? ' --bgm ' + bgm.name : ''} --out 香伴这一年.mp4`;
    $('video-cmd').textContent = '在解压后的工程包目录执行：\n' + cmd;
    exportProgress('正在生成视频工程包…', 0);
    try {
      const readme = [
        '香伴这一年 · 视频工程包',
        '========================',
        '包含已审核照片（photos/）、署名与留言清单（manifest.json / manifest.csv）。',
        '生成 1080P MP4（需 Python 3.9+、Pillow、FFmpeg）：',
        '  pip install -r requirements.txt',
        '  ' + cmd,
        '可选：--pdf 香伴这一年纪念册.pdf 同时生成可打印的 PDF 纪念册。',
        '背景音乐：把音频文件放在本目录，通过 --bgm 指定文件名；无音乐则静音成片。',
        '',
      ].join('\n');
      const blob = await zipPhotos(list, { bundle: readme });
      if (bgm) {
        // 支持直接把选中的背景音乐一起放进工程包
        const zip = await JSZip.loadAsync(blob);
        zip.file(bgm.name, await bgm.arrayBuffer());
        const merged = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
        download(merged, 'xiangban-video.zip');
      } else download(blob, 'xiangban-video.zip');
      exportProgress(null); toast('视频工程包已下载，按页面下方命令生成 MP4', 4000);
    } catch (err) { exportProgress(null); toast('生成失败：' + err.message, 4000); }
  };

  /* ---------- 自托管服务端导出（MP4 / PDF） ---------- */
  async function initServerExport() {
    try {
      const r = await api('/api/export/bgm');
      const box = $('server-export');
      if (!box || !r) return;
      box.classList.remove('hidden');
      const sel = $('server-bgm');
      sel.replaceChildren(new Option('无音乐', ''));
      for (const f of r.bgm || []) sel.append(new Option(f, f));
      const run = async (kind) => {
        const aspect = $('video-aspect').value, interval = $('video-interval').value;
        exportProgress('服务器正在生成' + (kind === 'pdf' ? ' PDF 纪念册' : ' MP4 视频') + '…', 5);
        try {
          const job = await jsonApi('/api/export/job', 'POST', {
            kind, aspect, interval, bgm: sel.value, scope: 'approved',
          });
          for (let i = 0; i < 600; i++) {
            await new Promise((r) => setTimeout(r, 2000));
            const st = await api('/api/export/job/' + job.job.id);
            if (st.job.status === 'done') {
              exportProgress('已生成，开始下载', 100);
              setTimeout(() => exportProgress(null), 1500);
              location.href = '/api/export/job/' + job.job.id + '/' + (kind === 'pdf' ? 'pdf' : 'video');
              return;
            }
            if (st.job.status === 'error') throw new Error(st.job.error || '生成失败');
            exportProgress('服务器正在处理…（约需几十秒至几分钟，可保持页面打开）', Math.min(95, 10 + i));
          }
          throw new Error('等待超时');
        } catch (err) { exportProgress(null); toast('服务端导出失败：' + err.message, 5000); }
      };
      $('do-server-video').onclick = () => run('video');
      $('do-server-pdf').onclick = () => run('pdf');
    } catch { /* 非自托管部署不显示服务端导出按钮 */ }
  }

  boot();
})();
