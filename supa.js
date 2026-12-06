// Подключение к Supabase: вход по почте, общая база в реальном времени, скачивание файлов.
// Подменяет claude.use('db' | 'user' | 'downloads') для страницы, чтобы остальной код не менялся.
(function () {
  const C = window.SINO_CONFIG, sb = window.supabase.createClient(C.url, C.key, { auth: { persistSession: true, autoRefreshToken: true } });
  const clone = o => JSON.parse(JSON.stringify(o));
  let me = null, resolveUser; const userReady = new Promise(r => resolveUser = r);
  const cache = {}, loaded = {}, listeners = {}, timers = {};
  const T = 'docs';

  // ---------- вход ----------
  const ERR = { 'Invalid login credentials': 'Неверная почта или пароль', 'User already registered': 'Эта почта уже зарегистрирована, войдите', 'Неверный код доступа': 'Неверный код доступа', 'Password should be at least 6 characters': 'Пароль не короче 6 символов', 'Email not confirmed': 'Почта не подтверждена' };
  const tr = m => { m = String(m || ''); for (const k in ERR) if (m.includes(k)) return ERR[k]; if (/rate limit/i.test(m)) return 'Слишком много попыток, подождите минуту'; if (/Database error saving new user/i.test(m)) return 'Неверный код доступа'; return m || 'Ошибка'; };
  function loginUI() {
    return new Promise(resolve => {
      const ov = document.createElement('div'); ov.className = 'mdl'; ov.id = 'loginov';
      ov.innerHTML = `<form class="mbox" style="max-width:380px" id="lf"><h3 style="text-align:center">Учёт Sino</h3>
        <div class="seg" style="display:flex;margin-bottom:14px"><button type="button" class="on" id="tl" style="flex:1">Вход</button><button type="button" id="tr" style="flex:1">Регистрация</button></div>
        <div class="mgrid" style="grid-template-columns:1fr">
          <label><span>Почта</span><input type="email" id="em" autocomplete="username" required></label>
          <label><span>Пароль</span><input type="password" id="pw" autocomplete="current-password" required minlength="6"></label>
          <label id="cdl" class="hide"><span>Код доступа</span><input type="text" id="cd" autocomplete="off"></label></div>
        <p id="lm" style="color:var(--crit);min-height:20px;margin:10px 0 0"></p>
        <button class="btn pri" id="lb" style="width:100%;margin-top:6px">Войти</button></form>`;
      document.body.append(ov);
      let reg = false; const $ = s => ov.querySelector(s);
      const mode = r => { reg = r; $('#tl').classList.toggle('on', !r); $('#tr').classList.toggle('on', r); $('#cdl').classList.toggle('hide', !r); $('#lb').textContent = r ? 'Зарегистрироваться' : 'Войти'; $('#pw').autocomplete = r ? 'new-password' : 'current-password'; $('#lm').textContent = ''; };
      $('#tl').onclick = () => mode(false); $('#tr').onclick = () => mode(true);
      $('#lf').onsubmit = async e => {
        e.preventDefault(); const b = $('#lb'); b.disabled = true; $('#lm').textContent = '';
        try {
          const email = $('#em').value.trim(), password = $('#pw').value;
          let r;
          if (reg) { r = await sb.auth.signUp({ email, password, options: { data: { code: $('#cd').value.trim() } } }); if (!r.error && !r.data.session) { r = await sb.auth.signInWithPassword({ email, password }); } }
          else r = await sb.auth.signInWithPassword({ email, password });
          if (r.error) throw r.error;
          ov.remove(); resolve(r.data.session);
        } catch (er) { $('#lm').textContent = tr(er.message); }
        b.disabled = false;
      };
    });
  }
  (async () => {
    let { data } = await sb.auth.getSession(), s = data.session;
    if (!s) s = await loginUI();
    me = { id: s.user.id, email: s.user.email };
    await sb.from(T).upsert({ coll: 'profiles', id: me.id, data: { email: me.email, name: me.email.split('@')[0] } });
    resolveUser(me);
  })();
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.reload(); });
  window.sinoLogout = async () => { await sb.auth.signOut(); location.reload(); };

  // ---------- база ----------
  async function load(coll) {
    if (loaded[coll]) return loaded[coll];
    return loaded[coll] = (async () => {
      const m = cache[coll] = cache[coll] || new Map(); let from = 0;
      for (;;) { const { data, error } = await sb.from(T).select('id,data').eq('coll', coll).order('id').range(from, from + 999); if (error) { delete loaded[coll]; throw error; } data.forEach(r => m.set(r.id, r.data)); if (data.length < 1000) break; from += 1000; }
    })();
  }
  const snapDocs = coll => ({ docs: [...(cache[coll] || new Map())].map(([id, d]) => ({ id, exists: true, data: () => clone(d) })) });
  function notify(coll) { clearTimeout(timers[coll]); timers[coll] = setTimeout(() => (listeners[coll] || []).forEach(f => f()), 40); }
  let ch = null;
  function channel() {
    if (ch) return; ch = sb.channel('docs-all').on('postgres_changes', { event: '*', schema: 'public', table: T }, p => {
      const row = p.eventType === 'DELETE' ? p.old : p.new; if (!row || !row.coll) return; const m = cache[row.coll]; if (!m) return;
      if (p.eventType === 'DELETE') m.delete(row.id); else m.set(row.id, p.new.data); notify(row.coll);
    }).subscribe();
  }
  function listen(coll, cb, err, pick) {
    channel(); const f = () => cb(pick ? pick(coll) : snapDocs(coll)); (listeners[coll] = listeners[coll] || new Set()).add(f);
    load(coll).then(f, e => err && err(e)); return () => listeners[coll].delete(f);
  }
  const docRef = (coll, id) => ({
    onSnapshot: (cb, err) => listen(coll, cb, err, c => { const d = (cache[c] || new Map()).get(id); return d ? { id, exists: true, data: () => clone(d) } : { id, exists: false, data: () => undefined }; }),
    set: async d => { const { error } = await sb.from(T).upsert({ coll, id, data: d }); if (error) throw error; (cache[coll] = cache[coll] || new Map()).set(id, clone(d)); },
    update: async patch => { const base = (cache[coll] || new Map()).get(id); if (!base) throw new Error('nodoc'); const d = { ...base, ...patch }; const { error } = await sb.from(T).upsert({ coll, id, data: d }); if (error) throw error; cache[coll].set(id, clone(d)); },
    delete: async () => { const { error } = await sb.from(T).delete().eq('coll', coll).eq('id', id); if (error) throw error; (cache[coll] || new Map()).delete(id); },
  });
  const DB = { collection: coll => ({ doc: id => docRef(coll, id), onSnapshot: (cb, err) => listen(coll, cb, err) }), doc: p => { const [c, i] = p.split('/'); return docRef(c, i); } };
  const USER = { id: async () => me.id, can: async () => true, email: () => me.email,
    profiles: async ids => { await load('profiles'); const o = {}; ids.forEach(i => { const d = (cache.profiles || new Map()).get(i); if (d) o[i] = { name: d.name || d.email }; }); return o; } };
  const DL = { save: async ({ filename, data }) => { const b = data instanceof Blob ? data : new Blob([data]), a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = filename; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); return { status: 'saved' }; } };
  window.claude = { use: async n => { if (n === 'downloads') return DL; await userReady; return n === 'db' ? DB : n === 'user' ? USER : null; } };

  // ---------- журнал изменений (таблица audit_log, пишется триггером в базе) ----------
  window.sinoHistory = { async load(limit, before) { let q = sb.from('audit_log').select('hid,at,op,coll,id,label,email,old,new').order('hid', { ascending: false }).limit(limit || 200); if (before) q = q.lt('hid', before); const { data, error } = await q; if (error) throw error; return data; } };

  // ---------- резервная копия ----------
  window.sinoBackup = {
    async exportAll() { const out = []; let from = 0; for (;;) { const { data, error } = await sb.from(T).select('coll,id,data').order('coll').order('id').range(from, from + 999); if (error) throw error; out.push(...data); if (data.length < 1000) break; from += 1000; } return { app: 'sino', v: 1, at: new Date().toISOString(), docs: out.filter(r => r.coll !== 'profiles') }; },
    async importAll(json) {
      if (!json || json.app !== 'sino' || !Array.isArray(json.docs)) throw new Error('Это не файл копии Sino');
      const colls = [...new Set(json.docs.map(d => d.coll))].filter(c => c !== 'profiles');
      for (const c of colls) { const { error } = await sb.from(T).delete().eq('coll', c); if (error) throw error; }
      const rows = json.docs.filter(d => d.coll !== 'profiles'); for (let i = 0; i < rows.length; i += 200) { const { error } = await sb.from(T).upsert(rows.slice(i, i + 200)); if (error) throw error; }
      return rows.length;
    },
  };
})();
