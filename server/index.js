const express = require('express');
const session = require('express-session');
const cors = require('cors');
const path = require('path');
const axios = require('axios');
const crypto = require('crypto');
const { readConfig, writeConfig, getConfigSafe } = require('./configStore');

const PORT = process.env.PORT || 3000;

const app = express();

app.set('trust proxy', 1);
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '2mb' }));

app.use(
  session({
    secret: process.env.SESSION_SECRET || crypto.randomBytes(16).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false }
  })
);

app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/healthz', (_req, res) => {
  res.json({ ok: true });
});

// Config endpoints
app.get('/api/config', (req, res) => {
  const cfg = readConfig();
  // derive redirectUri if missing
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0];
  const derivedRedirect = `${proto}://${host}/auth/procore/callback`;
  if (!cfg.redirectUri) {
    cfg.redirectUri = derivedRedirect;
    writeConfig({ redirectUri: derivedRedirect });
  }
  const safe = getConfigSafe();
  res.json({ ...safe, redirectUri: cfg.redirectUri });
});

app.post('/api/config', (req, res) => {
  const { clientId, clientSecret, redirectUri, baseAuthUrl, baseApiUrl, scope, companyId } = req.body || {};
  const update = {};
  if (typeof clientId === 'string') update.clientId = clientId.trim();
  if (typeof clientSecret === 'string') update.clientSecret = clientSecret.trim();
  if (typeof redirectUri === 'string') update.redirectUri = redirectUri.trim();
  if (typeof baseAuthUrl === 'string') update.baseAuthUrl = baseAuthUrl.trim();
  if (typeof baseApiUrl === 'string') update.baseApiUrl = baseApiUrl.trim();
  if (typeof scope === 'string') update.scope = scope.trim();
  if (typeof companyId === 'string') update.companyId = companyId.trim();

  const merged = writeConfig(update);
  const safe = getConfigSafe();
  res.json({ ...safe, redirectUri: merged.redirectUri });
});

// OAuth endpoints
app.get('/auth/procore/login', (req, res) => {
  const cfg = readConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    return res.status(400).json({ error: 'Client ID/Secret not configured' });
  }

  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;

  const params = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: 'code',
    redirect_uri: cfg.redirectUri,
  });
  if (cfg.scope && cfg.scope.length > 0) {
    params.append('scope', cfg.scope);
  }

  const authorizeUrl = `${cfg.baseAuthUrl.replace(/\/$/, '')}/oauth/authorize?${params.toString()}`;
  // Procore requires state, include it as well
  const urlWithState = `${authorizeUrl}&state=${state}`;
  return res.redirect(urlWithState);
});

app.get('/auth/procore/callback', async (req, res) => {
  const { code, state, error, error_description } = req.query;
  if (error) {
    return res.status(400).send(`OAuth error: ${error}: ${error_description || ''}`);
  }
  if (!code) return res.status(400).send('Missing authorization code');
  if (!state || state !== req.session.oauthState) {
    return res.status(400).send('Invalid state');
  }

  try {
    const cfg = readConfig();
    const tokenUrl = `${cfg.baseAuthUrl.replace(/\/$/, '')}/oauth/token`;
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code: code.toString(),
      redirect_uri: cfg.redirectUri
    });

    const tokenResp = await axios.post(tokenUrl, body.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });

    const tok = tokenResp.data || {};
    const expiresIn = typeof tok.expires_in === 'number' ? tok.expires_in : 3600;
    const now = Math.floor(Date.now() / 1000);

    req.session.tokens = {
      access_token: tok.access_token,
      refresh_token: tok.refresh_token,
      token_type: tok.token_type || 'Bearer',
      scope: tok.scope || cfg.scope || '',
      expires_at: now + expiresIn - 30 // 30s buffer
    };

    res.redirect('/');
  } catch (e) {
    const msg = e.response?.data || e.message || 'Token exchange failed';
    res.status(500).send(`Token exchange failed: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
});

app.get('/auth/status', (req, res) => {
  const has = Boolean(req.session.tokens?.access_token);
  res.json({ authenticated: has, expiresAt: req.session.tokens?.expires_at || null });
});

app.post('/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.json({ ok: true });
  });
});

async function refreshAccessToken(req) {
  const tokens = req.session.tokens;
  const cfg = readConfig();
  if (!tokens || !tokens.refresh_token) return false;

  try {
    const tokenUrl = `${cfg.baseAuthUrl.replace(/\/$/, '')}/oauth/token`;
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret
    });
    const resp = await axios.post(tokenUrl, body.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    const tok = resp.data || {};
    const expiresIn = typeof tok.expires_in === 'number' ? tok.expires_in : 3600;
    const now = Math.floor(Date.now() / 1000);
    req.session.tokens = {
      access_token: tok.access_token,
      refresh_token: tok.refresh_token || tokens.refresh_token,
      token_type: tok.token_type || 'Bearer',
      scope: tok.scope || cfg.scope || '',
      expires_at: now + expiresIn - 30
    };
    return true;
  } catch (e) {
    return false;
  }
}

function ensureAuth(req, res, next) {
  if (!req.session.tokens?.access_token) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  next();
}

function isExpired(req) {
  const exp = req.session.tokens?.expires_at || 0;
  const now = Math.floor(Date.now() / 1000);
  return now >= exp;
}

// Proxy any Procore API request
app.all('/api/procore/*', ensureAuth, async (req, res) => {
  const cfg = readConfig();
  const subpath = req.params[0] || '';
  const targetUrl = `${cfg.baseApiUrl.replace(/\/$/, '')}/${subpath.replace(/^\//, '')}`;

  // Refresh if expired
  if (isExpired(req)) {
    await refreshAccessToken(req);
  }

  const doRequest = async () => {
    return axios({
      method: req.method,
      url: targetUrl,
      params: req.query,
      data: req.body,
      headers: {
        Authorization: `${req.session.tokens.token_type || 'Bearer'} ${req.session.tokens.access_token}`,
        Accept: req.headers['accept'] || 'application/json',
        'Content-Type': req.headers['content-type'] || 'application/json',
        // Optional Procore company scoping
        ...(readConfig().companyId ? { 'Procore-Company-Id': readConfig().companyId } : {})
      },
      validateStatus: () => true
    });
  };

  try {
    let upstream = await doRequest();
    if (upstream.status === 401) {
      const refreshed = await refreshAccessToken(req);
      if (refreshed) {
        upstream = await doRequest();
      }
    }

    // forward status and headers (safely)
    res.status(upstream.status);
    const ct = upstream.headers['content-type'] || '';
    if (ct.includes('application/json')) {
      res.json(upstream.data);
    } else {
      res.set('Content-Type', ct || 'text/plain');
      res.send(typeof upstream.data === 'string' ? upstream.data : JSON.stringify(upstream.data));
    }
  } catch (e) {
    const status = e.response?.status || 500;
    const data = e.response?.data || { error: e.message || 'Proxy error' };
    res.status(status).send(data);
  }
});

// Fallback to index.html for the frontend
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
