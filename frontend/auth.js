(() => {
  let csrf = '';
  let user;
  const get = id => document.getElementById(id);
  function afterLogin() {
    const requested = new URLSearchParams(window.location.search).get('return_to');
    if (requested) {
      try {
        const url = new URL(requested, window.location.origin);
        if (url.origin === window.location.origin && url.pathname === '/authorize') return url.pathname + url.search;
      } catch { /* Invalid return paths fall back to the journal. */ }
    }
    return '/';
  }
  async function apiFetch(url, options = {}) {
    if (typeof url !== 'string' || !url.startsWith('/api/')) throw new Error('無效的 API 路徑');
    const headers = new Headers(options.headers);
    if (!['GET','HEAD'].includes((options.method || 'GET').toUpperCase())) {
      headers.set('Content-Type', 'application/json');
      headers.set('X-CSRF-Token', csrf);
    }
    const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
    if (response.status === 401) {
      get('app-shell').hidden = true;
      window.location.replace('/?login=expired');
      throw new Error('登入已過期');
    }
    return response;
  }
  async function request(url, options) {
    const response = await apiFetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '操作失敗');
    return data;
  }
  async function submit(form, statusId, action) {
    const button = form.querySelector('button[type=submit]');
    const label = button.textContent;
    button.disabled = true; button.textContent = '處理中…';
    get(statusId).textContent = '';
    try { await action(Object.fromEntries(new FormData(form))); }
    catch (error) { get(statusId).textContent = error.message; }
    finally { button.disabled = false; button.textContent = label; }
  }
  get('show-password').addEventListener('change', event => {
    get('login-password').type = event.target.checked ? 'text' : 'password';
  });
  get('show-register').addEventListener('click', () => {
    get('login-form').reset(); get('login-error').textContent = ''; get('login-password').type = 'password';
    get('login-screen').hidden = true; get('register-screen').hidden = false;
    get('register-username').focus();
  });
  get('show-login').addEventListener('click', () => {
    get('register-form').reset(); get('register-error').textContent = '';
    get('register-screen').hidden = true; get('login-screen').hidden = false;
    get('login-username').focus();
  });
  get('register-form').addEventListener('submit', event => {
    event.preventDefault();
    submit(event.currentTarget, 'register-error', async data => {
      if (data.password !== data.confirm_password) throw new Error('兩次輸入的密碼不同');
      const response = await fetch('/api/auth/register', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'coffee' },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '註冊失敗');
      get('register-form').reset(); window.location.replace(afterLogin());
    });
  });
  get('login-form').addEventListener('submit', event => {
    event.preventDefault();
    submit(event.currentTarget, 'login-error', async data => {
      const response = await fetch('/api/auth/login', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'coffee' },
        body: JSON.stringify(data),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '登入失敗');
      get('login-password').value = '';
      window.location.replace(afterLogin());
    });
  });
  get('create-user-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    submit(form, 'accounts-status', async data => {
      await request('/api/admin/users', { method: 'POST', body: JSON.stringify(data) });
      form.reset(); await loadAccounts(); get('accounts-status').textContent = '帳號已建立。請私下告知成員初始密碼。';
    });
  });
  get('reset-user-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    submit(form, 'accounts-status', async ({ id, password }) => {
      await request(`/api/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify({ password }) });
      form.reset(); get('accounts-status').textContent = '密碼已重設，該帳號的所有裝置已登出。';
    });
  });
  get('password-form').addEventListener('submit', event => {
    event.preventDefault();
    submit(event.currentTarget, 'password-error', async data => {
      if (data.new_password !== data.confirm_password) throw new Error('兩次輸入的新密碼不同');
      await request('/api/auth/password', { method: 'POST', body: JSON.stringify(data) });
      window.location.replace('/?login=password-changed');
    });
  });
  function panel(id) {
    get('journal-content').hidden = id !== null;
    get('account-panel').hidden = id !== 'account-panel';
    get('password-panel').hidden = id !== 'password-panel';
  }
  async function loadAccounts() {
    const users = await request('/api/admin/users');
    get('accounts-list').replaceChildren();
    get('reset-user-id').replaceChildren();
    for (const member of users) {
      const row = document.createElement('tr');
      for (const value of [`${member.display_name} (${member.username})`, member.role === 'admin' ? '管理員' : '家庭成員', member.active ? '啟用中' : '已停用']) {
        const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
      }
      const actions = document.createElement('td');
      if (member.id !== user.id) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'auth-secondary';
        button.textContent = member.active ? '停用帳號' : '啟用帳號';
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await request(`/api/admin/users/${member.id}`, { method: 'PATCH', body: JSON.stringify({ active: !Boolean(member.active) }) });
            await loadAccounts(); get('accounts-status').textContent = '帳號狀態已更新。';
          } catch (error) { get('accounts-status').textContent = error.message; button.disabled = false; }
        });
        actions.append(button);
        const option = document.createElement('option'); option.value = member.id; option.textContent = member.display_name;
        get('reset-user-id').append(option);
      } else { actions.textContent = '目前的帳號'; }
      row.append(actions); get('accounts-list').append(row);
    }
  }
  window.coffeeAuth = {
    fetch: apiFetch,
    async start(loadJournal) {
      try {
        const reason = new URLSearchParams(window.location.search).get('login');
        if (reason === 'password-changed') get('login-notice').textContent = '密碼已更新，所有裝置已登出。請使用新密碼登入。';
        else if (reason === 'expired') get('login-notice').textContent = '登入已過期，請重新登入。';
        const options = await fetch('/api/auth/options', { credentials: 'same-origin' });
        if (options.ok) {
          const settings = await options.json();
          get('show-register').hidden = !settings.registration_enabled;
          get('mcp-revoke-button').hidden = !settings.mcp_enabled;
        }
        const response = await fetch('/api/auth/me', { credentials: 'same-origin' });
        if (response.status === 401) { get('login-username').focus(); return; }
        if (!response.ok) throw new Error('目前無法確認登入狀態，請稍後重試');
        const data = await response.json(); csrf = data.csrf_token; user = data.user;
        if (afterLogin() !== '/') { window.location.replace(afterLogin()); return; }
        get('signed-in-user').textContent = user.display_name;
        get('accounts-button').hidden = user.role !== 'admin';
        get('login-screen').hidden = true; get('app-shell').hidden = false;
        await loadJournal();
      } catch (error) { get('login-error').textContent = error.message; }
    },
    async logout(button) {
      button.disabled = true;
      try { await request('/api/auth/logout', { method: 'POST', body: '{}' }); window.location.replace('/'); }
      catch (error) { button.disabled = false; window.alert(error.message); }
    },
    async revokeMcp(button) {
      if (!window.confirm('撤銷你的所有 MCP 唯讀授權？之後需重新登入並同意授權。')) return;
      button.disabled = true;
      try { await request('/api/auth/mcp/revoke-all', { method:'POST', body:'{}' }); get('mcp-revoke-status').textContent = '所有 MCP 授權已撤銷。'; }
      catch (error) { get('mcp-revoke-status').textContent = error.message; }
      finally { button.disabled = false; }
    },
    async showAccounts() {
      panel('account-panel'); get('accounts-status').textContent = '載入中…';
      try { await loadAccounts(); get('accounts-status').textContent = get('accounts-list').childElementCount ? '' : '尚無帳號'; get('create-user-form').elements.username.focus(); }
      catch (error) { get('accounts-status').textContent = error.message; }
    },
    showPassword() { panel('password-panel'); get('password-form').reset(); get('password-error').textContent = ''; get('current-password').focus(); },
    closePanel() { panel(null); },
  };
})();
