import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  error.expose = true;
  throw error;
}

function withTx(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* already closed */
    }
    throw error;
  }
}

const USERNAME_MIN = 3;
const USERNAME_MAX = 20;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const derived = scryptSync(password, parts[1], 32);
  const expected = Buffer.from(parts[2], 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

const DUMMY_PASSWORD_HASH = hashPassword('dummy-password-not-used');

export function parseUsername(raw) {
  const username = String(raw ?? '').replace(/\u0000/g, '').trim();
  if (!username) fail(400, 'ユーザー名を入力してください');
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) {
    fail(400, `ユーザー名は${USERNAME_MIN}文字以上${USERNAME_MAX}文字以内にしてください`);
  }
  if (!/^[\p{L}\p{N}_-]+$/u.test(username)) {
    fail(400, 'ユーザー名は文字・数字・アンダーバー・ハイフンだけ使えます');
  }
  return username;
}

export function parsePassword(raw) {
  const password = String(raw ?? '');
  if (!password) fail(400, 'パスワードを入力してください');
  if (password.length < PASSWORD_MIN) fail(400, `パスワードは${PASSWORD_MIN}文字以上にしてください`);
  if (password.length > PASSWORD_MAX) fail(400, `パスワードは${PASSWORD_MAX}文字以内にしてください`);
  return password;
}

function resetLegacySchema(db) {
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  if (!exists) return;
  const cols = db.prepare('PRAGMA table_info(users)').all();
  const names = new Set(cols.map((col) => col.name));
  const pk = cols.find((col) => Number(col.pk) > 0);
  if (names.has('username') && names.has('password_hash') && pk?.name === 'username') return;
  db.exec('PRAGMA foreign_keys = OFF');
  for (const table of ['reports', 'blocks', 'messages', 'rooms', 'posts', 'sessions', 'users']) {
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  }
  db.exec('PRAGMA foreign_keys = ON');
}

export function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  resetLegacySchema(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      nickname TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      last_login_at INTEGER,
      is_seed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      username TEXT NOT NULL REFERENCES users(username),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      author_id TEXT REFERENCES users(username),
      guest_name TEXT,
      body TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      parent_id TEXT REFERENCES posts(id),
      created_at INTEGER NOT NULL,
      deleted_at INTEGER,
      hidden INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      user_a TEXT NOT NULL REFERENCES users(username),
      user_b TEXT NOT NULL REFERENCES users(username),
      a_read_at INTEGER NOT NULL DEFAULT 0,
      b_read_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      UNIQUE(user_a, user_b)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id),
      sender_id TEXT NOT NULL REFERENCES users(username),
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      deleted_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS blocks (
      blocker_id TEXT NOT NULL REFERENCES users(username),
      blocked_id TEXT NOT NULL REFERENCES users(username),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (blocker_id, blocked_id)
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      reporter_id TEXT NOT NULL REFERENCES users(username),
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      created_at INTEGER NOT NULL,
      UNIQUE(reporter_id, target_type, target_id)
    );
    CREATE INDEX IF NOT EXISTS idx_posts_timeline ON posts(parent_id, hidden, created_at);
    CREATE INDEX IF NOT EXISTS idx_posts_feed ON posts(parent_id, deleted_at, hidden, created_at);
    CREATE INDEX IF NOT EXISTS idx_posts_author ON posts(author_id);
    CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(room_id, sender_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_username ON sessions(username);
    CREATE INDEX IF NOT EXISTS idx_rooms_user_a ON rooms(user_a);
    CREATE INDEX IF NOT EXISTS idx_rooms_user_b ON rooms(user_b);
    CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_id);
  `);
  const userCols = db.prepare('PRAGMA table_info(users)').all();
  if (userCols.length && !userCols.some((col) => col.name === 'last_login_at')) {
    db.exec('ALTER TABLE users ADD COLUMN last_login_at INTEGER');
  }
  migratePostsForGuests(db);
  ensureIndexes(db);
  seedIfEmpty(db);
  return db;
}

function migratePostsForGuests(db) {
  const cols = db.prepare('PRAGMA table_info(posts)').all();
  if (!cols.length) return;
  const names = new Set(cols.map((col) => col.name));
  const authorCol = names.has('author_username') ? 'author_username' : names.has('author_id') ? 'author_id' : null;
  if (!authorCol) return;
  const authorInfo = cols.find((col) => col.name === authorCol);
  const needsRebuild = authorCol !== 'author_id'
    || Number(authorInfo.notnull) === 1
    || !names.has('guest_name');
  if (!needsRebuild) return;

  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE posts_guest_mig (
        id TEXT PRIMARY KEY,
        author_id TEXT,
        guest_name TEXT,
        body TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        parent_id TEXT,
        created_at INTEGER NOT NULL,
        deleted_at INTEGER,
        hidden INTEGER NOT NULL DEFAULT 0
      )
    `);
    const guestSelect = names.has('guest_name') ? 'guest_name' : 'NULL';
    const hiddenSelect = names.has('hidden') ? 'COALESCE(hidden, 0)' : '0';
    const deletedSelect = names.has('deleted_at') ? 'deleted_at' : 'NULL';
    const tagsSelect = names.has('tags') ? "COALESCE(tags, '[]')" : "'[]'";
    db.exec(`
      INSERT INTO posts_guest_mig (id, author_id, guest_name, body, tags, parent_id, created_at, deleted_at, hidden)
      SELECT id, ${authorCol}, ${guestSelect}, body, ${tagsSelect}, parent_id, created_at, ${deletedSelect}, ${hiddenSelect}
      FROM posts
    `);
    db.exec('DROP TABLE posts');
    db.exec('ALTER TABLE posts_guest_mig RENAME TO posts');
    db.exec('CREATE INDEX IF NOT EXISTS idx_posts_timeline ON posts(parent_id, hidden, created_at)');
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    db.exec('PRAGMA foreign_keys = ON');
    throw error;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

function ensureIndexes(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_posts_timeline ON posts(parent_id, hidden, created_at);
    CREATE INDEX IF NOT EXISTS idx_posts_feed ON posts(parent_id, deleted_at, hidden, created_at);
    CREATE INDEX IF NOT EXISTS idx_posts_author ON posts(author_id);
    CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(room_id, sender_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_username ON sessions(username);
    CREATE INDEX IF NOT EXISTS idx_users_last_login ON users(is_seed, last_login_at);
    CREATE INDEX IF NOT EXISTS idx_rooms_user_a ON rooms(user_a);
    CREATE INDEX IF NOT EXISTS idx_rooms_user_b ON rooms(user_b);
    CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_id);
  `);
  const reports = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'reports'").get();
  if (reports) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_reports_target ON reports(target_type, target_id)');
  }
}

function seedIfEmpty(db) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM posts').get().c;
  if (count > 0) return;
  const now = Date.now();
  withTx(db, () => {
    const insertUser = db.prepare(
      'INSERT INTO users (username, password_hash, nickname, created_at, last_login_at, is_seed) VALUES (?, ?, ?, ?, ?, 1)',
    );
    const sealed = hashPassword(randomBytes(24).toString('hex'));
    insertUser.run('kazemachi', sealed, '風待ち', now - 8 * 86400000, now);
    insertUser.run('yuki', sealed, 'ゆき', now - 8 * 86400000, now);
    insertUser.run('morinohashi', sealed, '森の端', now - 8 * 86400000, now);
    const insertPost = db.prepare(
      'INSERT INTO posts (id, author_id, body, tags, parent_id, created_at, hidden) VALUES (?, ?, ?, ?, ?, ?, 0)',
    );
    insertPost.run(
      'p_seed_001',
      'kazemachi',
      '初めてここに来た。名前を決めなくても、そのままで書いていいのが少し楽だ。今日の帰り道、空が思ったより明るかった。',
      JSON.stringify(['はじめまして', '日常']),
      null,
      now - 5 * 3600000,
    );
    insertPost.run(
      'p_seed_002',
      'morinohashi',
      '転職したい気持ちはあるのに、求人票を開くとすぐ閉じたくなる。同じところで止まっている人はいますか。',
      JSON.stringify(['相談', '仕事']),
      null,
      now - 2 * 3600000,
    );
    insertPost.run(
      'p_seed_004',
      'yuki',
      'います。何がしたいかより、何を減らしたいかから考えたら、少しだけ動けました。',
      '[]',
      'p_seed_002',
      now - 70 * 60000,
    );
    insertPost.run(
      'p_seed_003',
      'yuki',
      '夜中の思いつきを、自分だけのメモではなく、ここに置いてみる。朝になったら消したくなることが多いけれど、今夜は残しておく。',
      JSON.stringify(['夜', 'メモ']),
      null,
      now - 35 * 60000,
    );
  });
}

export function publicUser(row) {
  return {
    username: row.username,
    nickname: row.nickname || '',
    createdAt: row.created_at,
    sample: !!row.is_seed,
  };
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function findUser(db, username) {
  if (!username) return null;
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) || null;
}

function createSession(db, username) {
  const token = randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token_hash, username, created_at) VALUES (?, ?, ?)').run(
    hashToken(token),
    username,
    Date.now(),
  );
  return token;
}

export function userByToken(db, token) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  return db.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.username = s.username WHERE s.token_hash = ?`,
  ).get(hashToken(token)) || null;
}

export function inactiveDays() {
  const value = Number(process.env.INACTIVE_ACCOUNT_DAYS ?? 60);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 60;
}

function sameUsername(left, right) {
  return left.localeCompare(right, 'en', { sensitivity: 'accent' }) === 0;
}

export function deleteAccount(db, username) {
  const user = findUser(db, username);
  if (!user || user.is_seed) return false;
  const name = user.username;
  withTx(db, () => {
    const ownPosts = db.prepare('SELECT id FROM posts WHERE author_id = ?').all(name).map((row) => row.id);
    let childPosts = [];
    if (ownPosts.length) {
      const marks = ownPosts.map(() => '?').join(',');
      childPosts = db.prepare(`SELECT id FROM posts WHERE parent_id IN (${marks})`).all(...ownPosts)
        .map((row) => row.id)
        .filter((id) => !ownPosts.includes(id));
    }
    const rooms = db.prepare('SELECT id FROM rooms WHERE user_a = ? OR user_b = ?').all(name, name).map((row) => row.id);
    const messageIds = new Set(
      db.prepare('SELECT id FROM messages WHERE sender_id = ?').all(name).map((row) => row.id),
    );
    if (rooms.length) {
      const marks = rooms.map(() => '?').join(',');
      for (const row of db.prepare(`SELECT id FROM messages WHERE room_id IN (${marks})`).all(...rooms)) {
        messageIds.add(row.id);
      }
    }
    const hasReports = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'reports'").get();
    if (hasReports) {
      db.prepare('DELETE FROM reports WHERE reporter_id = ?').run(name);
      for (const id of [...childPosts, ...ownPosts]) {
        db.prepare(`DELETE FROM reports WHERE target_type = 'post' AND target_id = ?`).run(id);
      }
      for (const id of messageIds) {
        db.prepare(`DELETE FROM reports WHERE target_type = 'message' AND target_id = ?`).run(id);
      }
    }
    for (const id of messageIds) db.prepare('DELETE FROM messages WHERE id = ?').run(id);
    for (const id of rooms) db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
    db.prepare('DELETE FROM blocks WHERE blocker_id = ? OR blocked_id = ?').run(name, name);
    for (const id of childPosts) db.prepare('DELETE FROM posts WHERE id = ?').run(id);
    for (const id of ownPosts) db.prepare('DELETE FROM posts WHERE id = ?').run(id);
    db.prepare('DELETE FROM sessions WHERE username = ?').run(name);
    db.prepare('DELETE FROM users WHERE username = ?').run(name);
  });
  return true;
}

export function purgeInactiveAccounts(db, now = Date.now()) {
  const cutoff = now - inactiveDays() * 24 * 60 * 60 * 1000;
  const stale = db.prepare(
    'SELECT username FROM users WHERE is_seed = 0 AND last_login_at IS NOT NULL AND last_login_at <= ?',
  ).all(cutoff);
  const removed = [];
  for (const row of stale) {
    if (deleteAccount(db, row.username)) removed.push(row.username);
  }
  return removed;
}

export function registerUser(db, username, password) {
  purgeInactiveAccounts(db);
  const name = parseUsername(username);
  const secret = parsePassword(password);
  if (findUser(db, name)) fail(409, 'このユーザー名はすでに使われています');
  const now = Date.now();
  try {
    db.prepare(
      'INSERT INTO users (username, password_hash, nickname, created_at, last_login_at, is_seed) VALUES (?, ?, ?, ?, ?, 0)',
    ).run(name, hashPassword(secret), '', now, now);
  } catch (error) {
    if (String(error.message).includes('UNIQUE')) fail(409, 'このユーザー名はすでに使われています');
    throw error;
  }
  const user = findUser(db, name);
  return { token: createSession(db, user.username), user };
}

export function loginUser(db, username, password) {
  const removed = purgeInactiveAccounts(db);
  const name = parseUsername(username);
  const secret = parsePassword(password);
  if (removed.some((item) => sameUsername(item, name))) {
    fail(401, '長期間ログインがなかったため、このアカウントは削除されています。同じユーザー名で新しく登録できます。');
  }
  const user = findUser(db, name);
  const ok = verifyPassword(secret, user?.password_hash || DUMMY_PASSWORD_HASH);
  if (!user || !ok || user.is_seed) fail(401, 'ユーザー名かパスワードが違います');
  db.prepare('UPDATE users SET last_login_at = ? WHERE username = ?').run(Date.now(), user.username);
  return { token: createSession(db, user.username), user: findUser(db, user.username) };
}

export function deleteSession(db, token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

export function setNickname(db, username, nickname) {
  db.prepare('UPDATE users SET nickname = ? WHERE username = ?').run(nickname, username);
  return findUser(db, username);
}

const POST_SELECT = `
  SELECT
    p.id, p.author_id, p.guest_name, p.body, p.parent_id, p.created_at, p.hidden, p.deleted_at,
    u.nickname AS author_nickname,
    u.is_seed AS author_sample,
    (SELECT COUNT(*) FROM posts r WHERE r.parent_id = p.id AND r.deleted_at IS NULL AND r.hidden = 0) AS reply_count,
    (SELECT r.body FROM posts r WHERE r.parent_id = p.id AND r.deleted_at IS NULL AND r.hidden = 0 ORDER BY r.created_at DESC LIMIT 1) AS latest_body,
    (SELECT r.author_id FROM posts r WHERE r.parent_id = p.id AND r.deleted_at IS NULL AND r.hidden = 0 ORDER BY r.created_at DESC LIMIT 1) AS latest_author_id,
    (SELECT r.guest_name FROM posts r WHERE r.parent_id = p.id AND r.deleted_at IS NULL AND r.hidden = 0 ORDER BY r.created_at DESC LIMIT 1) AS latest_guest_name,
    (SELECT ru.nickname FROM posts r LEFT JOIN users ru ON ru.username = r.author_id WHERE r.parent_id = p.id AND r.deleted_at IS NULL AND r.hidden = 0 ORDER BY r.created_at DESC LIMIT 1) AS latest_nickname
  FROM posts p
  LEFT JOIN users u ON u.username = p.author_id
`;

function mapPost(row, viewerId) {
  const guest = !row.author_id;
  const guestLabel = String(row.guest_name || '').trim() || '名無し';
  return {
    id: row.id,
    body: row.body,
    parentId: row.parent_id,
    createdAt: row.created_at,
    hidden: !!row.hidden,
    replyCount: row.reply_count || 0,
    mine: !guest && row.author_id === viewerId,
    author: guest
      ? { username: '', nickname: guestLabel, sample: false, guest: true }
      : {
          username: row.author_id,
          nickname: row.author_nickname || '',
          sample: !!row.author_sample,
          guest: false,
        },
    latestReply: row.latest_body
      ? {
          body: row.latest_body,
          username: row.latest_author_id || '',
          nickname: row.latest_nickname || row.latest_guest_name || (row.latest_author_id ? '' : '名無し'),
          guest: !row.latest_author_id,
        }
      : null,
  };
}

export function listTimeline(db, viewerId) {
  const rows = db.prepare(
    `${POST_SELECT} WHERE p.parent_id IS NULL AND p.deleted_at IS NULL AND p.hidden = 0 ORDER BY p.created_at DESC LIMIT 100`,
  ).all();
  return rows.map((row) => mapPost(row, viewerId));
}

export function getThread(db, viewerId, postId) {
  let row = db.prepare(`${POST_SELECT} WHERE p.id = ?`).get(postId);
  if (!row) fail(404, '投稿が見つかりません');
  if (row.parent_id) {
    row = db.prepare(`${POST_SELECT} WHERE p.id = ?`).get(row.parent_id);
    if (!row) fail(404, '投稿が見つかりません');
  }
  if (row.deleted_at || row.hidden) fail(404, 'この投稿は表示できません');
  const replies = db.prepare(
    `${POST_SELECT} WHERE p.parent_id = ? AND p.deleted_at IS NULL AND p.hidden = 0 ORDER BY p.created_at ASC`,
  ).all(row.id);
  return {
    post: mapPost(row, viewerId),
    replies: replies.map((reply) => mapPost(reply, viewerId)),
  };
}

export function createPost(db, { authorId, guestName, body, tags, parentId }) {
  return withTx(db, () => {
    if (parentId) {
      const parent = db.prepare('SELECT * FROM posts WHERE id = ?').get(parentId);
      if (!parent || parent.deleted_at || parent.hidden) fail(404, '返信先の投稿が見つかりません');
      if (parent.parent_id) fail(400, '返信への返信はできません。元の投稿に返信してください。');
    }
    const id = `p_${randomBytes(8).toString('hex')}`;
    db.prepare(
      'INSERT INTO posts (id, author_id, guest_name, body, tags, parent_id, created_at, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
    ).run(id, authorId || null, authorId ? null : guestName, body, JSON.stringify(tags), parentId || null, Date.now());
    const row = db.prepare(`${POST_SELECT} WHERE p.id = ?`).get(id);
    return mapPost(row, authorId || null);
  });
}

export function deleteOwnPost(db, userId, postId) {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post || post.deleted_at) fail(404, '投稿が見つかりません');
  if (post.author_id !== userId) fail(403, '削除できるのは自分の投稿だけです');
  db.prepare('UPDATE posts SET deleted_at = ? WHERE id = ?').run(Date.now(), postId);
  return { postId };
}

function blockState(db, me, peer) {
  const byMe = db.prepare('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(me, peer);
  const byPeer = db.prepare('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(peer, me);
  return {
    blockedByMe: !!byMe,
    blockedByPeer: !!byPeer,
    canSend: !byMe && !byPeer,
  };
}

function roomIdFor(a, b) {
  const [x, y] = [a, b].sort();
  return `dm_${createHash('sha256').update(`${x}|${y}`).digest('hex').slice(0, 20)}`;
}

function assertMember(db, roomId, userId) {
  const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  if (!room || (room.user_a !== userId && room.user_b !== userId)) fail(404, 'チャットが見つかりません');
  return room;
}

function mapRoom(db, room, me) {
  const peerId = room.user_a === me ? room.user_b : room.user_a;
  const peer = findUser(db, peerId);
  const last = db.prepare(
    'SELECT * FROM messages WHERE room_id = ? ORDER BY created_at DESC LIMIT 1',
  ).get(room.id);
  const readAt = room.user_a === me ? room.a_read_at : room.b_read_at;
  const unread = db.prepare(
    'SELECT COUNT(*) AS c FROM messages WHERE room_id = ? AND sender_id != ? AND deleted_at IS NULL AND created_at > ?',
  ).get(room.id, me, readAt).c;
  const blocks = blockState(db, me, peerId);
  return {
    id: room.id,
    createdAt: room.created_at,
    peer: peer
      ? { username: peer.username, nickname: peer.nickname || '', sample: !!peer.is_seed }
      : { username: peerId, nickname: '', sample: false },
    unread,
    canSend: blocks.canSend,
    blockedByMe: blocks.blockedByMe,
    lastMessage: last
      ? {
          body: last.deleted_at ? '' : last.body,
          createdAt: last.created_at,
          mine: last.sender_id === me,
          deleted: !!last.deleted_at,
        }
      : null,
  };
}

export function listRooms(db, userId) {
  const rooms = db.prepare('SELECT * FROM rooms WHERE user_a = ? OR user_b = ?').all(userId, userId);
  return rooms
    .map((room) => mapRoom(db, room, userId))
    .sort((a, b) => (b.lastMessage?.createdAt || b.createdAt) - (a.lastMessage?.createdAt || a.createdAt));
}

export function getRoom(db, userId, roomId) {
  return mapRoom(db, assertMember(db, roomId, userId), userId);
}

export function openRoom(db, userId, peerName) {
  const requested = parseUsername(peerName);
  const peer = findUser(db, requested);
  if (!peer) fail(404, 'そのユーザー名は見つかりません');
  const peerId = peer.username;
  if (peerId === userId) fail(400, '自分自身とはチャットできません');
  const id = roomIdFor(userId, peerId);
  const existing = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id);
  if (!existing) {
    const [userA, userB] = [userId, peerId].sort();
    db.prepare(
      'INSERT INTO rooms (id, user_a, user_b, a_read_at, b_read_at, created_at) VALUES (?, ?, ?, 0, 0, ?)',
    ).run(id, userA, userB, Date.now());
  }
  const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(id);
  return mapRoom(db, room, userId);
}

function mapMessage(row, viewerId) {
  const deleted = !!row.deleted_at;
  return {
    id: row.id,
    roomId: row.room_id,
    senderId: row.sender_id,
    body: deleted ? '' : row.body,
    createdAt: row.created_at,
    deleted,
    mine: row.sender_id === viewerId,
  };
}

export function listMessages(db, userId, roomId) {
  assertMember(db, roomId, userId);
  const rows = db.prepare(
    `SELECT m.id, m.room_id, m.sender_id, m.body, m.created_at, m.deleted_at
     FROM messages m
     WHERE m.room_id = ?
     ORDER BY m.created_at DESC
     LIMIT 200`,
  ).all(roomId);
  return rows.reverse().map((row) => mapMessage(row, userId));
}

export function sendMessage(db, userId, roomId, body) {
  return withTx(db, () => {
    const room = assertMember(db, roomId, userId);
    const peerId = room.user_a === userId ? room.user_b : room.user_a;
    if (!blockState(db, userId, peerId).canSend) fail(403, '現在このチャットには送信できません');
    const id = `m_${randomBytes(8).toString('hex')}`;
    const now = Date.now();
    db.prepare(
      'INSERT INTO messages (id, room_id, sender_id, body, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(id, roomId, userId, body, now);
    return {
      message: mapMessage(
        { id, room_id: roomId, sender_id: userId, body, created_at: now, deleted_at: null },
        userId,
      ),
      roomId,
      userIds: [room.user_a, room.user_b],
    };
  });
}

export function deleteOwnMessage(db, userId, messageId) {
  const message = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
  if (!message) fail(404, 'メッセージが見つかりません');
  if (message.sender_id !== userId) fail(403, '削除できるのは自分のメッセージだけです');
  if (!message.deleted_at) {
    db.prepare('UPDATE messages SET deleted_at = ? WHERE id = ?').run(Date.now(), messageId);
  }
  const room = db.prepare('SELECT * FROM rooms WHERE id = ?').get(message.room_id);
  return { roomId: message.room_id, userIds: [room.user_a, room.user_b] };
}

export function setBlock(db, userId, roomId, on) {
  const room = assertMember(db, roomId, userId);
  const peerId = room.user_a === userId ? room.user_b : room.user_a;
  if (on) {
    db.prepare(
      'INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)',
    ).run(userId, peerId, Date.now());
  } else {
    db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').run(userId, peerId);
  }
  const fresh = db.prepare('SELECT * FROM rooms WHERE id = ?').get(roomId);
  return { room: mapRoom(db, fresh, userId), userIds: [room.user_a, room.user_b] };
}

export function markRead(db, userId, roomId) {
  const room = assertMember(db, roomId, userId);
  const now = Date.now();
  if (room.user_a === userId) db.prepare('UPDATE rooms SET a_read_at = ? WHERE id = ?').run(now, roomId);
  else db.prepare('UPDATE rooms SET b_read_at = ? WHERE id = ?').run(now, roomId);
}

export function unreadCount(db, userId) {
  return db.prepare(
    `SELECT COUNT(*) AS c
     FROM messages m
     JOIN rooms r ON r.id = m.room_id
     WHERE m.deleted_at IS NULL
       AND m.sender_id != ?
       AND (
         (r.user_a = ? AND m.created_at > r.a_read_at)
         OR (r.user_b = ? AND m.created_at > r.b_read_at)
       )`,
  ).get(userId, userId, userId).c;
}

export function listAdminPosts(db) {
  const rows = db.prepare(
    `SELECT p.id, p.body, p.parent_id, p.created_at, p.author_id, p.guest_name, u.nickname AS author_nickname
     FROM posts p
     LEFT JOIN users u ON u.username = p.author_id
     WHERE p.deleted_at IS NULL
     ORDER BY p.created_at DESC
     LIMIT 200`,
  ).all();
  return rows.map((row) => {
    const guest = !row.author_id;
    return {
      id: row.id,
      body: row.body,
      parentId: row.parent_id,
      createdAt: row.created_at,
      author: guest
        ? { username: '', nickname: String(row.guest_name || '').trim() || '名無し', guest: true }
        : { username: row.author_id, nickname: row.author_nickname || '', guest: false },
    };
  });
}

export function adminDeletePost(db, postId) {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post) fail(404, '投稿が見つかりません');
  if (!post.deleted_at) db.prepare('UPDATE posts SET deleted_at = ? WHERE id = ?').run(Date.now(), postId);
  return { postId };
}
