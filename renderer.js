// Kernelord runtime — runs inside the Discord page (main world).
(() => {
  const N = window.KernelordNative;
  const plugins = new Map();
  let settings = { plugins: {}, themes: {}, onlineThemes: '' };
  const running = new Set();

  const css = (id, text) => {
    let el = document.getElementById(id);
    if (!el) { el = document.createElement('style'); el.id = id; document.head.appendChild(el); }
    el.textContent = text;
  };
  const rmCss = (id) => document.getElementById(id)?.remove();
  const save = (patch) => N.setSettings(patch).then((s) => { settings = s; });

  // ---------- Plugin API ----------
  function definePlugin(p) {
    if (!p || !p.name) throw new Error('Plugin needs a name');
    plugins.set(p.name, p);
  }
  function enabled(p) { return p.name in settings.plugins ? settings.plugins[p.name] : !!p.enabledByDefault; }
  function startPlugin(p) {
    if (running.has(p.name)) return;
    try { if (p.css) css('kn-plugin-' + p.name, p.css); p.start && p.start(); running.add(p.name); }
    catch (e) { console.error('[Kernelord] start failed', p.name, e); }
  }
  function stopPlugin(p) {
    if (!running.has(p.name)) return;
    try { p.stop && p.stop(); } catch (e) { console.error(e); }
    rmCss('kn-plugin-' + p.name); running.delete(p.name);
  }
  async function setPlugin(p, on) {
    await save({ plugins: { ...settings.plugins, [p.name]: on } });
    on ? startPlugin(p) : stopPlugin(p);
  }

  // ---------- Themes ----------
  async function applyThemes() {
    const local = await N.listThemes();
    document.querySelectorAll('[id^="kn-theme-"]').forEach((e) => e.remove());
    for (const t of local) if (settings.themes[t.file] !== false) css('kn-theme-' + t.file, t.css);
    const urls = (settings.onlineThemes || '').split('\n').map((s) => s.trim()).filter((s) => /^https:\/\//.test(s));
    if (urls.length) css('kn-theme-online', urls.map((u) => `@import url("${u}");`).join('\n'));
    return local;
  }

  // ---------- Built-in plugins ----------
  definePlugin({
    name: 'ShareAudioFix', enabledByDefault: true,
    description: 'Partilha de ecrã: evita eco do áudio da chamada e aplica a resolução/fps escolhidos no seletor.',
    authors: 'Kernel Productions',
    start() {
      const MDP = MediaDevices.prototype, TP = MediaStreamTrack.prototype, RS = RTCRtpSender.prototype;
      if (MDP.__knOrig) return;
      const isDisp = (t) => !!t && t.kind === 'video' && (t.__knQ || (t.getSettings && t.getSettings().displaySurface));
      const qOf = (t) => t.__knQ || window.__knStream; // resolution/fps picked in the Kernel picker
      const lock = (q, cs = {}) => ({ ...cs, frameRate: { ideal: q.fps, max: q.fps },
        ...(q.source ? {} : { width: { ideal: q.width, max: q.width }, height: { ideal: q.height, max: q.height } }) });
      const log = (...a) => { (window.__knLog = window.__knLog || []).push(a.join(' ')); console.log('[Kernelord]', ...a); };

      // 1) capture request (patched on the prototype so cached references / any caller is covered)
      MDP.__knOrig = MDP.getDisplayMedia;
      MDP.getDisplayMedia = function (c = {}) {
        const q = window.__knStream;
        if (q) {
          const v = typeof c.video === 'object' ? c.video : {};
          c = { ...c, video: { ...v, ...lock(q) } };
        }
        if (c && c.audio) {
          const a = typeof c.audio === 'object' ? c.audio : {};
          c = { ...c, audio: { ...a, restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false } };
        }
        return MDP.__knOrig.call(this, c).then((stream) => {
          const vt = stream.getVideoTracks()[0];
          if (q && vt) {
            vt.__knQ = q;
            try { vt.contentHint = q.fps >= 60 ? 'motion' : 'detail'; } catch {}
            vt.applyConstraints(lock(q)).catch((e) => log('applyConstraints failed', e.message));
            // what we actually got, shown a few seconds after the share starts (for troubleshooting)
            setTimeout(() => { const s = vt.getSettings(); toast(`Partilha: ${s.width}x${s.height} @ ${Math.round(s.frameRate)}fps (pedido ${q.height}p@${q.fps})`); }, 4000);
          }
          return stream;
        });
      };

      // 2) Discord re-applies its own preset with applyConstraints: keep ours (works on clones too)
      TP.__knApply = TP.applyConstraints;
      TP.applyConstraints = function (cs) {
        if (isDisp(this)) { const q = qOf(this); if (q) { this.__knQ = q; return TP.__knApply.call(this, lock(q, cs)); } }
        return TP.__knApply.call(this, cs);
      };
      TP.__knClone = TP.clone;
      TP.clone = function () { const c = TP.__knClone.call(this); if (this.__knQ) c.__knQ = this.__knQ; return c; };

      // 3) the encoder: Discord caps maxFramerate / downscales through RTCRtpSender.setParameters
      RS.__knSet = RS.setParameters;
      RS.setParameters = function (p) {
        const t = this.track;
        if (isDisp(t) && p && Array.isArray(p.encodings)) {
          const q = qOf(t);
          if (q) {
            const want = Math.round(Math.min(25e6, Math.max(2.5e6, q.height * q.width * q.fps * 0.09)));
            log('setParameters before:', JSON.stringify(p.encodings));
            p.encodings.forEach((e) => { e.maxFramerate = q.fps; e.scaleResolutionDownBy = 1; if (!e.maxBitrate || e.maxBitrate < want) e.maxBitrate = want; });
          }
        }
        return RS.__knSet.call(this, p);
      };
    },
    stop() {
      const MDP = MediaDevices.prototype, TP = MediaStreamTrack.prototype, RS = RTCRtpSender.prototype;
      if (MDP.__knOrig) { MDP.getDisplayMedia = MDP.__knOrig; delete MDP.__knOrig; }
      if (TP.__knApply) { TP.applyConstraints = TP.__knApply; delete TP.__knApply; }
      if (TP.__knClone) { TP.clone = TP.__knClone; delete TP.__knClone; }
      if (RS.__knSet) { RS.setParameters = RS.__knSet; delete RS.__knSet; }
    }
  });
  definePlugin({
    name: 'ModoLeve',
    description: 'Menos CPU/GPU com muitas conversas: só desenha mensagens visíveis e remove efeitos de desfoque.',
    authors: 'Kernel Productions',
    css: `
      li[id^="chat-messages-"] { content-visibility: auto; contain-intrinsic-size: auto 60px; }
      * { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
      [class*="scroller"] { overscroll-behavior: contain; }
    `
  });
  definePlugin({
    name: 'HideGiftButton', description: 'Esconde o botão de oferecer presentes (Nitro) na caixa de mensagem.', authors: 'Kernel Productions',
    css: '[aria-label*="gift" i][role="button"], button[aria-label*="gift" i] { display:none !important; }'
  });
  definePlugin({
    name: 'KernelAccent', description: 'Tom roxo/azul Kernel nos botões e destaques.', authors: 'Kernel Productions',
    css: ':root { --brand-500:#7a5cff; --brand-560:#6a4df0; --brand-600:#5b3fe0; --button-filled-brand-background:#7a5cff; --button-filled-brand-background-hover:#6a4df0; }'
  });

  // ---------- Settings UI ----------
  const UI_CSS = `
  #kn-panel { position:fixed; top:0; right:0; bottom:0; z-index:9999; background:var(--background-primary,#313338); color:var(--text-normal,#dbdee1); overflow:auto; padding:60px 40px 80px; font-family:inherit; }
  #kn-panel h2 { font-size:20px; color:var(--header-primary,#f2f3f5); margin:0 0 16px; }
  .kn-tabs { display:flex; gap:8px; margin-bottom:20px; border-bottom:1px solid var(--background-modifier-accent,#3f4147); }
  .kn-tab { padding:8px 14px; cursor:pointer; border-bottom:2px solid transparent; color:var(--interactive-normal,#b5bac1); font-weight:600; }
  .kn-tab.on { color:var(--header-primary,#fff); border-color:#7a5cff; }
  .kn-card { display:flex; align-items:center; gap:16px; padding:14px 16px; margin-bottom:10px; border-radius:8px; background:var(--background-secondary,#2b2d31); }
  .kn-card .t { flex:1; } .kn-card b { color:var(--header-primary,#fff); display:block; margin-bottom:2px; }
  .kn-card small { color:var(--text-muted,#949ba4); }
  .kn-sw { width:40px; height:24px; border-radius:12px; background:#80848e; position:relative; cursor:pointer; flex:none; transition:.15s; }
  .kn-sw::after { content:""; position:absolute; top:3px; left:3px; width:18px; height:18px; border-radius:50%; background:#fff; transition:.15s; }
  .kn-sw.on { background:#23a55a; } .kn-sw.on::after { left:19px; }
  .kn-btn { padding:8px 16px; border:0; border-radius:4px; background:#7a5cff; color:#fff; font-weight:600; cursor:pointer; margin:0 8px 10px 0; }
  .kn-in { width:100%; min-height:90px; padding:10px; border-radius:4px; border:0; background:var(--background-tertiary,#1e1f22); color:inherit; font-family:monospace; }
  .kn-search { width:100%; padding:10px; margin-bottom:14px; border-radius:4px; border:0; background:var(--background-tertiary,#1e1f22); color:inherit; }
  `;

  function el(tag, props = {}, ...kids) {
    const e = Object.assign(document.createElement(tag), props);
    kids.flat().forEach((k) => e.append(k));
    return e;
  }
  function toggle(on, onClick) {
    const s = el('div', { className: 'kn-sw' + (on ? ' on' : '') });
    s.onclick = async () => { const v = !s.classList.contains('on'); s.classList.toggle('on', v); await onClick(v); };
    return s;
  }
  const card = (title, desc, sw) => el('div', { className: 'kn-card' }, el('div', { className: 't' }, el('b', { textContent: title }), el('small', { textContent: desc })), sw);

  const TABS = {
    Plugins(body) {
      const q = el('input', { className: 'kn-search', placeholder: 'Procurar plugins...' });
      const list = el('div');
      const draw = () => {
        list.textContent = '';
        [...plugins.values()].filter((p) => (p.name + p.description).toLowerCase().includes(q.value.toLowerCase()))
          .forEach((p) => list.append(card(p.name, `${p.description || ''}${p.authors ? '  —  ' + p.authors : ''}`, toggle(enabled(p), (v) => setPlugin(p, v)))));
      };
      q.oninput = draw; draw();
      body.append(q, list, el('button', { className: 'kn-btn', textContent: 'Abrir pasta de plugins', onclick: () => N.openFolder('plugins') }),
        el('small', { textContent: ' Plugins de utilizador (.js) vão para essa pasta. Reinicia para carregar.' }));
    },
    async Themes(body) {
      const local = await applyThemes();
      body.append(el('button', { className: 'kn-btn', textContent: 'Abrir pasta de temas', onclick: () => N.openFolder('themes') }));
      if (!local.length) body.append(el('p', { textContent: 'Nenhum tema local. Coloca ficheiros .css na pasta de temas.' }));
      local.forEach((t) => body.append(card(t.file, 'Tema local', toggle(settings.themes[t.file] !== false, async (v) => { await save({ themes: { ...settings.themes, [t.file]: v } }); applyThemes(); }))));
      const ta = el('textarea', { className: 'kn-in', value: settings.onlineThemes || '', placeholder: 'Links de temas online (https://...css), um por linha' });
      ta.onchange = async () => { await save({ onlineThemes: ta.value }); applyThemes(); };
      body.append(el('h2', { textContent: 'Temas online' }), ta);
    },
    Settings(body) {
      const row = (key, title, desc) => body.append(card(title, desc, toggle(!!settings[key], (v) => save({ [key]: v }))));
      row('minimizeToTray', 'Minimizar para a bandeja', 'Fechar a janela mantém a app a correr.');
      row('startMinimized', 'Iniciar minimizado', 'Abre direto na bandeja.');
      row('splash', 'Ecrã de carregamento', 'Mostra o splash do Kernel ao iniciar.');
      row('openAtLogin', 'Iniciar com o Windows', 'Abre o Kernel Discord quando entras no PC.');
      row('hardwareAcceleration', 'Aceleração por hardware', 'Precisa de reiniciar para ter efeito.');
      body.append(el('button', { className: 'kn-btn', textContent: 'Reiniciar agora', onclick: () => N.relaunch() }));

      // --- GitHub updates ---
      body.append(el('h2', { textContent: 'Atualizações (GitHub)', style: 'margin-top:28px' }));
      row('autoUpdate', 'Procurar atualizações ao abrir', 'Descarrega o Kernelord e plugins novos do GitHub sempre que abres a app.');
      const repo = el('input', { className: 'kn-search', placeholder: 'dono/repositorio  (ex: kernelproductions/kernel)', value: settings.updateRepo || '' });
      repo.onchange = () => save({ updateRepo: repo.value.trim() });
      const status = el('p', { style: 'color:var(--text-muted,#949ba4)' });
      const showStatus = (s) => {
        status.textContent = !s.repo ? 'Sem repositório configurado.'
          : s.error ? 'Erro: ' + s.error
          : s.updated.length ? 'Atualizado: ' + s.updated.join(', ') : 'Tudo atualizado.';
      };
      N.syncStatus().then(showStatus);
      body.append(repo, el('button', { className: 'kn-btn', textContent: 'Procurar agora', onclick: async () => {
        await save({ updateRepo: repo.value.trim() }); status.textContent = 'A procurar...'; showStatus(await N.checkUpdates());
      } }), status);
    },
    async About(body) {
      body.append(el('p', { textContent: `Kernelord v${await N.version()} — por Kernel Productions` }),
        el('p', { textContent: 'Cliente de Discord com sistema de plugins e temas próprio.' }));
    }
  };

  function openPanel(side) {
    closePanel();
    const panel = el('div', { id: 'kn-panel' });
    panel.style.left = (side || 0) + 'px'; // side = left offset in px (right edge of Discord's settings sidebar)
    if (side) panel.dataset.side = '1';
    panel.append(el('button', { className: 'kn-btn', textContent: '✕ Fechar Kernelord', style: 'position:absolute;top:16px;right:24px;margin:0', onclick: closePanel }));
    const tabs = el('div', { className: 'kn-tabs' });
    const body = el('div');
    const show = async (name) => {
      [...tabs.children].forEach((t) => t.classList.toggle('on', t.textContent === name));
      body.textContent = ''; await TABS[name](body);
    };
    Object.keys(TABS).forEach((n) => tabs.append(el('div', { className: 'kn-tab', textContent: n, onclick: () => show(n) })));
    panel.append(el('h2', { textContent: 'Kernelord' }), tabs, body);
    document.body.append(panel);
    show('Plugins');
  }
  const closePanel = () => document.getElementById('kn-panel')?.remove();

  // Inject "Kernelord" section into Discord's User Settings sidebar
  function injectSidebar() {
    // Markup-agnostic: find a known settings label (leaf text node in the left column), climb to its
    // sidebar row (the first ancestor whose parent holds several rows), clone that row.
    const LABELS = /^(data (&|and) privacy|dados e privacidade|messaging permissions|notifications|notificações|server boost|gift inventory)$/i;
    const leaf = [...document.querySelectorAll('div,span')].find((n) => {
      if (n.children.length || !LABELS.test(n.textContent.trim())) return false;
      const r = n.getBoundingClientRect(); return r.width > 0 && r.left < 320;
    });
    if (!leaf) { document.querySelector('#kn-panel[data-side]')?.remove(); return; }
    let row = leaf, hops = 0;
    while (row.parentElement && row.parentElement.children.length < 4 && hops++ < 8) row = row.parentElement;
    const list = row.parentElement;
    if (!list || document.querySelector('[data-kn]')) return;

    const header = el('div', { textContent: 'Kernelord', style: 'padding:14px 10px 6px;font-size:12px;font-weight:700;text-transform:uppercase;color:var(--channels-default,#949ba4);' });
    header.dataset.kn = 'header';
    const item = row.cloneNode(true);
    item.dataset.kn = 'item';
    item.removeAttribute('id'); item.removeAttribute('aria-selected');
    const label = [...item.querySelectorAll('*')].reverse().find((n) => n.children.length === 0 && n.textContent.trim());
    if (label) label.textContent = 'Plugins & Temas';
    item.onclick = (e) => {
      e.stopPropagation();
      let col = list, guard = 0; // sidebar = first ancestor taller than most of the window
      while (col.parentElement && col.getBoundingClientRect().height < innerHeight * 0.7 && guard++ < 8) col = col.parentElement;
      openPanel(Math.max(col.getBoundingClientRect().right, row.getBoundingClientRect().right + 8));
    };
    list.addEventListener('click', (e) => { if (!e.target.closest('[data-kn]')) closePanel(); }, true);
    row.after(header, item);
  }

  function toast(text, action) {
    const t = el('div', { style: 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:10000;background:#1e1f22;color:#fff;padding:12px 18px;border-radius:8px;box-shadow:0 8px 24px #0008;display:flex;gap:14px;align-items:center;' }, el('span', { textContent: text }));
    if (action) t.append(el('button', { className: 'kn-btn', style: 'margin:0', textContent: action.label, onclick: action.run }));
    t.append(el('span', { textContent: '✕', style: 'cursor:pointer;opacity:.7', onclick: () => t.remove() }));
    document.body.append(t);
    if (!action) setTimeout(() => t.remove(), 6000);
  }

  async function ready() {
    settings = await N.getSettings();
    css('kn-ui', UI_CSS);
    // Always-available entry points (in case the settings sidebar markup changes): floating button + Ctrl+Shift+K
    const fab = el('div', { id: 'kn-fab', textContent: 'K', title: 'Kernelord (Ctrl+Shift+K)', onclick: () => openPanel(null) });
    fab.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:9998;width:28px;height:28px;border-radius:8px;background:#f5f3ee;color:#0d0d0d;font-weight:800;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:.35;transition:.15s;';
    fab.onmouseenter = () => (fab.style.opacity = 1); fab.onmouseleave = () => (fab.style.opacity = .35);
    document.body.append(fab);
    onKey = (e) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); document.getElementById('kn-panel') ? closePanel() : openPanel(null); }
      if (e.key === 'Escape' && document.getElementById('kn-panel') && !document.getElementById('kn-panel').dataset.side) closePanel();
    };
    addEventListener('keydown', onKey);
    N.syncStatus().then((s) => { if (s.updated?.length) toast('Kernelord atualizado do GitHub: ' + s.updated.join(', ')); });
    plugins.forEach((p) => enabled(p) && startPlugin(p));
    applyThemes();
    observer = new MutationObserver(injectSidebar);
    observer.observe(document.body, { childList: true, subtree: true });
    console.log('[Kernelord] ready —', plugins.size, 'plugins');
  }

  // Nitro level of the logged-in user (0 none, 1 classic, 2 nitro, 3 basic) or null if it can't be read.
  function getPremiumType() {
    try {
      let req;
      window.webpackChunkdiscord_app.push([[Symbol('kn')], {}, (r) => { req = r; }]);
      for (const m of Object.values(req.c)) {
        let ex; try { ex = m.exports; } catch { continue; }
        if (!ex || typeof ex !== 'object') continue;
        let cands = [ex]; try { cands = cands.concat(Object.values(ex)); } catch {}
        for (const e of cands) {
          try {
            if (e && typeof e.getCurrentUser === 'function' && typeof e.getUsers === 'function') {
              const u = e.getCurrentUser();
              const t = u?.premiumType ?? u?.premium_type;
              if (typeof t === 'number') return t;
            }
          } catch {}
        }
      }
    } catch {}
    return null;
  }

  // Tear everything down so main can inject a fresh copy (live updates, no page reload).
  let observer = null, onKey = null;
  function dispose() {
    plugins.forEach((p) => stopPlugin(p));
    observer?.disconnect();
    if (onKey) removeEventListener('keydown', onKey);
    document.querySelectorAll('#kn-fab, #kn-panel, [data-kn], [id^="kn-theme-"], [id^="kn-plugin-"], #kn-ui').forEach((n) => n.remove());
    delete window.Kernelord;
  }

  const appUpdateReady = (v) => toast(`Kernel ${v} pronto a instalar.`, { label: 'Reiniciar', run: () => N.installUpdate() });
  window.Kernelord = { definePlugin, plugins, css, rmCss, ready, toast, dispose, getPremiumType, applyThemes, appUpdateReady, get settings() { return settings; } };
})();
