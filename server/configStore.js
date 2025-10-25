const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, 'config.json');

const DEFAULT_CONFIG = {
  clientId: '',
  clientSecret: '',
  redirectUri: '',
  baseAuthUrl: 'https://login.procore.com',
  baseApiUrl: 'https://api.procore.com',
  scope: 'public_api',
  companyId: ''
};

function ensureConfigFile() {
  if (!fs.existsSync(CONFIG_FILE)) {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2));
  }
}

function readConfig() {
  ensureConfigFile();
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch (err) {
    return { ...DEFAULT_CONFIG };
  }
}

function writeConfig(newConfig) {
  const merged = { ...readConfig(), ...newConfig };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2));
  return merged;
}

function getConfigSafe() {
  const cfg = readConfig();
  return {
    clientId: cfg.clientId || '',
    hasClientSecret: Boolean(cfg.clientSecret && cfg.clientSecret.length > 0),
    redirectUri: cfg.redirectUri || '',
    baseAuthUrl: cfg.baseAuthUrl,
    baseApiUrl: cfg.baseApiUrl,
    scope: cfg.scope || '',
    companyId: cfg.companyId || ''
  };
}

module.exports = {
  readConfig,
  writeConfig,
  getConfigSafe
};
