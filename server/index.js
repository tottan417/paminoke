import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  adminDeletePost,
  createPost,
  deleteOwnMessage,
  deleteOwnPost,
  deleteSession,
  fail,
  getRoom,
  getThread,
  listAdminPosts,
  listMessages,
  listRooms,
  listTimeline,
  inactiveDays,
  loginUser,
  markRead,
  purgeInactiveAccounts,
  openDatabase,
  openRoom,
  parsePassword,
  parseUsername,
  publicUser,
  registerUser,
  sendMessage,
  setBlock,
  setNickname,
  unreadCount,
  userByToken,
} from './db.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'client', 'dist');
const DEFAULT_ADMIN_KEY = 'kage-demo-2026';
const POST_MAX = 500;
const MESSAGE_MAX = 1000;
const NICK_MAX = 20;
const USERNAME_MIN = 3;
const USERNAME_MAX = 20;
const PASSWORD_MIN = 8;

loadEnv(path.join(root, '.env'));

const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(root, 'data', 'kagebanashi.sqlite');
const db = openDatabase(dbPath);
const streams = new Set();
const hits = new Map();

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index < 1) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (process.env[key] == null) process.env[key] = value;
  }
}

function clean(value) {
  return String(value ?? '').replace(/\u0000/g, '').replace(/\r\n/g, '\n');
}

function parseText(value, { min = 1, max, label }) {
  const text = clean(value).trim();
  if (text.length < min) fail(400, `${label}を入力してください`);
  if (text.length > max) fail(400, `${label}は${max}文字以内にしてください`);
  return text;
}

function limit(key, max, windowMs) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((time) => now - time < windowMs);
  if (recent.length >= max) fail(429, '操作が集中しています。しばらく待ってから再度お試しください。');
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10000) hits.clear();
}

function adminKey() {
  return process.env.ADMIN_KEY || DEFAULT_ADMIN_KEY;
}

function adminOk(provided) {
  const expected = Buffer.from(adminKey());
  const given = Buffer.from(String(provided || ''));
  if (given.length !== expected.length) {
    timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(given, expected);
}

function broadcast(event, data, userIds = null) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of streams) {
    if (userIds && !userIds.includes(client.userId)) continue;
    try {
      client.res.write(frame);
    } catch {
      streams.delete(client);
    }
  }
}

function route(fn) {
  return (req, res, next) => {
    try {
      fn(req, res, next);
    } catch (error) {
      next(error);
    }
  };
}

function tokenFrom(req) {
  const header = req.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

let lastSweep = 0;
function sweepInactive(force = false) {
  const now = Date.now();
  if (!force && now - lastSweep < 60_000) return;
  lastSweep = now;
  purgeInactiveAccounts(db);
}

function readUser(req) {
  sweepInactive(false);
  const token = tokenFrom(req);
  return token ? userByToken(db, token) : null;
}

function requireUser(req, res, next) {
  try {
    const user = readUser(req);
    if (!user) fail(401, 'ログインしてください');
    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
}

function requireAdmin(req, res, next) {
  if (!adminOk(req.get('x-admin-key'))) {
    res.status(401).json({ error: '管理キーが正しくありません' });
    return;
  }
  next();
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '64kb' }));

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

app.get('/api/config', (req, res) => {
  res.json({
    postMax: POST_MAX,
    messageMax: MESSAGE_MAX,
    nicknameMax: NICK_MAX,
    usernameMin: USERNAME_MIN,
    usernameMax: USERNAME_MAX,
    passwordMin: PASSWORD_MIN,
    inactiveAccountDays: inactiveDays(),
    usingDefaultAdminKey: !process.env.ADMIN_KEY,
  });
});

app.post('/api/register', route((req, res) => {
  const username = parseUsername(req.body?.username);
  const password = parsePassword(req.body?.password);
  limit(`register:${username}`, 10, 60_000);
  limit(`register-ip:${req.ip || 'local'}`, 30, 60_000);
  const created = registerUser(db, username, password);
  res.status(201).json({ user: publicUser(created.user), token: created.token, unread: 0 });
}));

app.post('/api/login', route((req, res) => {
  const username = parseUsername(req.body?.username);
  const password = parsePassword(req.body?.password);
  limit(`login:${username}`, 20, 60_000);
  limit(`login-ip:${req.ip || 'local'}`, 60, 60_000);
  const result = loginUser(db, username, password);
  res.json({
    user: publicUser(result.user),
    token: result.token,
    unread: unreadCount(db, result.user.username),
  });
}));

app.post('/api/logout', requireUser, route((req, res) => {
  deleteSession(db, tokenFrom(req));
  res.json({ ok: true });
}));

app.post('/api/session', route((req, res) => {
  sweepInactive(true);
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  const existing = token ? userByToken(db, token) : null;
  if (!existing) fail(401, 'ログインしてください');
  res.json({ user: publicUser(existing), token, unread: unreadCount(db, existing.username) });
}));

app.patch('/api/me', requireUser, route((req, res) => {
  limit(`nick:${req.user.username}`, 20, 60_000);
  const nickname = clean(req.body?.nickname).replace(/[\r\n\t]/g, ' ').trim();
  if (nickname.length > NICK_MAX) fail(400, `表示名は${NICK_MAX}文字以内にしてください`);
  const user = setNickname(db, req.user.username, nickname);
  res.json({ user: publicUser(user) });
}));

app.get('/api/posts', route((req, res) => {
  const user = readUser(req);
  res.json({ posts: listTimeline(db, user?.username || null) });
}));

app.get('/api/posts/:id', route((req, res) => {
  const user = readUser(req);
  res.json(getThread(db, user?.username || null, req.params.id));
}));

function parseGuestName(raw) {
  const name = clean(raw).replace(/[\r\n\t]/g, ' ').trim();
  if (!name) return '名無し';
  if (name.length > NICK_MAX) fail(400, `名前は${NICK_MAX}文字以内にしてください`);
  return name;
}

app.post('/api/posts', route((req, res) => {
  const user = readUser(req);
  const body = parseText(req.body?.body, { max: POST_MAX, label: '本文' });
  const parentId = typeof req.body?.parentId === 'string' && req.body.parentId ? req.body.parentId : null;
  if (user) limit(`post:${user.username}`, 20, 60_000);
  else limit(`guest-post:${req.ip || 'local'}`, 20, 60_000);
  const post = createPost(db, {
    authorId: user ? user.username : null,
    guestName: user ? null : parseGuestName(req.body?.guestName),
    body,
    tags: [],
    parentId,
  });
  broadcast('post', { action: 'created', postId: post.id });
  res.status(201).json({ post });
}));

app.delete('/api/posts/:id', requireUser, route((req, res) => {
  const result = deleteOwnPost(db, req.user.username, req.params.id);
  broadcast('post', { action: 'deleted', postId: result.postId });
  res.json({ ok: true });
}));

app.get('/api/unread', requireUser, route((req, res) => {
  res.json({ count: unreadCount(db, req.user.username) });
}));

app.get('/api/rooms', requireUser, route((req, res) => {
  res.json({ rooms: listRooms(db, req.user.username) });
}));

app.post('/api/rooms', requireUser, route((req, res) => {
  limit(`room:${req.user.username}`, 30, 60_000);
  const username = clean(req.body?.username).trim();
  const room = openRoom(db, req.user.username, username);
  res.json({ room });
}));

app.get('/api/rooms/:id', requireUser, route((req, res) => {
  res.json({ room: getRoom(db, req.user.username, req.params.id) });
}));

app.get('/api/rooms/:id/messages', requireUser, route((req, res) => {
  res.json({ messages: listMessages(db, req.user.username, req.params.id) });
}));

app.post('/api/rooms/:id/messages', requireUser, route((req, res) => {
  limit(`msg:${req.user.username}`, 40, 60_000);
  const body = parseText(req.body?.body, { max: MESSAGE_MAX, label: 'メッセージ' });
  const result = sendMessage(db, req.user.username, req.params.id, body);
  broadcast('message', { action: 'created', roomId: result.roomId }, result.userIds);
  res.status(201).json({ message: result.message });
}));

app.post('/api/rooms/:id/read', requireUser, route((req, res) => {
  markRead(db, req.user.username, req.params.id);
  res.json({ ok: true, count: unreadCount(db, req.user.username) });
}));

app.post('/api/rooms/:id/block', requireUser, route((req, res) => {
  if (typeof req.body?.on !== 'boolean') fail(400, 'リクエストが不正です');
  const result = setBlock(db, req.user.username, req.params.id, req.body.on);
  broadcast('room', { action: 'block', roomId: req.params.id }, result.userIds);
  res.json({ room: result.room });
}));

app.delete('/api/messages/:id', requireUser, route((req, res) => {
  const result = deleteOwnMessage(db, req.user.username, req.params.id);
  broadcast('message', { action: 'deleted', roomId: result.roomId }, result.userIds);
  res.json({ ok: true });
}));

app.get('/api/events', requireUser, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('event: hello\ndata: {}\n\n');
  const client = { res, userId: req.user.username };
  streams.add(client);
  const timer = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(timer);
      streams.delete(client);
    }
  }, 15000);
  req.on('close', () => {
    clearInterval(timer);
    streams.delete(client);
  });
});

app.get('/api/admin/posts', requireAdmin, route((req, res) => {
  res.json({ posts: listAdminPosts(db) });
}));

app.post('/api/admin/posts/:id/delete', requireAdmin, route((req, res) => {
  const result = adminDeletePost(db, req.params.id);
  broadcast('post', { action: 'deleted', postId: result.postId });
  res.json({ ok: true });
}));

app.use('/api', (req, res) => {
  res.status(404).json({ error: '見つかりません' });
});

app.use('/assets', express.static(path.join(distDir, 'assets'), {
  immutable: true,
  maxAge: '365d',
  setHeaders(res) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  },
}));
app.use(express.static(distDir, { index: false, maxAge: 0 }));
app.get('*', (req, res) => {
  if (path.extname(req.path)) {
    res.status(404).type('text/plain; charset=utf-8').send('Not found');
    return;
  }
  const indexFile = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexFile)) {
    res.status(503).type('text/plain; charset=utf-8').send('フロントエンドが未ビルドです。npm run build を実行してください。');
    return;
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(indexFile);
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'リクエストを読み取れませんでした' });
    return;
  }
  if (err.expose) {
    res.status(err.status || 500).json({ error: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'サーバーエラーが発生しました' });
});

const port = Number(process.env.PORT) || 3000;
try {
  purgeInactiveAccounts(db);
} catch (error) {
  console.error(error);
}
const purgeTimer = setInterval(() => {
  try {
    purgeInactiveAccounts(db);
  } catch (error) {
    console.error(error);
  }
}, 60 * 60 * 1000);
purgeTimer.unref();
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`ぱみのけ listening on http://0.0.0.0:${port}`);
});
server.timeout = 0;
server.requestTimeout = 0;

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
