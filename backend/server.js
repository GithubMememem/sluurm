import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import httpProxy from 'http-proxy';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { Agent } from 'undici';
import dns from 'node:dns';
import net from 'node:net';
import https from 'node:https';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// Railway sits behind one trusted reverse proxy; this keeps client IP handling valid.
app.set('trust proxy', 1);
const server = createServer(app);
// The proxy accepts public HTTPS hosts, but never private, loopback or link-local
// destinations. Apply the same DNS check at connection time to reduce rebinding risk.
function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const p = address.split('.').map(Number), [a,b] = p;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0) return false;
    return true;
  }
  if (family === 6) {
    const value = address.toLowerCase();
    return /^[23]/.test(value) && !value.startsWith('2001:db8:') &&
      !value.startsWith('2001:10:') && !value.startsWith('2002:');
  }
  return false;
}
const publicDnsCache = new Map();
const PUBLIC_DNS_TTL_MS = 30_000;
async function resolvePublicAddresses(hostname) {
  const host = String(hostname || "").toLowerCase();
  const family = net.isIP(host);
  if (family) {
    if (!isPublicAddress(host)) throw new Error("Proxy destination resolves to a non-public address.");
    return [{ address: host, family }];
  }
  const now = Date.now();
  const cached = publicDnsCache.get(host);
  if (cached && cached.expiresAt > now) return cached.promise;
  const pending = dns.promises.lookup(host, { all: true, verbatim: true }).then(addresses => {
    if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) throw new Error("Proxy destination resolves to a non-public address.");
    return addresses;
  }).catch(error => {
    const current = publicDnsCache.get(host);
    if (current && current.promise === pending) publicDnsCache.delete(host);
    throw error;
  });
  publicDnsCache.set(host, { expiresAt: now + PUBLIC_DNS_TTL_MS, promise: pending });
  if (publicDnsCache.size > 256) {
    for (const [key, value] of publicDnsCache) {
      if (value.expiresAt <= now || publicDnsCache.size > 256) publicDnsCache.delete(key);
      if (publicDnsCache.size <= 192) break;
    }
  }
  return pending;
}
function safeLookup(hostname, options, callback) {
  resolvePublicAddresses(hostname).then(addresses => {
    if (options?.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  }).catch(callback);
}
async function assertPublicProxyHost(host) {
  if (!host || host.length > 253 || host.includes('@') || host.includes(':') || host.includes('..')) return false;
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(host) && !net.isIP(host)) return false;
  try { await resolvePublicAddresses(host); return true; }
  catch { return false; }
}
const upstreamAgent = new Agent({
  connections: 32,
  pipelining: 1,
  keepAliveTimeout: 10_000,
  keepAliveMaxTimeout: 60_000,
  headersTimeout: 30_000,
  bodyTimeout: 60_000,
  connect: { lookup: safeLookup }
});
const PORT = Number(process.env.PORT || 3000);
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://githubmememem.github.io/sluurm/';
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error('Set JWT_SECRET to a random value of at least 32 characters.');
  process.exit(1);
}

// Destination permissions are configuration, never inferred from base64url input.
// Exact hostnames and narrowly scoped "*.owned-domain.example" rules are accepted.
function isValidProxyHostRule(value) {
  const host = value.startsWith('*.') ? value.slice(2) : value;
  return host.length <= 253 &&
    /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(host);
}
// Sluurm's catalog includes self-contained app builds hosted on GitHub's
// public raw-content CDN. Allow that static source host by default so these
// bundled apps work on a fresh deployment; all other origins remain explicitly
// configured by the operator.
const BUILTIN_APP_HOSTS = ['raw.githubusercontent.com'];
const allowedHosts = new Set(
  [...BUILTIN_APP_HOSTS, ...(process.env.PROXY_ALLOWED_HOSTS || '').split(',')]
    .map(value => value.trim().toLowerCase())
    .filter(value => value && isValidProxyHostRule(value))
);

// A bare domain is accepted only when its exact www-host is already approved.
// This handles common canonical redirects without opening arbitrary domains or
// adding wildcard subdomain access.
function matchesAllowedProxyHost(host, rule) {
  if (rule.startsWith('*.')) {
    const suffix = rule.slice(1);
    return host.endsWith(suffix) && host !== rule.slice(2);
  }
  return host === rule;
}
function canonicalProxyHost(value) {
  const host = String(value || '').trim().toLowerCase();
  if ([...allowedHosts].some(rule => matchesAllowedProxyHost(host, rule))) return host;
  const wwwHost = 'www.' + host;
  if ([...allowedHosts].some(rule => matchesAllowedProxyHost(wwwHost, rule))) return wwwHost;
  return null;
}
function parseAllowedOriginRule(value) {
  const raw = String(value || '').trim().toLowerCase();
  const match = /^(https?):\/\/(\*\.)?([a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(raw);
  if (!match) return null;
  const protocol = match[1] + ':';
  const hostname = match[3];
  if (!hostname || hostname.startsWith('.') || hostname.endsWith('.') || hostname.includes('..')) return null;
  const port = Number(match[4] || (protocol === 'https:' ? 443 : 80));
  // This router currently maps encoded targets to HTTPS :443 origins only.
  if (protocol !== 'https:' || port !== 443) return null;
  return { protocol, wildcard: Boolean(match[2]), hostname, port, source: raw };
}
const allowedOriginRules = (process.env.PROXY_ALLOWED_ORIGINS || '')
  .split(',')
  .map(parseAllowedOriginRule)
  .filter(Boolean);

function isAllowedProxyOrigin(target) {
  if (!(target instanceof URL) || target.protocol !== 'https:') return false;
  const targetPort = Number(target.port || 443);
  if (targetPort !== 443) return false;
  // Retain compatibility with explicitly listed legacy hosts.
  if (canonicalProxyHost(target.hostname)) return true;
  return allowedOriginRules.some(rule => {
    if (target.protocol !== rule.protocol || targetPort !== rule.port) return false;
    if (!rule.wildcard) return target.hostname.toLowerCase() === rule.hostname;
    return target.hostname.toLowerCase().endsWith('.' + rule.hostname) &&
      target.hostname.toLowerCase() !== rule.hostname;
  });
}
function isAllowedProxyHostname(hostname) {
  try { return isAllowedProxyOrigin(new URL('https://' + String(hostname || '').toLowerCase())); }
  catch { return false; }
}
function encodeProxyTarget(target) {
  const url = target instanceof URL ? target.href : new URL(String(target)).href;
  return Buffer.from(url, 'utf8').toString('base64url');
}
function decodeProxyTarget(token) {
  if (typeof token !== 'string' || token.length < 8 || token.length > 8192 ||
      !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('Malformed encoded target.');
  }
  const decoded = Buffer.from(token, 'base64url').toString('utf8');
  if (Buffer.from(decoded, 'utf8').toString('base64url') !== token) {
    throw new Error('Non-canonical target encoding.');
  }
  const target = new URL(decoded);
  if (target.protocol !== 'https:' || target.username || target.password ||
      (target.port && target.port !== '443') || !target.hostname) {
    throw new Error('Only public HTTPS origins on the standard port are supported.');
  }
  target.hash = '';
  return target;
}
function publicProxyHostList() {
  const result = new Set(allowedHosts);
  for (const host of allowedHosts) {
    if (host.startsWith('www.')) result.add(host.slice(4));
  }
  // Expose configured origin rules to the launcher so permitted dynamic
  // subdomains can be entered without adding every hostname separately.
  for (const rule of allowedOriginRules) {
    result.add((rule.wildcard ? '*.' : '') + rule.hostname);
  }
  return [...result].sort();
}

const CATALOG_SOURCE = process.env.CATALOG_SOURCE ||
  'https://raw.githubusercontent.com/EML0073/Unblocked-Games/main/jokunlistea.js';

const allowedOrigins = new Set(
  (process.env.FRONTEND_ORIGIN || 'https://githubmememem.github.io,http://localhost:5173')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    return origin && allowedOrigins.has(origin) ? res.sendStatus(204) : res.sendStatus(403);
  }
  next();
});

app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));
app.use('/api', express.json({ limit: '2mb' }));
app.use('/api/auth', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
}));

const db = new Database(process.env.SQLITE_PATH || path.join(__dirname, 'sluurm.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
db.exec(`CREATE TABLE IF NOT EXISTS account_data (
  user_id INTEGER PRIMARY KEY,
  data_json TEXT NOT NULL DEFAULT '{"library":[],"follows":[],"history":[]}',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);

const getUser = db.prepare(
  'SELECT id, username, password_hash FROM users WHERE username = ?'
);
const addUser = db.prepare(
  'INSERT INTO users (username, password_hash) VALUES (?, ?)'
);
const getAccountData = db.prepare(
  'SELECT data_json, updated_at FROM account_data WHERE user_id = ?'
);
const saveAccountData = db.prepare(`
  INSERT INTO account_data (user_id, data_json, updated_at)
  VALUES (?, ?, CURRENT_TIMESTAMP)
  ON CONFLICT(user_id) DO UPDATE SET
    data_json = excluded.data_json,
    updated_at = CURRENT_TIMESTAMP
`);

db.exec("CREATE TABLE IF NOT EXISTS user_profiles (user_id INTEGER PRIMARY KEY, display_name TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '', avatar_data TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP); CREATE TABLE IF NOT EXISTS community_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP); CREATE INDEX IF NOT EXISTS idx_community_messages_created ON community_messages(id DESC); CREATE TABLE IF NOT EXISTS community_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, message_id INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(reporter_id, message_id)); CREATE TABLE IF NOT EXISTS community_blocks (blocker_id INTEGER NOT NULL, blocked_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(blocker_id, blocked_id), CHECK(blocker_id <> blocked_id));");
const communityMessageColumns = db.prepare("PRAGMA table_info(community_messages)").all();
if (!communityMessageColumns.some(column => column.name === "channel")) db.exec("ALTER TABLE community_messages ADD COLUMN channel TEXT NOT NULL DEFAULT 'general'");
db.exec("CREATE TABLE IF NOT EXISTS community_presence (user_id INTEGER PRIMARY KEY, last_seen INTEGER NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE); CREATE INDEX IF NOT EXISTS idx_community_presence_last_seen ON community_presence(last_seen);");

const makeToken = user => jwt.sign(
  { sub: String(user.id), username: user.username },
  JWT_SECRET,
  { expiresIn: '14d', issuer: 'sluurm' }
);
const validUsername = name =>
  typeof name === 'string' && /^[a-zA-Z0-9_ -]{1,32}$/.test(name.trim());
const validPassword = password =>
  typeof password === 'string' && password.length >= 1 && password.length <= 200;
const validNewPassword = password =>
  typeof password === 'string' && password.length >= 8 && password.length <= 200;

app.get('/', (_req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sluurm API</title>
<style>body{font:16px system-ui;background:#111;color:#eee;max-width:680px;margin:12vh auto;padding:24px}h1{font-size:2rem}a{color:#a8c7ff}code{background:#222;padding:3px 6px;border-radius:5px}</style></head>
<body><h1>Sluurm API</h1><p>The Sluurm backend is online.</p><p>Health: <a href="/health">/health</a></p><p>Authentication: <code>POST /api/auth/signup</code> and <code>POST /api/auth/login</code></p><p>Account: <code>GET /api/me</code> (Bearer token required)</p><p>Catalog: <a href="/api/catalog-source">/api/catalog-source</a></p></body></html>`);
});

// Legacy Apps & Services URL: send old /mall/ links to the current launcher route.
app.get(['/mall', '/mall/', '/mall/*'], (_req, res) => {
  const target = FRONTEND_URL.replace(/\/+$/, '') + '/#/apps';
  return res.redirect(302, target);
});

app.get('/health', (_req, res) => {
  res.json({ service: 'sluurm-backend', status: 'ok' });
});

app.post('/api/auth/signup', async (req, res) => {
  const username = typeof req.body?.username === 'string'
    ? req.body.username.trim()
    : '';
  const password = req.body?.password;

  if (!validUsername(username)) {
    return res.status(400).json({
      error: 'Username must be 1–32 characters and use letters, numbers, spaces, _ or -.'
    });
  }
  if (!validNewPassword(password)) {
    return res.status(400).json({
      error: 'Password must be between 8 and 200 characters.'
    });
  }

  try {
    const hash = await bcrypt.hash(password, 12);
    const result = addUser.run(username, hash);
    const user = { id: result.lastInsertRowid, username };
    return res.status(201).json({ username, token: makeToken(user) });
  } catch (error) {
    if (String(error.code).includes('SQLITE_CONSTRAINT')) {
      return res.status(409).json({ error: 'That username is already taken.' });
    }
    console.error('signup error:', error);
    return res.status(500).json({ error: 'Could not create account.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const username = typeof req.body?.username === 'string'
    ? req.body.username.trim()
    : '';
  const password = req.body?.password;

  if (!username || typeof password !== 'string') {
    return res.status(400).json({ error: 'Enter your username and password.' });
  }

  const user = getUser.get(username);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Incorrect username or password.' });
  }

  return res.json({ username: user.username, token: makeToken(user) });
});

app.get('/api/me', (req, res) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';

  try {
    const data = jwt.verify(token, JWT_SECRET, { issuer: 'sluurm' });
    return res.json({ username: data.username });
  } catch {
    return res.status(401).json({ error: 'Sign in required.' });
  }
});

function requireAccountToken(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { issuer: 'sluurm' });
    const userId = Number(decoded.sub);
    if (!Number.isSafeInteger(userId) || userId < 1) {
      return res.status(401).json({ error: 'Sign in required.' });
    }
    req.accountUser = { id: userId, username: decoded.username };
    return next();
  } catch {
    return res.status(401).json({ error: 'Sign in required.' });
  }
}

function normalizeGameSaves(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const records = Object.entries(value)
    .filter(([gameId, record]) => /^[a-zA-Z0-9._-]{1,160}$/.test(gameId) &&
      record && typeof record === 'object' && !Array.isArray(record))
    .map(([gameId, record]) => {
      const input = record.storage && typeof record.storage === 'object' && !Array.isArray(record.storage)
        ? record.storage : {};
      const storage = {};
      let bytes = 0;
      for (const [key, raw] of Object.entries(input)) {
        if (typeof key !== 'string' || key.length > 512 || typeof raw !== 'string' ||
            raw.length > 16000 || bytes + key.length + raw.length > 48000) continue;
        storage[key] = raw;
        bytes += key.length + raw.length;
        if (Object.keys(storage).length >= 256) break;
      }
      return {
        gameId,
        savedAt: Number.isFinite(Number(record.savedAt)) ? Math.max(0, Math.floor(Number(record.savedAt))) : 0,
        storage
      };
    })
    .sort((a, b) => b.savedAt - a.savedAt);
  const result = {};
  let total = 0;
  for (const record of records) {
    const size = JSON.stringify(record).length;
    if (total + size > 520000) continue;
    result[record.gameId] = { savedAt: record.savedAt, storage: record.storage };
    total += size;
    if (Object.keys(result).length >= 32) break;
  }
  return result;
}
function mergeGameSaves(primary, secondary) {
  const left = normalizeGameSaves(primary), right = normalizeGameSaves(secondary);
  const merged = { ...right };
  for (const [gameId, record] of Object.entries(left)) {
    const previous = merged[gameId];
    if (!previous || Number(record.savedAt || 0) >= Number(previous.savedAt || 0)) merged[gameId] = record;
  }
  return normalizeGameSaves(merged);
}
function normalizeAccountData(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const cleanList = (input, limit) => {
    if (!Array.isArray(input)) return [];
    const result = [], seen = new Set();
    for (const item of input) {
      if (typeof item !== 'string' || !/^[a-zA-Z0-9._-]{1,160}$/.test(item) || seen.has(item)) continue;
      seen.add(item);
      result.push(item);
      if (result.length >= limit) break;
    }
    return result;
  };
  const cleanWatchHistory = input => {
    if (!Array.isArray(input)) return [];
    const byKey = new Map();
    for (const raw of input) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const kind = raw.kind === 'tv' ? 'tv' : raw.kind === 'movie' ? 'movie' : '';
      const id = String(raw.id || '');
      if (!kind || !/^(?:[0-9]{1,12}|tt[0-9]{5,12})$/.test(id)) continue;
      const season = kind === 'tv' ? Math.max(1, Math.min(999, Number(raw.season) || 1)) : 0;
      const episode = kind === 'tv' ? Math.max(1, Math.min(9999, Number(raw.episode) || 1)) : 0;
      const time = Math.max(0, Math.min(86400, Number(raw.time) || 0));
      const duration = Math.max(0, Math.min(86400, Number(raw.duration) || 0));
      const item = {
        kind, id, season, episode, time, duration,
        ended: raw.ended === true,
        updated: Math.max(0, Number(raw.updated) || Date.now())
      };
      if (typeof raw.imdbId === 'string' && /^tt[0-9]{5,12}$/.test(raw.imdbId)) item.imdbId = raw.imdbId;
      if (Number.isFinite(Number(raw.percent))) item.percent = Math.max(0, Math.min(100, Number(raw.percent)));
      if (typeof raw.title === 'string') item.title = raw.title.slice(0, 200);
      if (Number.isFinite(Number(raw.year))) item.year = Number(raw.year);
      if (typeof raw.poster === 'string' && /^https:\/\/image\.tmdb\.org\//.test(raw.poster)) item.poster = raw.poster.slice(0, 1000);
      const key = [kind, id, season, episode].join(':');
      const previous = byKey.get(key);
      if (!previous || item.updated >= previous.updated) byKey.set(key, item);
    }
    return [...byKey.values()].sort((a,b) => b.updated - a.updated).slice(0, 60);
  };
  return {
    library: cleanList(value.library, 1000),
    follows: cleanList(value.follows, 1000),
    history: cleanList(value.history, 100),
    gameSaves: normalizeGameSaves(value.gameSaves),
    watchHistory: cleanWatchHistory(value.watchHistory)
  };
}

app.get('/api/account/data', requireAccountToken, (req, res) => {
  const row = getAccountData.get(req.accountUser.id);
  let data = { library: [], follows: [], history: [], gameSaves: {}, watchHistory: [] };
  if (row?.data_json) {
    try {
      data = normalizeAccountData(JSON.parse(row.data_json)) || data;
    } catch {
      console.error('account data record could not be parsed for user:', req.accountUser.id);
    }
  }
  res.set('Cache-Control', 'no-store');
  return res.json({ data, updatedAt: row?.updated_at || null });
});

app.put('/api/account/data', requireAccountToken, (req, res) => {
  const incoming = normalizeAccountData(req.body);
  if (!incoming) {
    return res.status(400).json({ error: 'Account data must be a JSON object.' });
  }
  try {
    // History is additive across devices. Cloud saves use a per-game timestamp
    // so the most recent checkpoint wins when two devices update the same game.
    const existingRow = getAccountData.get(req.accountUser.id);
    let existing = { library: [], follows: [], history: [], gameSaves: {}, watchHistory: [] };
    if (existingRow?.data_json) {
      try {
        existing = normalizeAccountData(JSON.parse(existingRow.data_json)) || existing;
      } catch {
        console.error('account data record could not be parsed for user:', req.accountUser.id);
      }
    }
    const mergeList = (primary, secondary, limit) => {
      const result = [], seen = new Set();
      for (const item of [...primary, ...secondary]) {
        if (typeof item !== 'string' || seen.has(item)) continue;
        seen.add(item);
        result.push(item);
        if (result.length >= limit) break;
      }
      return result;
    };
    const clearHistory = req.body?.clearHistory === true;
    const removedHistory = new Set(
      Array.isArray(req.body?.removeHistory)
        ? req.body.removeHistory.filter(id => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,160}$/.test(id))
        : []
    );
    const history = clearHistory ? [] : mergeList(
      incoming.history.filter(id => !removedHistory.has(id)),
      existing.history.filter(id => !removedHistory.has(id)),
      100
    );
    const watchByKey = new Map();
    for (const item of [...incoming.watchHistory, ...existing.watchHistory]) {
      const key = [item.kind, item.id, item.season || 0, item.episode || 0].join(':');
      const prior = watchByKey.get(key);
      if (!prior || item.updated >= prior.updated) watchByKey.set(key, item);
    }
    const data = {
      // Library and follows retain replacement semantics so removals stay removed.
      library: incoming.library,
      follows: incoming.follows,
      history,
      gameSaves: mergeGameSaves(incoming.gameSaves, existing.gameSaves),
      watchHistory: [...watchByKey.values()].sort((a,b) => b.updated - a.updated).slice(0, 60)
    };
    saveAccountData.run(req.accountUser.id, JSON.stringify(data));
    res.set('Cache-Control', 'no-store');
    return res.json({ data, saved: true });
  } catch (error) {
    console.error('account data save failed:', error);
    return res.status(500).json({ error: 'Could not save account data.' });
  }
});




// Profile and community features. Profiles are public; account edits require a valid session.
const getProfileByUser = db.prepare('SELECT display_name, bio, avatar_data, updated_at FROM user_profiles WHERE user_id = ?');
const saveProfile = db.prepare("INSERT INTO user_profiles (user_id, display_name, bio, avatar_data, updated_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name, bio=excluded.bio, avatar_data=excluded.avatar_data, updated_at=CURRENT_TIMESTAMP");
const findPublicUser = db.prepare('SELECT id, username, created_at FROM users WHERE username = ? COLLATE NOCASE');
const listCommunityUsers = db.prepare("SELECT u.username, p.display_name, p.bio, p.avatar_data FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.username LIKE ? COLLATE NOCASE ORDER BY u.username COLLATE NOCASE LIMIT 24");
function publicProfile(user) {
  const p = getProfileByUser.get(user.id) || {};
  return { username:user.username, displayName:p.display_name || user.username, bio:p.bio || '', avatar:p.avatar_data || '', joinedAt:user.created_at || null };
}
function validAvatar(value) {
  if (value === '') return true;
  if (typeof value !== 'string' || value.length > 70000) return false;
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return false;
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 48 * 1024) return false;
  if (match[1] === 'png') return bytes.length > 8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (match[1] === 'jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[bytes.length-2] === 0xff && bytes[bytes.length-1] === 0xd9;
  return bytes.length > 12 && bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP';
}
app.get('/api/profile/:username', (req, res) => {
  const username = String(req.params.username || '').trim().slice(0,32);
  if (!validUsername(username)) return res.status(400).json({ error:'Invalid username.' });
  const user = findPublicUser.get(username);
  if (!user) return res.status(404).json({ error:'That profile could not be found.' });
  res.set('Cache-Control','no-store');
  return res.json({ profile:publicProfile(user) });
});
app.get('/api/profile/me', requireAccountToken, (req, res) => {
  const user = findPublicUser.get(req.accountUser.username);
  if (!user) return res.status(404).json({ error:'Account not found.' });
  return res.json({ profile:publicProfile(user) });
});
app.put('/api/profile/me', requireAccountToken, (req, res) => {
  const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim().slice(0,32) : '';
  const bio = typeof req.body?.bio === 'string' ? req.body.bio.trim().slice(0,160) : '';
  const avatar = typeof req.body?.avatar === 'string' ? req.body.avatar : '';
  if (displayName.length > 32 || bio.length > 160 || !validAvatar(avatar)) {
    return res.status(400).json({ error:'Use a display name up to 32 characters, bio up to 160 characters, and PNG, JPEG, or WebP picture under 48 KB.' });
  }
  saveProfile.run(req.accountUser.id, displayName, bio, avatar);
  return res.json({ profile:publicProfile(findPublicUser.get(req.accountUser.username)), saved:true });
});
app.get('/api/community/users', requireAccountToken, (req, res) => {
  const query = String(req.query.search || '').trim().slice(0,32).replace(/[^\w -]/g, '');
  const users = listCommunityUsers.all('%' + query + '%')
    .filter(user => user.username.toLowerCase() !== req.accountUser.username.toLowerCase())
    .map(user => ({ username:user.username, displayName:user.display_name || user.username, bio:user.bio || '', avatar:user.avatar_data || '' }));
  return res.json({ users });
});
const getCommunityMessages = db.prepare("SELECT m.id,m.user_id,u.username,m.body,m.created_at,m.channel,p.display_name,p.avatar_data FROM community_messages m JOIN users u ON u.id=m.user_id LEFT JOIN user_profiles p ON p.user_id=u.id WHERE m.id>? AND (?='all' OR m.channel=?) AND m.user_id NOT IN (SELECT blocked_id FROM community_blocks WHERE blocker_id=? UNION SELECT blocker_id FROM community_blocks WHERE blocked_id=?) ORDER BY m.id DESC LIMIT 80");
const insertCommunityMessage = db.prepare('INSERT INTO community_messages (user_id, body, channel) VALUES (?, ?, ?)');
const lastCommunityMessage = db.prepare('SELECT created_at FROM community_messages WHERE user_id = ? ORDER BY id DESC LIMIT 1');
const reportCommunityMessage = db.prepare('INSERT OR IGNORE INTO community_reports (reporter_id, message_id, reason) VALUES (?, ?, ?)');
const findCommunityMessage = db.prepare('SELECT id, user_id FROM community_messages WHERE id = ?');
const addCommunityBlock = db.prepare('INSERT OR IGNORE INTO community_blocks (blocker_id, blocked_id) VALUES (?, ?)');
const removeCommunityBlock = db.prepare('DELETE FROM community_blocks WHERE blocker_id = ? AND blocked_id = ?');
const findBlockedUser = db.prepare('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE');
const listCommunityBlocks = db.prepare('SELECT u.username FROM community_blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=? ORDER BY u.username COLLATE NOCASE');
const unsafeCommunityText = [/https?:\/\//i, /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i, /(?:\+?\d[\d\s().-]{7,}\d)/, /\b(?:kill yourself|kys|send nudes|nudes|porn|rape|doxx|doxing)\b/i];
const communityLimiter = rateLimit({ windowMs:60000, limit:12, standardHeaders:true, legacyHeaders:false });
const communityReadLimiter = rateLimit({ windowMs:60000, limit:90, standardHeaders:true, legacyHeaders:false });
function optionalAccountToken(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  try {
    const decoded = jwt.verify(token, JWT_SECRET, { issuer:'sluurm' });
    const userId = Number(decoded.sub);
    req.accountUser = Number.isSafeInteger(userId) && userId > 0 ? { id:userId, username:decoded.username } : null;
  } catch { req.accountUser = null; }
  return next();
}
app.get('/api/community/messages', optionalAccountToken, communityReadLimiter, (req, res) => {
  const after = Math.max(0, Math.floor(Number(req.query.after) || 0));
  const channel = ['all','general','games','help'].includes(String(req.query.channel || 'all')) ? String(req.query.channel || 'all') : 'all';
  const viewerId = req.accountUser?.id || -1;
  const rows = getCommunityMessages.all(after, channel, channel, viewerId, viewerId).reverse();
  res.set('Cache-Control','no-store');
  return res.json({ messages:rows.map(row => ({ id:row.id, username:row.username, displayName:row.display_name || row.username, avatar:row.avatar_data || '', body:row.body, channel:row.channel || 'general', createdAt:row.created_at })) });
});
const touchCommunityPresence = db.prepare("INSERT INTO community_presence (user_id,last_seen) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET last_seen=excluded.last_seen");
const countCommunityPresence = db.prepare("SELECT COUNT(*) AS count FROM community_presence WHERE last_seen > ?");
app.get('/api/community/presence', communityReadLimiter, (_req, res) => {
  const now = Math.floor(Date.now()/1000);
  const row = countCommunityPresence.get(now - 50);
  return res.json({ count:Number(row?.count || 0), windowSeconds:50 });
});
app.post('/api/community/presence', requireAccountToken, communityReadLimiter, (req, res) => {
  const now = Math.floor(Date.now()/1000);
  touchCommunityPresence.run(req.accountUser.id, now);
  db.prepare("DELETE FROM community_presence WHERE last_seen < ?").run(now - 86400);
  return res.json({ ok:true });
});
app.post('/api/community/messages', requireAccountToken, communityLimiter, (req, res) => {
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  const channel = ['general','games','help'].includes(String(req.body?.channel || 'general')) ? String(req.body.channel || 'general') : '';
  if (!channel) return res.status(400).json({ error:'Choose a valid chat room.' });
  if (!body || body.length > 500) return res.status(400).json({ error:'Messages must be 1–500 characters.' });
  if (unsafeCommunityText.some(pattern => pattern.test(body))) return res.status(400).json({ error:'That message cannot be posted. Keep contact details and unsafe content out of chat.' });
  const previous = lastCommunityMessage.get(req.accountUser.id);
  if (previous && Date.now() - new Date(previous.created_at.replace(' ','T') + 'Z').getTime() < 3000) return res.status(429).json({ error:'Wait a moment before sending another message.' });
  const result = insertCommunityMessage.run(req.accountUser.id, body, channel);
  const user = findPublicUser.get(req.accountUser.username), profile = publicProfile(user);
  return res.status(201).json({ message:{ id:Number(result.lastInsertRowid), username:user.username, displayName:profile.displayName, avatar:profile.avatar, body, channel, createdAt:new Date().toISOString() } });
});
app.delete('/api/community/messages/:id', requireAccountToken, (req, res) => {
  const messageId = Math.floor(Number(req.params.id));
  if (!Number.isSafeInteger(messageId) || messageId < 1) return res.status(400).json({ error:'Choose a valid message.' });
  const message = findCommunityMessage.get(messageId);
  if (!message || message.user_id !== req.accountUser.id) return res.status(404).json({ error:'Message not found.' });
  db.prepare('DELETE FROM community_messages WHERE id = ? AND user_id = ?').run(messageId, req.accountUser.id);
  return res.json({ deleted:true, id:messageId });
});
app.post('/api/community/report', requireAccountToken, (req, res) => {
  const messageId = Math.floor(Number(req.body?.messageId)), reason = String(req.body?.reason || '');
  if (!Number.isSafeInteger(messageId) || messageId < 1 || !['spam','harassment','unsafe','other'].includes(reason)) return res.status(400).json({ error:'Choose a valid message and report reason.' });
  const message = findCommunityMessage.get(messageId);
  if (!message || message.user_id === req.accountUser.id) return res.status(404).json({ error:'Message not found.' });
  reportCommunityMessage.run(req.accountUser.id, messageId, reason);
  return res.json({ reported:true });
});
app.get('/api/community/blocks', requireAccountToken, (req, res) => res.json({ usernames:listCommunityBlocks.all(req.accountUser.id).map(row => row.username) }));
app.post('/api/community/block', requireAccountToken, (req, res) => {
  const username = String(req.body?.username || '').trim().slice(0,32);
  if (!validUsername(username)) return res.status(400).json({ error:'Invalid username.' });
  const target = findBlockedUser.get(username);
  if (!target || target.id === req.accountUser.id) return res.status(404).json({ error:'User not found.' });
  addCommunityBlock.run(req.accountUser.id, target.id);
  return res.json({ blocked:true });
});
app.delete('/api/community/block/:username', requireAccountToken, (req, res) => {
  const target = findBlockedUser.get(String(req.params.username || '').trim().slice(0,32));
  if (!target) return res.status(404).json({ error:'User not found.' });
  removeCommunityBlock.run(req.accountUser.id, target.id);
  return res.json({ blocked:false });
});

app.get('/api/catalog-source', async (_req, res) => {
  try {
    const upstream = await fetch(CATALOG_SOURCE, {
      redirect: 'error',
      signal: AbortSignal.timeout(12000)
    });
    if (!upstream.ok) {
      return res.status(502).send('Catalog source returned an error.');
    }
    res.type('text/plain').set('Cache-Control', 'public, max-age=300');
    return res.send(await upstream.text());
  } catch (error) {
    console.error('catalog fetch:', error.message);
    return res.status(502).send('Could not load catalog source.');
  }
});

app.get('/api/proxy-hosts', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.json({ hosts: publicProxyHostList() });
});

// The HTTP proxy rewrites upstream navigation and asset paths so a proxied
// document continues requesting its own scripts, styles, images and API paths
// through Sluurm instead of escaping back to the upstream root.
const proxyPrefix = host => '/proxy/' + host;
const hopHeaders = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailers', 'transfer-encoding', 'upgrade', 'host', 'content-length',
  'content-encoding'
]);
const textTypes = /^(?:text\/|application\/(?:javascript|x-javascript|json|[^;]+\+json|xml|xhtml\+xml)|image\/svg\+xml)/i;

function proxiedPath(host, value, currentPath = '/') {
  if (!value) return value;
  try {
    const resolved = new URL(value, 'https://' + host + currentPath);
    const resolvedHost = resolved.hostname.toLowerCase();
    if (resolved.protocol === 'http:') resolved.protocol = 'https:';
    if (resolved.protocol !== 'https:' || !resolvedHost || resolved.username || resolved.password ||
        resolvedHost === 'localhost' || resolvedHost.endsWith('.localhost') ||
        resolvedHost.endsWith('.local') || resolvedHost.endsWith('.internal') ||
        net.isIP(resolvedHost) && !isPublicAddress(resolvedHost)) return value;
    if (isAllowedProxyOrigin(resolved)) {
      return proxyPrefix(resolvedHost) + '/~/' + encodeProxyTarget(resolved);
    }
    if (canonicalProxyHost(resolvedHost)) {
      return proxyPrefix(resolvedHost) + resolved.pathname + resolved.search + resolved.hash;
    }
    return value;
  } catch { return value; }
}

function rewriteUpstreamText(source, host, currentPath, contentType) {
  // Some catalog games are HTML documents wrapped in a bootstrap <script>
  // that writes their real document with document.write(). Do not run HTML
  // regex rewrites against markup inside that JavaScript string: injecting a
  // <base> tag there corrupts the script and leaves the game blank.
  const trimmedSource = String(source).trimStart();
  const firstScriptEnd = trimmedSource.search(/<\/script\s*>/i);
  const firstHead = trimmedSource.search(/<head\b/i);
  if (/^<script\b/i.test(trimmedSource) && firstScriptEnd >= 0 && firstHead > -1 && firstHead < firstScriptEnd) {
    return source;
  }
  let output = source;
  const prefix = proxyPrefix(host);
  output = output.split('https://' + host).join(prefix).split('http://' + host).join(prefix);
  const absoluteUrlAttribute = /(\b(?:href|src|action|poster|data|formaction)\s*=\s*)(["'])((?:https?:)?\/\/[^"']+)\2/gi;
  output = output.replace(absoluteUrlAttribute,
    (all, attr, quote, url) => attr + quote + proxiedPath(host, url, currentPath) + quote);
  if (/html|xhtml/i.test(contentType)) {
    // Keep game/app links inside the current proxied tab rather than spawning a new tab.
    output = output.replace(/\btarget\s*=\s*(?:"_blank"|'_blank'|_blank)/gi, 'target="_self"');
    output = output.replace(/@import\s+url\(\s*(?:"|')?fonts\/clear-sans\.css(?:"|')?\s*\)\s*;?/gi, '');
    output = output.replace(/(\b(?:src|href|action|poster|data|formaction)\s*=\s*)(["'])\/(?!\/|proxy\/)/gi, '$1$2' + prefix + '/');
    output = output.replace(/(\bsrcset\s*=\s*)(["'])(.*?)\2/gi, (all, attr, quote, value) =>
      attr + quote + value.replace(/(^|[\s,])((?:https?:)?\/\/[^\s,]+)/gi, (part, lead, url) => lead + proxiedPath(host, url, currentPath)).replace(/(^|[\s,])\/(?!\/|proxy\/)/g, '$1' + prefix + '/') + quote);
    output = output.replace(/(\bstyle\s*=\s*)(["'])([\s\S]*?)\2/gi, (all, attr, quote, value) =>
      attr + quote + value.replace(/url\(\s*(["']?)(https?:\/\/[^)"']+)\1\s*\)/gi, (part, q, url) => 'url(' + q + proxiedPath(host, url, currentPath) + q + ')').replace(/url\(\s*(["']?)\/(?!\/|proxy\/)/gi, 'url($1' + prefix + '/') + quote);
    output = output.replace(/url\(\s*(["']?)\/(?!\/|proxy\/)/gi, 'url($1' + prefix + '/');
    output = output.replace(/(@import\s+)(["'])\/(?!\/|proxy\/)/gi, '$1$2' + prefix + '/');
    const openShim = `<script>(function(){
const parentOrigin=${JSON.stringify(new URL(FRONTEND_URL).origin)};
const initialHost=${JSON.stringify(host)};
const nativeFetch=window.fetch.bind(window),NativeWS=window.WebSocket,nativeOpen=window.open.bind(window);
function readProxyHost(){
  const match=location.pathname.match(/^\\/proxy\\/([^/]+)/);
  if(match){try{sessionStorage.setItem("__sluurm_proxy_host",match[1]);}catch{}return match[1];}
  try{return sessionStorage.getItem("__sluurm_proxy_host")||initialHost;}catch{return initialHost;}
}
function proxyURL(value,base){
  try{
    let raw=value instanceof Request?value.url:value instanceof URL?value.href:String(value);
    if(!raw||/^(?:data:|blob:|javascript:|mailto:|tel:|about:|#)/i.test(raw))return raw;
    const socket=/^wss?:/i.test(raw);
    const normalized=raw.replace(/^ws:/i,"http:").replace(/^wss:/i,"https:");
    const u=new URL(normalized,base||document.baseURI||location.href);
    if(u.protocol==="http:")u.protocol="https:";
    if(u.protocol!=="https:"||u.username||u.password||!u.hostname)return raw;
    const route=u.pathname.match(/^\\/proxy\\/([^/]+)(\\/.*)?$/);
    if(u.origin===location.origin&&route){
      try{sessionStorage.setItem("__sluurm_proxy_host",route[1]);}catch{}
      return socket?u.href.replace(/^https:/i,"wss:"):u.href;
    }
    let targetHost=u.hostname.toLowerCase();
    if(u.origin===location.origin){
      targetHost=readProxyHost();
      if(!targetHost)return socket?u.href.replace(/^https:/i,"wss:"):u.href;
    }
    const path=u.origin===location.origin
      ? "/proxy/"+targetHost+(u.pathname||"/")+u.search+u.hash
      : "/proxy/"+targetHost+"/~/"+encodeTarget(u.href);
    const result=location.origin+path;
    return socket?result.replace(/^https:/i,"wss:"):result;
  }catch{return value instanceof URL?value.href:value instanceof Request?value.url:value;}
}
function decodeTargetToken(token){
  const base64=token.replace(/-/g,"+").replace(/_/g,"/");
  const binary=atob(base64+"=".repeat((4-base64.length%4)%4));
  const bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function upstreamLocation(){
  try{
    const u=new URL(location.href);
    const encoded=u.pathname.match(/^\\/proxy\\/([^/]+)\\/~\\/([A-Za-z0-9_-]+)$/);
    if(encoded){
      const target=new URL(decodeTargetToken(encoded[2]));
      return target.hostname.toLowerCase()===encoded[1].toLowerCase()?target.href:u.href;
    }
    const route=u.pathname.match(/^\\/proxy\\/([^/]+)(\\/.*)?$/);
    const host=route?route[1]:readProxyHost();
    if(!host)return u.href;
    const path=route?(route[2]||"/"):u.pathname||"/";
    return new URL("https://"+host+path+u.search+u.hash).href;
  }catch{return location.href;}
}
// Give each game a separate browser-storage namespace and restore its last checkpoint.
const launchSave=(function(){
  try{
    const pieces=String(window.name||"").split(":");
    if(pieces.length===3 && pieces[0]==="sluurm-save" &&
       /^[A-Za-z0-9._-]{1,160}$/.test(pieces[1]) &&
       /^[A-Za-z0-9_-]*$/.test(pieces[2])){
      try{sessionStorage.setItem("__sluurm_game_id",pieces[1]);}catch{}
      const decoded=pieces[2]?JSON.parse(decodeTargetToken(pieces[2])):{};
      window.name="";
      return {gameId:pieces[1],storage:decoded&&typeof decoded==="object"&&!Array.isArray(decoded)?decoded:{}};
    }
    return {gameId:sessionStorage.getItem("__sluurm_game_id")||"",storage:null};
  }catch{return {gameId:"",storage:null};}
})();
const saveGameId=launchSave.gameId;
const nativeLocalStorage=window.localStorage;
const saveStoragePrefix=saveGameId?"__sluurm_game_"+saveGameId+":":"";
let saveTimer=null;
function scopedStorageKeys(){
  const keys=[];
  if(!saveStoragePrefix)return keys;
  for(let i=0;i<nativeLocalStorage.length;i++){
    const key=nativeLocalStorage.key(i);
    if(key&&key.indexOf(saveStoragePrefix)===0)keys.push(key.slice(saveStoragePrefix.length));
  }
  return keys;
}
function reportGameSave(){
  if(!saveGameId)return;
  try{
    const storage={};let size=0;
    scopedStorageKeys().forEach(function(key){
      const value=nativeLocalStorage.getItem(saveStoragePrefix+key);
      if(typeof value!=="string"||size+key.length+value.length>48000)return;
      storage[key]=value;size+=key.length+value.length;
    });
    window.top.postMessage({type:"sluurm:game-save",gameId:saveGameId,storage:storage,savedAt:Date.now()},parentOrigin);
  }catch{}
}
function scheduleGameSave(){
  if(!saveGameId)return;
  if(saveTimer)clearTimeout(saveTimer);
  saveTimer=setTimeout(reportGameSave,850);
}
if(saveGameId){
  const methods={
    get length(){return scopedStorageKeys().length;},
    key(index){const keys=scopedStorageKeys();return keys[index]===undefined?null:keys[index];},
    getItem(key){return nativeLocalStorage.getItem(saveStoragePrefix+String(key));},
    setItem(key,value){nativeLocalStorage.setItem(saveStoragePrefix+String(key),String(value));scheduleGameSave();},
    removeItem(key){nativeLocalStorage.removeItem(saveStoragePrefix+String(key));scheduleGameSave();},
    clear(){scopedStorageKeys().forEach(key=>nativeLocalStorage.removeItem(saveStoragePrefix+key));scheduleGameSave();}
  };
  const storageFacade=new Proxy(methods,{
    get(target,property){
      if(property in target)return Reflect.get(target,property);
      if(typeof property==="string")return nativeLocalStorage.getItem(saveStoragePrefix+property);
      return undefined;
    },
    set(target,property,value){
      if(typeof property==="string"){
        nativeLocalStorage.setItem(saveStoragePrefix+property,String(value));
        scheduleGameSave();
        return true;
      }
      return false;
    }
  });
  try{
    Object.defineProperty(window,"localStorage",{configurable:true,enumerable:true,get:function(){return storageFacade;}});
  }catch{
    try{
      const proto=window.Storage&&window.Storage.prototype;
      if(proto){
        const get=proto.getItem,set=proto.setItem,remove=proto.removeItem,clear=proto.clear,key=proto.key;
        proto.getItem=function(name){return this===nativeLocalStorage?get.call(this,saveStoragePrefix+String(name)):get.call(this,name);};
        proto.setItem=function(name,value){
          const result=this===nativeLocalStorage?set.call(this,saveStoragePrefix+String(name),value):set.call(this,name,value);
          if(this===nativeLocalStorage)scheduleGameSave();
          return result;
        };
        proto.removeItem=function(name){
          const result=this===nativeLocalStorage?remove.call(this,saveStoragePrefix+String(name)):remove.call(this,name);
          if(this===nativeLocalStorage)scheduleGameSave();
          return result;
        };
        proto.clear=function(){
          if(this===nativeLocalStorage){
            scopedStorageKeys().forEach(name=>remove.call(this,saveStoragePrefix+name));
            scheduleGameSave();return;
          }
          return clear.call(this);
        };
        proto.key=function(index){
          if(this!==nativeLocalStorage)return key.call(this,index);
          const names=scopedStorageKeys();return names[index]===undefined?null:names[index];
        };
      }
    }catch{}
  }
  if(launchSave.storage&&typeof launchSave.storage==="object"){
    Object.entries(launchSave.storage).forEach(([key,value])=>{
      if(typeof key==="string"&&typeof value==="string"&&key.length<=512&&value.length<=16000){
        try{nativeLocalStorage.setItem(saveStoragePrefix+key,value);}catch{}
      }
    });
  }
  window.addEventListener("message",function(event){
    if(event.source!==window.parent||event.origin!==parentOrigin||!event.data)return;
    if(event.data.type==="sluurm:save-now")reportGameSave();
  });
  window.addEventListener("pagehide",reportGameSave);
  window.addEventListener("beforeunload",reportGameSave);
  setInterval(reportGameSave,12000);
}
function encodeTarget(value){
  const bytes=new TextEncoder().encode(value);
  let binary="";
  for(let i=0;i<bytes.length;i++)binary+=String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/g,"");
}
function report(){
  try{parent.postMessage({type:"sluurm:proxy-ready",url:upstreamLocation()},parentOrigin);}catch{}
}
window.open=function(url,target,features){
  if(url==null||url===""||url==="about:blank")return nativeOpen(url,target,features);
  const next=proxyURL(url);
  return next?nativeOpen(next,"_self",features):null;
};
window.fetch=function(input,init){
  try{
    if(input instanceof Request){
      const next=proxyURL(input.url);
      if(next!==input.url)input=new Request(next,input);
    }else if(input instanceof URL){input=proxyURL(input.href);}
    else{input=proxyURL(input);}
  }catch{}
  return nativeFetch.call(this,input,init);
};
const xhrOpen=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(method,url){
  const args=Array.prototype.slice.call(arguments);
  args[1]=proxyURL(url);
  return xhrOpen.apply(this,args);
};
if(NativeWS){
  window.WebSocket=function(url,protocols){
    const next=proxyURL(String(url));
    return protocols===undefined?new NativeWS(next):new NativeWS(next,protocols);
  };
  window.WebSocket.prototype=NativeWS.prototype;
  ["CONNECTING","OPEN","CLOSING","CLOSED"].forEach(k=>{window.WebSocket[k]=NativeWS[k];});
}
if(navigator.serviceWorker&&navigator.serviceWorker.register){
  const nativeRegister=navigator.serviceWorker.register.bind(navigator.serviceWorker);
  navigator.serviceWorker.register=function(scriptURL,options){
    const next=proxyURL(scriptURL),opts=options?Object.assign({},options):{};
    if(opts.scope)opts.scope=proxyURL(opts.scope);
    return nativeRegister(next,opts);
  };
}
function rewriteNode(node){
  if(!node||node.nodeType!==1)return;
  const attrs=["href","src","action","formaction","poster","data","xlink:href"];
  for(const attr of attrs){
    if(!node.hasAttribute(attr))continue;
    const raw=node.getAttribute(attr);
    if(!raw||/^(?:#|data:|blob:|javascript:|mailto:|tel:)/i.test(raw))continue;
    const next=proxyURL(raw);
    if(next&&next!==raw)node.setAttribute(attr,next);
  }
  if(node.hasAttribute("srcset")){
    const raw=node.getAttribute("srcset")||"";
    if(raw&&!/^\\s*data:/i.test(raw)){
      const next=raw.split(",").map(part=>{
        const trimmed=part.trim(),m=trimmed.match(/^(\\S+)(\\s+.*)?$/);
        return m?proxyURL(m[1])+(m[2]||""):trimmed;
      }).join(", ");
      if(next!==raw)node.setAttribute("srcset",next);
    }
  }
}
function rewriteTree(root){
  if(!root||root.nodeType!==1)return;
  rewriteNode(root);
  if(root.querySelectorAll)root.querySelectorAll("a[href],area[href],img[src],script[src],link[href],iframe[src],form[action],button[formaction],video[src],audio[src],source[src],source[srcset],object[data]").forEach(rewriteNode);
}
document.addEventListener("click",function(e){
  const a=e.target&&e.target.closest&&e.target.closest("a[href],area[href]");
  if(!a||e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
  const next=proxyURL(a.getAttribute("href"));
  if(next&&next!==a.href){e.preventDefault();location.assign(next);}
},true);
document.addEventListener("submit",function(e){
  const form=e.target;
  if(!form||form.tagName!=="FORM")return;
  const raw=form.getAttribute("action")||location.href,next=proxyURL(raw);
  if(next&&next!==form.action)form.setAttribute("action",next);
},true);
rewriteTree(document.documentElement);
if(window.MutationObserver){
  const observer=new MutationObserver(records=>records.forEach(record=>{
    if(record.type==="attributes")rewriteNode(record.target);
    else record.addedNodes&&record.addedNodes.forEach(node=>{if(node.nodeType===1)rewriteTree(node);});
  }));
  observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["href","src","action","formaction","poster","data","srcset","xlink:href"]});
}
window.addEventListener("message",function(e){
  if(e.source!==parent||e.origin!==parentOrigin||!e.data)return;
  const type=e.data.type;
  if(type==="sluurm:history-back"){history.back();return;}
  if(type==="sluurm:history-forward"){history.forward();return;}
  if(type==="sluurm:reload"){location.reload();return;}
  if(type==="sluurm:eruda:set"){
    const enabled=Boolean(e.data.enabled);
    if(!enabled){if(window.eruda&&window.eruda._isShow)window.eruda.hide();return;}
    if(window.eruda){window.eruda.show();return;}
    if(window.__sluurmErudaLoading)return;
    window.__sluurmErudaLoading=true;
    const script=document.createElement("script");
    script.src="https://cdn.jsdelivr.net/npm/eruda";
    script.async=true;
    script.onload=function(){
      window.__sluurmErudaLoading=false;
      if(!window.eruda)return;
      window.eruda.init({container:document.body,tool:["console","elements","network","resources","info","snippets"],useShadowDom:true});
      window.eruda.show();
    };
    script.onerror=function(){window.__sluurmErudaLoading=false;};
    (document.head||document.documentElement).appendChild(script);
    return;
  }
  if(type!=="sluurm:run-userscripts"||!Array.isArray(e.data.scripts))return;
  e.data.scripts.forEach(function(item){
    if(!item||typeof item.code!=="string"||item.code.length>100000)return;
    try{const script=document.createElement("script");script.textContent=item.code;(document.head||document.documentElement).appendChild(script);script.remove();}catch{}
  });
});
const push=history.pushState,replace=history.replaceState;
history.pushState=function(){const r=push.apply(this,arguments);report();return r;};
history.replaceState=function(){const r=replace.apply(this,arguments);report();return r;};
window.addEventListener("popstate",report);
window.addEventListener("load",report,{once:true});
if(document.readyState==="complete")setTimeout(report,0);
})();</script>`
    const faviconTag = /<link\b[^>]*rel=["'](?:shortcut\s+)?icon["']/i.test(output) ? '' : '<link rel="icon" href="data:,">';
    // Preserve an upstream document's own <base> element. It is rewritten
    // above when its host is allowlisted; adding a second base before it
    // silently overrides the game's asset root (common in Unity/WebGL builds).
    const hasUpstreamBase = /<base\b/i.test(output);
    const headMarkup = '<head$1>' + (hasUpstreamBase ? '' : '<base href="' + prefix + currentPath.replace(/[^/]*$/, '') + '">') + faviconTag + openShim;
    if (/<head\b/i.test(output)) output = output.replace(/<head(\b[^>]*)>/i, headMarkup);
    else output = openShim + output;
  } else if (/css/i.test(contentType)) {
    output = output.replace(/url\(\s*(["']?)(https?:\/\/[^)"']+)\1\s*\)/gi, (all, quote, url) => 'url(' + quote + proxiedPath(host, url, currentPath) + quote + ')');
    output = output.replace(/url\(\s*(["']?)\/\/([^)"']+)\1\s*\)/gi, (all, quote, path) => 'url(' + quote + proxiedPath(host, 'https://' + path, currentPath) + quote + ')');
    output = output.replace(/url\(\s*(["']?)\/(?!\/|proxy\/)/gi, 'url($1' + prefix + '/');
    output = output.replace(/(@import\s+)(["'])(https?:\/\/[^"']+)\2/gi, (all, lead, quote, url) => lead + quote + proxiedPath(host, url, currentPath) + quote);
    output = output.replace(/(@import\s+)(["'])\/(?!\/|proxy\/)/gi, '$1$2' + prefix + '/');
  } else if (/svg\+xml/i.test(contentType)) {
    output = output.replace(absoluteUrlAttribute, (all, attr, quote, url) => attr + quote + proxiedPath(host, url, currentPath) + quote);
    output = output.replace(/(\b(?:href|xlink:href)\s*=\s*)(["'])\/(?!\/|proxy\/)/gi, '$1$2' + prefix + '/');
    output = output.replace(/url\(\s*(["']?)(https?:\/\/[^)"']+)\1\s*\)/gi, (all, quote, url) => 'url(' + quote + proxiedPath(host, url, currentPath) + quote + ')');
    output = output.replace(/url\(\s*(["']?)\/(?!\/|proxy\/)/gi, 'url($1' + prefix + '/');
  } else if (/json/i.test(contentType)) {
    output = output.replace(/(["'])(https?:\/\/[^"']+)\1/gi, (all, quote, url) => quote + proxiedPath(host, url, currentPath) + quote);
    output = output.replace(/(["'])(?:url|src|href|poster|image|thumbnail|icon)(["']\s*:\s*)(["'])\/(?!\/|proxy\/)/gi, '$1$2$3' + prefix + '/');
  } else if (/javascript|ecmascript/i.test(contentType)) {
    output = output.replace(/(["'])(https?:\/\/[^"']+)\1/gi, (all, quote, url) => quote + proxiedPath(host, url, currentPath) + quote);
    output = output.replace(/(["'])\/(?!\/|proxy\/)([^"'\s]*)\1/g, (all, quote, path) =>
      quote + prefix + '/' + path + quote);
  }
  return output;
}

function serviceWorkerProxyShim(host) {
  const encodedHost = JSON.stringify(host);
  return `;(function(){
if(!("ServiceWorkerGlobalScope" in self)||self.__sluurmProxyFetch)return;
self.__sluurmProxyFetch=true;
const initialHost=${encodedHost},nativeFetch=self.fetch.bind(self);
function encodeTarget(value){
  const bytes=new TextEncoder().encode(value);
  let binary="";
  for(let i=0;i<bytes.length;i++)binary+=String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/g,"");
}
function contextHost(){
  const match=self.location.pathname.match(/^\\/proxy\\/([^/]+)/);
  return match?match[1]:initialHost;
}
function proxyURL(value,base){
  try{
    let raw=value instanceof Request?value.url:value instanceof URL?value.href:String(value);
    if(!raw||/^(?:data:|blob:|javascript:|mailto:|tel:|about:|#)/i.test(raw))return raw;
    const u=new URL(raw,base||self.location.href);
    if(u.protocol==="http:")u.protocol="https:";
    if(u.protocol!=="https:"||u.username||u.password||!u.hostname)return raw;
    const route=u.pathname.match(/^\\/proxy\\/([^/]+)(\\/.*)?$/);
    if(u.origin===self.location.origin&&route)return u.href;
    const host=u.origin===self.location.origin?contextHost():u.hostname.toLowerCase();
    if(u.origin!==self.location.origin){
      return self.location.origin+"/proxy/"+host+"/~/"+encodeTarget(u.href);
    }
    return self.location.origin+"/proxy/"+host+(u.pathname||"/")+u.search+u.hash;
  }catch{return value instanceof URL?value.href:value instanceof Request?value.url:value;}
}
self.fetch=function(input,init){
  try{
    if(input instanceof Request){const next=proxyURL(input.url);if(next!==input.url)input=new Request(next,input);}
    else if(input instanceof URL)input=proxyURL(input.href);
    else input=proxyURL(input);
  }catch{}
  return nativeFetch.call(this,input,init);
};
if(typeof self.importScripts==="function"){
  const nativeImportScripts=self.importScripts.bind(self);
  self.importScripts=function(){return nativeImportScripts.apply(self,[...arguments].map(url=>proxyURL(url)));};
}
})();`;
}

async function proxyHttp(req, res) {
  const encodedTarget = req.proxyTarget instanceof URL ? req.proxyTarget : null;
  const requestedHost = String(req.params.host || (encodedTarget && encodedTarget.hostname) || '').toLowerCase();
  const legacyHost = canonicalProxyHost(requestedHost);
  const host = encodedTarget ? encodedTarget.hostname.toLowerCase() :
    (legacyHost || (isAllowedProxyHostname(requestedHost) ? requestedHost : null));
  if (!host) return res.status(403).type('text').send('This origin is not enabled. Add its exact HTTPS origin or a narrowly scoped subdomain rule to PROXY_ALLOWED_ORIGINS.');
  if (encodedTarget && !isAllowedProxyOrigin(encodedTarget)) {
    return res.status(403).type('text').send('The encoded target origin is not authorized.');
  }
  if (!await assertPublicProxyHost(host)) return res.status(403).type('text').send('This address is not a publicly reachable HTTPS website.');
  // The launcher embeds proxied documents cross-origin; remove Helmet/upstream frame blockers only on this route.
  res.removeHeader('X-Frame-Options');
  res.removeHeader('Cross-Origin-Resource-Policy');

  let target;
  if (encodedTarget) {
    // The complete URL was decoded and origin-authorized by the route middleware.
    target = new URL(encodedTarget.href);
  } else {
    let upstreamPath = req.originalUrl.replace(/^\/proxy\/[^/]+/, '') || '/';
    // Some bundled games resolve an already-proxied absolute URL against their
    // own <base> URL. Remove repeated /proxy/<same-host> segments.
    const repeatedPrefix = '/proxy/' + host;
    while (upstreamPath.includes(repeatedPrefix + '/')) {
      upstreamPath = upstreamPath.split(repeatedPrefix + '/').join('/');
    }
    target = new URL(upstreamPath, 'https://' + host);
  }
  const headers = { ...req.headers };
  // Never forward client-supplied IP/forwarding headers to an upstream site.
  // The upstream connection naturally uses this backend's public egress IP.
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (['host', 'connection', 'content-length', 'accept-encoding', 'forwarded', 'x-real-ip', 'true-client-ip', 'cf-connecting-ip', 'x-client-ip'].includes(lower) || lower.startsWith('x-forwarded-')) delete headers[key];
    if (lower.startsWith('sec-fetch-')) delete headers[key];
  }
  // Let fetch negotiate compressed responses; Node transparently decompresses them.
  headers['accept-encoding'] = 'gzip, deflate, br';
  if (headers.origin) headers.origin = target.origin;
  const encodedProxyReferer = /^https?:\/\/[^/]+\/proxy\/([^/]+)\/~\/([A-Za-z0-9_-]{8,8192})(?:[?#].*)?$/i.exec(headers.referer || '');
  const proxyReferer = /^https?:\/\/[^/]+\/proxy\/([^/]+)(\/.*)?$/i.exec(headers.referer || '');
  if (encodedProxyReferer) {
    try {
      const decodedReferer = decodeProxyTarget(encodedProxyReferer[2]);
      if (decodedReferer.hostname.toLowerCase() === encodedProxyReferer[1].toLowerCase()) {
        headers.referer = decodedReferer.href;
      } else {
        headers.referer = target.origin + '/';
      }
    } catch { headers.referer = target.origin + '/'; }
  } else if (proxyReferer) {
    headers.referer = 'https://' + proxyReferer[1] + (proxyReferer[2] || '/');
  } else if (!headers.referer || headers.referer.startsWith(FRONTEND_URL.replace(/\/+$/, ''))) {
    headers.referer = target.origin + '/';
  }

  try {
    let body;
    if (!['GET', 'HEAD'].includes(req.method)) {
      if (req.body !== undefined) {
        body = Buffer.from(JSON.stringify(req.body));
      } else {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        body = Buffer.concat(chunks);
      }
    }
    const upstream = await fetch(target, {
      method: req.method, headers, body, redirect: 'manual',
      dispatcher: upstreamAgent,
      signal: AbortSignal.timeout(65000)
    });
    const location = upstream.headers.get('location');
    if (location) {
      res.statusCode = upstream.status;
      for (const [key, value] of upstream.headers) {
        const lower = key.toLowerCase();
        if (hopHeaders.has(lower) || lower === 'location' || lower === 'set-cookie' ||
            lower === 'content-security-policy' || lower === 'content-security-policy-report-only' ||
            lower === 'x-frame-options' || lower === 'cross-origin-resource-policy') continue;
        res.setHeader(key, value);
      }
      const redirectCookies = upstream.headers.getSetCookie?.() || [];
      if (redirectCookies.length) {
        res.setHeader('Set-Cookie', redirectCookies.map(cookie =>
          cookie.replace(/;\s*Domain=[^;]*/ig, '').replace(/;\s*Path=\//ig, '; Path=' + proxyPrefix(host) + '/')
        ));
      }
      res.setHeader('Location', proxiedPath(host, location, target.pathname));
      res.setHeader('X-Sluurm-Proxy', '1');
      return res.end();
    }

    res.statusCode = upstream.status;
    const upstreamType = upstream.headers.get('content-type') || '';
    const ext = target.pathname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
    const inferredTypes = {
      html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
      js: 'application/javascript; charset=utf-8', mjs: 'application/javascript; charset=utf-8',
      css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8',
      svg: 'image/svg+xml', xml: 'application/xml; charset=utf-8',
      wasm: 'application/wasm'
    };
    // Use known file extensions as the source of truth for browser assets.
    // GitHub raw responses can label HTML as text/plain, which makes games show source.
    const contentType = inferredTypes[ext] || upstreamType;
    if (contentType) res.setHeader('Content-Type', contentType);
    // Service workers live under the host-specific proxy path, never the backend root.
    if (req.headers['service-worker'] === 'script') {
      res.setHeader('Service-Worker-Allowed', proxyPrefix(host) + '/');
    }
    for (const [key, value] of upstream.headers) {
      const lower = key.toLowerCase();
      if (hopHeaders.has(lower) || lower === 'set-cookie' || lower === 'content-type' ||
          ((ext === 'html' || ext === 'htm') && lower === 'content-disposition') ||
          lower === 'content-security-policy' || lower === 'content-security-policy-report-only' ||
          lower === 'x-frame-options' || lower === 'cross-origin-resource-policy' ||
          lower === 'cross-origin-embedder-policy' || lower === 'cross-origin-opener-policy') continue;
      res.setHeader(key, value);
    }
    const cookies = upstream.headers.getSetCookie?.() || [];
    if (cookies.length) {
      res.setHeader('Set-Cookie', cookies.map(cookie =>
        cookie.replace(/;\s*Domain=[^;]*/ig, '').replace(/;\s*Path=\//ig, '; Path=' + proxyPrefix(host) + '/')
      ));
    }
    res.setHeader('X-Sluurm-Proxy', '1');
    if (req.method === 'HEAD' || upstream.status === 204 || upstream.status === 304 || !upstream.body) return res.end();

    if (textTypes.test(contentType)) {
      let rewritten = rewriteUpstreamText(await upstream.text(), host, target.pathname, contentType);
      const isServiceWorker = req.headers['service-worker'] === 'script' ||
        req.headers['sec-fetch-dest'] === 'serviceworker';
      if (isServiceWorker && /javascript|ecmascript/i.test(contentType)) {
        rewritten = serviceWorkerProxyShim(host) + rewritten;
      }
      res.removeHeader('content-length');
      return res.end(rewritten);
    }
    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) await new Promise(resolve => res.once('drain', resolve));
    }
    return res.end();
  } catch (error) {
    console.error('proxy request failed:', error.message);
    if (!res.headersSent) res.status(502).type('text').send('The configured app host could not be reached.');
    else res.end();
  }
}

const websocketAgent = new https.Agent({ keepAlive: true, lookup: safeLookup });
const proxy = httpProxy.createProxyServer({
  agent: websocketAgent, changeOrigin: true, secure: true, xfwd: true, ws: true,
  cookieDomainRewrite: '', autoRewrite: true, followRedirects: false,
  timeout: 60000, proxyTimeout: 60000
});
proxy.on('error', (error, req, res) => {
  console.error('proxy websocket error:', error.message);
  if (res && !res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
  if (res && !res.writableEnded) res.end('The configured app host could not be reached.');
});

// Encoded full-target route. The hostname in the path is checked against the
// decoded URL, and the decoded origin must match PROXY_ALLOWED_ORIGINS.
app.use('/proxy/:host/~/:encodedTarget', (req, res) => {
  try {
    const target = decodeProxyTarget(req.params.encodedTarget);
    const routeHost = String(req.params.host || '').toLowerCase();
    if (target.hostname.toLowerCase() !== routeHost) {
      return res.status(400).type('text').send('Encoded target hostname does not match its route.');
    }
    if (!isAllowedProxyOrigin(target)) {
      return res.status(403).type('text').send('The encoded target origin is not authorized.');
    }
    req.proxyTarget = target;
    return proxyHttp(req, res);
  } catch (error) {
    return res.status(400).type('text').send('Invalid encoded target URL.');
  }
});
app.use('/proxy/:host', proxyHttp);

server.on('upgrade', async (req, socket, head) => {
  const encodedMatch = req.url.match(/^\/proxy\/([^/]+)\/~\/([A-Za-z0-9_-]{8,8192})(?:\?.*)?$/);
  if (encodedMatch) {
    try {
      const host = encodedMatch[1].toLowerCase();
      const target = decodeProxyTarget(encodedMatch[2]);
      if (target.hostname.toLowerCase() !== host || !isAllowedProxyOrigin(target) ||
          !await assertPublicProxyHost(host)) return socket.destroy();
      req.url = target.pathname + target.search;
      return proxy.ws(req, socket, head, {
        target: 'wss://' + target.host, agent: websocketAgent, changeOrigin: true,
        secure: true, headers: { host: target.host }
      });
    } catch {
      return socket.destroy();
    }
  }
  const match = req.url.match(/^\/proxy\/([^/]+)(\/.*)?$/);
  if (!match) return socket.destroy();
  const requestedHost = match[1].toLowerCase();
  const host = canonicalProxyHost(requestedHost) ||
    (isAllowedProxyHostname(requestedHost) ? requestedHost : null);
  if (!host || !await assertPublicProxyHost(host)) return socket.destroy();
  req.url = match[2] || '/';
  proxy.ws(req, socket, head, {
    target: 'wss://' + host, agent: websocketAgent, changeOrigin: true, secure: true, headers: { host }
  });
});

server.on('close', () => { upstreamAgent.close().catch(error => console.error('upstream pool close:', error.message)); });

server.listen(PORT, () => {
  console.log(`Sluurm backend listening on port ${PORT}`);
});
