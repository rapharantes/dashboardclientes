/* Cliente web do painel. A chave publicável identifica o projeto; as políticas
   RLS validam a sessão e a participação na equipe em cada consulta. */
(function (root) {
  'use strict';

  const URL = 'https://ohbmkvcmniysorwskdzt.supabase.co';
  const KEY = 'sb_publishable_IeNZ5GN-df3PiHfjyHSaCA_TQCxKCBj';
  const SDK = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1';
  const TABLES = { ops: 'dashboard_ops', valores: 'dashboard_valores', lotes: 'dashboard_lotes' };

  function result(response) {
    if (response.error) throw response.error;
    return response.data;
  }

  function readableError(error) {
    if (error?.code === '40001' || error?.code === '23505') {
      return Error('Os dados mudaram em outra sessão. Confira os valores e tente novamente.');
    }
    if (error?.code === '42501' || error?.status === 401 || error?.status === 403) {
      return Error('Seu acesso ao painel não foi autorizado.');
    }
    if (error?.code === 'P0001') return Error(error.message);
    return Error('Não foi possível acessar os dados do Supabase. Tente novamente.');
  }

  async function isMember(client, userId) {
    const data = result(await client.from('dashboard_members').select('user_id').eq('user_id', userId).maybeSingle());
    return data !== null && data !== undefined;
  }

  function createStore(client, { checkAccess, onDenied, pollMs = 15000 }) {
    const subscriptions = new Set();
    let stopped = false, running = false, pending = false, revision = 0;

    function ensureActive() {
      if (stopped) throw Error('A sessão do painel foi encerrada.');
    }

    function table(name) {
      if (!Object.hasOwn(TABLES, name)) throw Error('Coleção desconhecida.');
      return client.from(TABLES[name]);
    }

    function snapshot(row, id = row?.id) {
      return { id, exists: !!row, data: () => row?.data };
    }

    async function readDoc(name, id) {
      ensureActive();
      const row = result(await table(name).select('id,data').eq('id', id).maybeSingle());
      ensureActive();
      return snapshot(row, id);
    }

    async function list({ name, order, limit }) {
      const rows = [];
      const pageSize = 500;
      for (let start = 0; start < limit; start += pageSize) {
        const count = Math.min(pageSize, limit - start);
        let query = table(name).select('id,data');
        if (order && order.column !== 'id') query = query.order(order.column, { ascending: order.ascending });
        query = query.order('id', { ascending: order?.column === 'id' ? order.ascending : true });
        const page = result(await query.range(start, start + count - 1));
        rows.push(...page);
        if (page.length < count) break;
      }
      return rows;
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(interval);
      subscriptions.clear();
      if (root.document) root.document.removeEventListener('visibilitychange', refreshVisible);
    }

    async function refresh() {
      if (stopped || !subscriptions.size) return;
      if (running) { pending = true; return; }
      running = true;
      const version = revision;
      const active = [...subscriptions];
      try {
        if (!(await checkAccess())) {
          stop();
          onDenied();
          return;
        }
        const reads = await Promise.allSettled(active.map(sub => list(sub.options)));
        if (stopped || version !== revision) return;
        reads.forEach((read, i) => {
          const sub = active[i];
          if (!subscriptions.has(sub)) return;
          if (read.status === 'rejected') {
            sub.failed = true;
            sub.onError(readableError(read.reason));
            return;
          }
          const next = JSON.stringify(read.value);
          if (sub.failed || next !== sub.last) {
            sub.last = next;
            sub.failed = false;
            sub.callback({ size: read.value.length, docs: read.value.map(row => snapshot(row)), metadata: { fromCache: false } });
          }
        });
      } catch (error) {
        if (error?.code === '42501' || error?.code === 'PGRST301' || error?.status === 401 || error?.status === 403) {
          stop();
          onDenied();
          return;
        }
        if (!stopped) active.filter(sub => subscriptions.has(sub)).forEach(sub => {
          sub.failed = true;
          sub.onError(readableError(error));
        });
      } finally {
        running = false;
        if (pending) {
          pending = false;
          setTimeout(refresh, 0);
        }
      }
    }

    function refreshVisible() {
      if (!root.document || root.document.visibilityState !== 'hidden') refresh();
    }

    const interval = setInterval(refreshVisible, pollMs);
    if (root.document) root.document.addEventListener('visibilitychange', refreshVisible);

    function afterWrite() {
      revision++;
      // Discard snapshots launched during the write and load the committed state.
      setTimeout(refresh, 0);
    }

    function query(options) {
      return {
        orderBy(column, direction = 'asc') {
          if (column !== 'id' && !(options.name === 'lotes' && column === 'quando')) throw Error('Ordenação desconhecida.');
          return query({ ...options, order: { column, ascending: direction !== 'desc' } });
        },
        limit(limit) {
          if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Limite inválido.');
          return query({ ...options, limit });
        },
        onSnapshot(callback, onError = () => {}) {
          const sub = { options, callback, onError, last: null, failed: false };
          subscriptions.add(sub);
          setTimeout(refresh, 0);
          return () => subscriptions.delete(sub);
        }
      };
    }

    return {
      isSupabase: true,
      stop,
      collection(name) {
        if (!Object.hasOwn(TABLES, name)) throw Error('Coleção desconhecida.');
        return query({ name, order: null, limit: Infinity });
      },
      doc(path) {
        const slash = path.indexOf('/');
        const name = path.slice(0, slash), id = path.slice(slash + 1);
        if (slash < 1 || !Object.hasOwn(TABLES, name) || !id || id.includes('/')) throw Error('Documento inválido.');
        return {
          async get() {
            try { return await readDoc(name, id); }
            catch (error) { throw readableError(error); }
          },
          async set(data) {
            ensureActive();
            try {
              result(await table(name).upsert({ id, data }, { onConflict: 'id' }).select('id').single());
              afterWrite();
            } catch (error) { throw readableError(error); }
          },
          async update(patch) {
            ensureActive();
            try {
              const current = await readDoc(name, id);
              if (!current.exists) throw Error('Documento não encontrado.');
              result(await table(name).update({ data: { ...current.data(), ...patch } }).eq('id', id).select('id').single());
              afterWrite();
            } catch (error) { throw readableError(error); }
          }
        };
      },
      async commit(changes, lot, undoId = null) {
        ensureActive();
        try {
          result(await client.rpc('dashboard_commit', { p_values: changes, p_lote: lot, p_undo_id: undoId }));
        } catch (error) {
          // If the response was lost after a successful write, the batch ID
          // identifies the transaction. Do not repeat a possibly committed edit.
          if (!error?.code || error.code === 'PGRST000') {
            let saved;
            try { saved = await readDoc('lotes', lot.id); }
            catch { throw Error('Não foi possível confirmar a gravação. Confira o painel antes de repetir a alteração.'); }
            if (!saved.exists) throw readableError(error);
          } else throw readableError(error);
        }
        ensureActive();
        afterWrite();
      }
    };
  }

  function loadSdk() {
    if (root.supabase?.createClient) return Promise.resolve(root.supabase);
    return new Promise((resolve, reject) => {
      const script = root.document.createElement('script');
      script.src = SDK;
      script.crossOrigin = 'anonymous';
      script.onload = () => root.supabase?.createClient ? resolve(root.supabase) : reject(Error('SDK indisponível.'));
      script.onerror = () => reject(Error('SDK indisponível.'));
      root.document.head.append(script);
    });
  }

  async function connect({ onDenied = () => {} } = {}) {
    const doc = root.document;
    const form = doc.getElementById('login-form');
    const status = doc.getElementById('login-status');
    const email = doc.getElementById('login-email');
    const password = doc.getElementById('login-password');
    const link = doc.getElementById('login-link');
    const logout = doc.getElementById('sair');
    const say = message => { status.textContent = message; };
    const busy = value => form.querySelectorAll('input,button').forEach(control => { control.disabled = value; });
    let sdk;
    try { sdk = await loadSdk(); }
    catch { say('Não foi possível carregar a conexão com o Supabase. Recarregue a página.'); return null; }

    const client = sdk.createClient(URL, KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    let store, closing = false;

    async function endSession(message) {
      if (closing) return;
      closing = true;
      doc.body.classList.add('auth-pendente');
      store?.stop();
      onDenied();
      form.hidden = true;
      say(message || 'Encerrando a sessão…');
      try {
        result(await client.auth.signOut({ scope: 'local' }));
        if (message) { try { root.sessionStorage.setItem('acesso-auth-status', message); } catch {} }
        root.location.reload();
      } catch {
        say('Conexão encerrada nesta página. Não foi possível concluir a saída; recarregue para tentar novamente.');
      }
    }

    client.auth.onAuthStateChange((event, session) => {
      // The SDK invokes this callback while updating its auth state. Do not
      // await another SDK call inside the event handler.
      if (store && (event === 'SIGNED_OUT' || (session && session.user.id !== store.userId))) {
        setTimeout(() => endSession('Sua sessão mudou. Entre novamente.'), 0);
      }
    });
    logout.addEventListener('click', () => endSession(''));

    function ready(userId) {
      store = createStore(client, {
        checkAccess: () => isMember(client, userId),
        onDenied: () => endSession('Seu acesso à equipe foi encerrado. Procure o administrador.')
      });
      store.userId = userId;
      form.reset();
      form.hidden = true;
      doc.body.classList.remove('auth-pendente');
      logout.hidden = false;
      return store;
    }

    const noAccess = 'Esta conta não tem acesso ao painel. Procure o administrador.';
    let initialStatus = '';
    try {
      initialStatus = root.sessionStorage.getItem('acesso-auth-status') || '';
      root.sessionStorage.removeItem('acesso-auth-status');
    } catch {}

    try {
      const { session } = result(await client.auth.getSession());
      if (session) {
        // Check that the current session really belongs to a valid Auth user,
        // then independently verify their team membership with database RLS.
        const { user } = result(await client.auth.getUser());
        if (user && await isMember(client, user.id)) return ready(user.id);
        await client.auth.signOut({ scope: 'local' });
        initialStatus = noAccess;
      }
    } catch {
      initialStatus = 'Não foi possível validar a sessão. Entre novamente.';
    }

    form.hidden = false;
    say(initialStatus);
    return new Promise(resolve => {
      form.addEventListener('submit', async event => {
        event.preventDefault();
        busy(true);
        say('Entrando…');
        try {
          const { user } = result(await client.auth.signInWithPassword({ email: email.value.trim(), password: password.value }));
          if (!user || !await isMember(client, user.id)) {
            await client.auth.signOut({ scope: 'local' });
            say(noAccess);
            return;
          }
          resolve(ready(user.id));
        } catch {
          say('Não foi possível entrar. Confira seu e-mail e senha ou tente novamente.');
        } finally {
          password.value = '';
          busy(false);
        }
      });
      link.addEventListener('click', async () => {
        if (!email.reportValidity()) return;
        busy(true);
        say('Solicitando link de acesso…');
        try {
          if (!['http:', 'https:'].includes(root.location.protocol)) throw Error('Abra o painel em um endereço web.');
          result(await client.auth.signInWithOtp({
            email: email.value.trim(),
            options: { shouldCreateUser: false, emailRedirectTo: root.location.origin + root.location.pathname }
          }));
          say('Confira sua caixa de entrada para abrir o link de acesso.');
        } catch {
          say('Não foi possível enviar o link. Confira o e-mail ou entre com sua senha.');
        } finally { busy(false); }
      });
    });
  }

  const api = { connect, createStore };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AcessoSupabase = api;
}(globalThis));
