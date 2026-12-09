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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// Railway sits behind one trusted reverse proxy; this keeps client IP handling valid.
app.set('trust proxy', 1);
const server = createServer(app);
const PORT = Number(process.env.PORT || 3000);
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://githubmememem.github.io/sluurm/';
const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error('Set JWT_SECRET to a random value of at least 32 characters.');
  process.exit(1);
}

const allowedHosts = new Set(
  (process.env.PROXY_ALLOWED_HOSTS || '')
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
);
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
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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
app.use(express.json({ limit: '20kb' }));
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

const getUser = db.prepare(
  'SELECT id, username, password_hash FROM users WHERE username = ?'
);
const addUser = db.prepare(
  'INSERT INTO users (username, password_hash) VALUES (?, ?)'
);
const makeToken = user => jwt.sign(
  { sub: String(user.id), username: user.username },
  JWT_SECRET,
  { expiresIn: '14d', issuer: 'sluurm' }
);
const validUsername = name =>
  typeof name === 'string' && /^[a-zA-Z0-9_ -]{1,32}$/.test(name.trim());
const validPassword = password =>
  typeof password === 'string' && password.length >= 1 && password.length <= 200;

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
  if (!validPassword(password)) {
    return res.status(400).json({
      error: 'Password must be between 1 and 200 characters.'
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

const proxy = httpProxy.createProxyServer({
  changeOrigin: true,
  secure: true,
  xfwd: true,
  ws: true,
  cookieDomainRewrite: '',
  autoRewrite: true,
  followRedirects: false,
  timeout: 20000,
  proxyTimeout: 20000
});

// Raw GitHub serves source files as text/plain. Give browser-launched app assets
// their real MIME types so HTML, scripts, styles, and modules execute correctly.
proxy.on('proxyRes', (proxyRes, req) => {
  const extension = path.extname(String(req.url || '').split('?')[0]).toLowerCase();
  const contentTypes = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.wasm': 'application/wasm'
  };
  if (contentTypes[extension]) proxyRes.headers['content-type'] = contentTypes[extension];
});

proxy.on('error', (error, req, res) => {
  console.error('proxy error:', error.message);
  if (res && !res.headersSent) {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
  }
  if (res && !res.writableEnded) {
    res.end('The configured app host could not be reached.');
  }
});

app.use('/proxy/:host', (req, res) => {
  const host = String(req.params.host || '').toLowerCase();

  if (!allowedHosts.has(host)) {
    return res.status(403).type('text').send(
      'This host is not in Sluurm’s proxy allowlist.'
    );
  }
  if (host.includes(':') || host.includes('@') || host.includes('..')) {
    return res.status(400).send('Invalid host.');
  }

  const upstreamPath = req.originalUrl.replace(/^\/proxy\/[^/]+/, '') || '/';
  req.url = upstreamPath;
  proxy.web(req, res, {
    target: `https://${host}`,
    changeOrigin: true,
    secure: true,
    headers: { host }
  });
});

server.on('upgrade', (req, socket, head) => {
  const match = req.url.match(/^\/proxy\/([^/]+)(\/.*)?$/);
  if (!match || !allowedHosts.has(match[1].toLowerCase())) {
    return socket.destroy();
  }

  const host = match[1].toLowerCase();
  req.url = match[2] || '/';
  proxy.ws(req, socket, head, {
    target: `wss://${host}`,
    changeOrigin: true,
    secure: true,
    headers: { host }
  });
});

server.listen(PORT, () => {
  console.log(`Sluurm backend listening on port ${PORT}`);
});
