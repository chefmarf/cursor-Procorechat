async function jsonFetch(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const ct = res.headers.get('content-type') || '';
  let data;
  if (ct.includes('application/json')) {
    data = await res.json();
  } else {
    data = await res.text();
  }
  if (!res.ok) {
    throw new Error(typeof data === 'string' ? data : JSON.stringify(data));
  }
  return data;
}

function $(sel) { return document.querySelector(sel); }
function el(tag, cls) { const e = document.createElement(tag); if (cls) e.className = cls; return e; }

function addMessage(role, content) {
  const m = el('div', `message ${role}`);
  const pre = el('pre');
  pre.textContent = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  m.appendChild(pre);
  $('#messages').appendChild(m);
  $('#messages').scrollTop = $('#messages').scrollHeight;
}

function setAuthStatus(auth) {
  const s = $('#auth-status');
  if (auth.authenticated) {
    s.textContent = 'Connected';
    s.classList.add('ok');
    s.classList.remove('err');
  } else {
    s.textContent = 'Disconnected';
    s.classList.remove('ok');
    s.classList.add('err');
  }
}

async function loadConfig() {
  try {
    const cfg = await jsonFetch('/api/config');
    $('#clientId').value = cfg.clientId || '';
    $('#baseAuthUrl').value = cfg.baseAuthUrl || 'https://login.procore.com';
    $('#baseApiUrl').value = cfg.baseApiUrl || 'https://api.procore.com';
    $('#scope').value = cfg.scope || 'public_api';
    $('#companyId').value = cfg.companyId || '';
    $('#redirectUri').value = cfg.redirectUri || '';
    $('#secret-note').textContent = cfg.hasClientSecret ? 'Client secret is set' : 'Client secret is not set';
  } catch (e) {
    console.error(e);
  }
}

async function loadAuth() {
  try {
    const s = await jsonFetch('/auth/status');
    setAuthStatus(s);
  } catch (e) {
    setAuthStatus({ authenticated: false });
  }
}

function parseCommand(text) {
  const m = text.match(/^(GET|POST|PUT|PATCH|DELETE)\s+([^\s]+)\s*(.*)$/i);
  if (!m) return null;
  const method = m[1].toUpperCase();
  const path = m[2];
  const bodyText = m[3]?.trim();
  let body;
  if (bodyText) {
    try { body = JSON.parse(bodyText); } catch { body = bodyText; }
  }
  return { method, path, body };
}

async function sendCommand(cmd) {
  const url = `/api/procore/${cmd.path.replace(/^\//, '')}`;
  const res = await fetch(url, {
    method: cmd.method,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: ['GET','DELETE'].includes(cmd.method) ? undefined : (typeof cmd.body === 'string' ? cmd.body : JSON.stringify(cmd.body || {}))
  });
  const ct = res.headers.get('content-type') || '';
  let data;
  if (ct.includes('application/json')) data = await res.json();
  else data = await res.text();
  if (!res.ok) throw new Error(typeof data === 'string' ? data : JSON.stringify(data));
  return data;
}

function initTabs() {
  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      const id = btn.getAttribute('data-tab');
      document.getElementById(id).classList.add('active');
    });
  });
}

async function main() {
  initTabs();
  await loadConfig();
  await loadAuth();

  $('#connect-btn').addEventListener('click', () => {
    window.location.href = '/auth/procore/login';
  });
  $('#disconnect-btn').addEventListener('click', async () => {
    await jsonFetch('/auth/logout', { method: 'POST' });
    await loadAuth();
  });

  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      clientId: $('#clientId').value.trim(),
      clientSecret: $('#clientSecret').value.trim(),
      baseAuthUrl: $('#baseAuthUrl').value.trim(),
      baseApiUrl: $('#baseApiUrl').value.trim(),
      scope: $('#scope').value.trim(),
      companyId: $('#companyId').value.trim(),
      redirectUri: $('#redirectUri').value.trim()
    };
    const saved = await jsonFetch('/api/config', { method: 'POST', body: JSON.stringify(payload) });
    addMessage('assistant', 'Settings saved.');
    $('#secret-note').textContent = saved.hasClientSecret ? 'Client secret is set' : 'Client secret is not set';
  });

  $('#chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#chat-input').value.trim();
    if (!text) return;
    $('#chat-input').value = '';

    addMessage('user', text);

    const cmd = parseCommand(text);
    if (!cmd) {
      addMessage('assistant', 'To call Procore, type: GET /rest/v1.0/me');
      return;
    }
    try {
      const data = await sendCommand(cmd);
      addMessage('assistant', data);
    } catch (e) {
      addMessage('assistant', `Error: ${e.message}`);
    }
  });
}

main();
