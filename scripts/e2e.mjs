import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 3456;
const base = `http://127.0.0.1:${port}`;
const dbPath = path.join(os.tmpdir(), `kagebanashi-e2e-${process.pid}.sqlite`);
const shotDir = '/opt/cursor/artifacts/kagebanashi';
const adminKey = 'kage-demo-2026';
const passA = 'madobe-pass1';
const passB = 'yozora-pass1';

fs.mkdirSync(shotDir, { recursive: true });
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true });

if (!fs.existsSync(path.join(root, 'client', 'dist', 'index.html'))) {
  console.error('client/dist がありません。npm run build を先に実行してください。');
  process.exit(1);
}

const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    DB_PATH: dbPath,
    ADMIN_KEY: adminKey,
    INACTIVE_ACCOUNT_DAYS: '60',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let logs = '';
child.stdout.on('data', (chunk) => {
  logs += chunk;
  if (logs.length > 20000) logs = logs.slice(-12000);
});
child.stderr.on('data', (chunk) => {
  logs += chunk;
  process.stderr.write(chunk);
});

const fail = (message) => {
  const error = new Error(message);
  throw error;
};

async function waitHealth() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  fail('サーバーが起動しませんでした');
}

async function call(token, urlPath, opts = {}) {
  const res = await fetch(base + urlPath, {
    method: opts.method || 'GET',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function isShown(locator) {
  const count = await locator.count();
  for (let i = 0; i < count; i += 1) {
    if (await locator.nth(i).isVisible()) return true;
  }
  return false;
}

async function visible(locator, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await isShown(locator)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  fail(`表示されませんでした: ${locator}`);
}

async function gone(locator, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (!(await isShown(locator))) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  fail('消えるはずの表示が残っています');
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(shotDir, name) });
}

function step(name) {
  console.log(`• ${name}`);
}

async function register(page, username, password) {
  await page.goto(`${base}/register`);
  await page.getByTestId('register-username').fill(username);
  await page.getByTestId('register-password').fill(password);
  await page.getByTestId('register-submit').click();
}

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  await waitHealth();
  const desktop = await browser.newContext({
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    viewport: { width: 1280, height: 900 },
  });
  const phone = await browser.newContext({
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const pageA = await desktop.newPage();
  const pageB = await phone.newPage();

  step('未ログインでもサンプル投稿を閲覧できる');
  await pageA.goto(base);
  await pageB.goto(base);
  await visible(pageA.getByText('初めてここに来た'));
  await visible(pageA.getByTestId('guest-name'));
  const stamp = await pageA.locator('[data-testid="post-card"]').filter({ hasText: '初めてここに来た' }).getByTestId('post-time').innerText();
  if (!/\d{1,2}月\d{1,2}日\s+\d{2}:\d{2}\s+JST/.test(stamp)) fail(`時刻がJSTではありません: ${stamp}`);
  await pageB.locator('[data-testid="post-card"]').filter({ hasText: '求人票を開く' }).getByTestId('open-dm').click();
  await visible(pageB.getByTestId('login-username'));

  step('未ログインで投稿・返信できる');
  await pageA.getByTestId('guest-name').fill('通りすがり');
  await pageA.getByTestId('post-body').fill('ゲストのひとこと');
  await pageA.getByTestId('post-submit').click();
  const guestCard = pageA.locator('[data-testid="post-card"]').filter({ hasText: 'ゲストのひとこと' });
  await visible(guestCard);
  await visible(guestCard.getByText('通りすがり'));
  if (await guestCard.getByTestId('open-dm').count()) fail('ゲスト投稿に個別チャットボタンがあります');
  await guestCard.getByTestId('open-replies').click();
  await pageA.getByTestId('reply-body').fill('ゲストからの返信');
  await pageA.getByTestId('reply-submit').click();
  await visible(pageA.getByText('ゲストからの返信'));
  const guestReply = pageA.locator('[data-testid="post-card"]').filter({ hasText: 'ゲストからの返信' });
  await visible(guestReply.getByText('名無し'));
  if (await guestReply.getByTestId('open-dm').count()) fail('ゲスト返信に個別チャットボタンがあります');
  await pageA.getByTestId('nav-timeline').click();

  step('新規登録と重複ユーザー名の拒否');
  await register(pageA, 'madobe', passA);
  await visible(pageA.getByTestId('my-username'));
  if ((await pageA.getByTestId('my-username').innerText()).trim() !== 'madobe') fail('登録後のユーザー名が違います');
  await pageA.reload();
  await visible(pageA.getByTestId('my-username'));
  if ((await pageA.getByTestId('my-username').innerText()).trim() !== 'madobe') fail('再読み込みでログインが外れました');
  const tokenA = await pageA.evaluate(() => localStorage.getItem('kagebanashi.token'));
  const html = await pageA.content();
  if (!tokenA || html.includes(tokenA)) fail('セッショントークンが画面に出ています');
  const db = new DatabaseSync(dbPath);
  const hashRow = db.prepare('SELECT password_hash FROM users WHERE username = ?').get('madobe');
  db.close();
  if (!hashRow?.password_hash?.startsWith('scrypt$') || hashRow.password_hash.includes(passA)) {
    fail('パスワードがソルト付きハッシュで保存されていません');
  }

  await register(pageB, 'madobe', passB);
  await visible(pageB.getByText('このユーザー名はすでに使われています'));
  await register(pageB, 'yozora', passB);
  await visible(pageB.getByTestId('my-username'));
  if ((await pageB.getByTestId('my-username').innerText()).trim() !== 'yozora') fail('Bのユーザー名が違います');

  step('ログアウト、誤パスワード、再ログイン');
  await pageA.getByTestId('nav-settings').click();
  await pageA.getByTestId('logout').click();
  await pageA.getByTestId('confirm-yes').click();
  await visible(pageA.getByTestId('guest-name'));
  await pageA.goto(`${base}/login`);
  await pageA.getByTestId('login-username').fill('madobe');
  await pageA.getByTestId('login-password').fill('wrong-password');
  await pageA.getByTestId('login-submit').click();
  await visible(pageA.getByText('ユーザー名かパスワードが違います'));
  await pageA.getByTestId('login-password').fill(passA);
  await pageA.getByTestId('login-submit').click();
  await visible(pageA.getByTestId('my-username'));

  step('投稿・返信・削除');
  await pageA.getByTestId('nav-settings').click();
  await pageA.getByTestId('nickname').fill('窓辺');
  await pageA.getByTestId('nickname-save').click();
  await visible(pageA.getByText('表示名を保存しました'));
  await pageA.getByTestId('nav-timeline').click();
  await pageA.getByTestId('post-body').fill('窓から見た月がきれいだった');
  if (await pageA.getByTestId('post-tags').count()) fail('タグ入力が残っています');
  await pageA.getByTestId('post-submit').click();
  const mine = pageA.locator('[data-testid="post-card"]').filter({ hasText: '窓から見た月がきれいだった' });
  await visible(mine);
  await visible(mine.getByText('窓辺'));
  await visible(mine.getByTestId('author-username'));
  if ((await mine.getByTestId('author-username').innerText()).trim() !== 'madobe') fail('投稿にユーザー名が出ていません');
  if (await mine.getByTestId('open-dm').count()) fail('自分の投稿に個別チャットボタンがあります');
  await shot(pageA, '04-timeline-desktop.png');

  const consult = pageA.locator('[data-testid="post-card"]').filter({ hasText: '求人票を開く' });
  await consult.getByTestId('open-replies').click();
  await pageA.getByTestId('reply-body').fill('何を減らすかから考える、という話は少し救われました');
  await pageA.getByTestId('reply-submit').click();
  await visible(pageA.getByText('何を減らすかから考える、という話は少し救われました'));
  await pageA.getByTestId('nav-timeline').click();
  await pageA.getByTestId('post-body').fill('この投稿はすぐに消します');
  await pageA.getByTestId('post-submit').click();
  const doomed = pageA.locator('[data-testid="post-card"]').filter({ hasText: 'この投稿はすぐに消します' });
  await visible(doomed);
  await doomed.getByTestId('delete-post').click();
  await pageA.getByTestId('confirm-yes').click();
  await gone(pageA.getByText('この投稿はすぐに消します'));

  const tokenNow = await pageA.evaluate(() => localStorage.getItem('kagebanashi.token'));
  const tooLong = await call(tokenNow, '/api/posts', { method: 'POST', body: { body: 'あ'.repeat(501) } });
  if (tooLong.status !== 400) fail(`500文字超過のステータスが違います: ${tooLong.status}`);
  const selfChat = await call(tokenNow, '/api/rooms', { method: 'POST', body: { username: 'madobe' } });
  if (selfChat.status !== 400) fail(`自分自身へのチャットが拒否されていません: ${selfChat.status}`);
  const stranger = await call(tokenNow, '/api/rooms', { method: 'POST', body: { username: 'nobody-here' } });
  if (stranger.status !== 404) fail(`存在しないユーザー名のステータスが違います: ${stranger.status}`);

  step('ユーザー名による個別チャット');
  await pageB.goto(base);
  await visible(pageB.getByText('窓から見た月がきれいだった'));
  await pageB.locator('[data-testid="post-card"]').filter({ hasText: '窓から見た月がきれいだった' }).getByTestId('open-dm').click();
  await pageB.getByTestId('chat-body').fill('その月、こっちも見えていました');
  await pageB.getByTestId('chat-send').click();
  await visible(pageB.locator('.messages').getByText('その月、こっちも見えていました'));
  await shot(pageB, '06-chat-mobile.png');

  await visible(pageA.getByTestId('unread-badge'));
  await pageA.getByTestId('nav-chat').click();
  await pageA.getByTestId('peer-username').fill('yozora');
  await pageA.getByTestId('peer-start').click();
  await visible(pageA.locator('.messages').getByText('その月、こっちも見えていました'));
  await pageA.getByTestId('chat-body').fill('同じ空でした');
  await pageA.getByTestId('chat-send').click();
  await visible(pageB.locator('.messages').getByText('同じ空でした'));

  await pageA.getByTestId('delete-message').click();
  await pageA.getByTestId('confirm-yes').click();
  await visible(pageB.locator('.messages').getByText('削除されたメッセージ'));
  if (await pageA.getByRole('button', { name: '通報' }).count()) fail('チャットに通報ボタンが残っています');

  step('ブロックと解除');
  await pageA.getByTestId('block-toggle').click();
  await pageA.getByTestId('confirm-yes').click();
  await visible(pageA.getByText('ブロック中です'));
  await visible(pageB.getByTestId('block-banner'));
  if (await pageB.getByTestId('chat-send').isEnabled()) fail('ブロック中なのに送信できます');
  await pageA.getByTestId('block-toggle').click();
  await pageA.getByTestId('confirm-yes').click();
  await visible(pageA.getByText('ブロックを解除しました'));
  await pageB.getByTestId('chat-body').fill('届いていますか');
  await pageB.getByTestId('chat-send').click({ timeout: 8000 });
  await visible(pageA.locator('.messages').getByText('届いていますか'));

  step('管理画面から投稿を削除');
  await pageA.goto(`${base}/`);
  await visible(pageA.getByText('ぱみのけ'));
  if (await pageA.getByRole('button', { name: '通報' }).count()) fail('タイムラインに通報ボタンが残っています');
  await pageA.goto(`${base}/admin`);
  await pageA.getByTestId('admin-key').fill('wrong-key');
  await pageA.getByTestId('admin-login').click();
  await visible(pageA.getByText('管理キーが正しくありません'));
  await pageA.getByTestId('admin-key').fill(adminKey);
  await pageA.getByTestId('admin-login').click();
  const moonRows = pageA.locator('[data-testid="admin-post"]').filter({ hasText: '窓から見た月がきれいだった' });
  await visible(moonRows);
  const guestAdmin = pageA.locator('[data-testid="admin-post"]').filter({ hasText: 'ゲストのひとこと' });
  await visible(guestAdmin);
  await guestAdmin.getByTestId('admin-delete').click();
  const deletedGuest = pageA.waitForResponse((res) => res.url().includes('/api/admin/posts/') && res.request().method() === 'POST' && res.ok());
  await pageA.getByTestId('confirm-yes').click();
  await deletedGuest;
  await gone(pageA.getByText('ゲストのひとこと'));
  await moonRows.getByTestId('admin-delete').click();
  const deletedPost = pageA.waitForResponse((res) => res.url().includes('/api/admin/posts/') && res.request().method() === 'POST' && res.ok());
  await pageA.getByTestId('confirm-yes').click();
  await deletedPost;
  await visible(pageA.getByText('削除しました'));
  await pageB.goto(base);
  await visible(pageB.getByText('初めてここに来た'));
  if (await isShown(pageB.getByText('窓から見た月がきれいだった'))) fail('管理画面で削除した投稿が残っています');

  step('60日未ログインのアカウント削除と再登録');
  const created = await call('', '/api/register', {
    method: 'POST',
    body: { username: 'sleepy', password: 'sleepy-pass1' },
  });
  if (created.status !== 201) fail(`sleepyの登録に失敗しました: ${created.status} ${created.data.error || ''}`);
  const sleepyToken = created.data.token;
  const sleepyPost = await call(sleepyToken, '/api/posts', {
    method: 'POST',
    body: { body: '消えるアカウントの投稿です' },
  });
  if (sleepyPost.status !== 201) fail('sleepyの投稿に失敗しました');
  await pageA.goto('about:blank');
  await pageB.goto('about:blank');
  const store = new DatabaseSync(dbPath);
  store.exec('PRAGMA busy_timeout = 3000');
  store.prepare('UPDATE users SET last_login_at = ? WHERE username = ?').run(Date.now() - 61 * 24 * 60 * 60 * 1000, 'sleepy');
  store.close();
  const denied = await call('', '/api/login', {
    method: 'POST',
    body: { username: 'sleepy', password: 'sleepy-pass1' },
  });
  if (denied.status !== 401 || !String(denied.data.error || '').includes('削除されています')) {
    fail(`期限切れログインの応答が違います: ${denied.status} ${denied.data.error || ''}`);
  }
  const expiredSession = await call(sleepyToken, '/api/session', { method: 'POST', body: { token: sleepyToken } });
  if (expiredSession.status !== 401) fail('削除済みアカウントのセッションが残っています');
  const after = await call(tokenNow, '/api/posts');
  if (after.data.posts?.some((post) => post.body.includes('消えるアカウントの投稿です'))) {
    fail('削除されたアカウントの投稿が残っています');
  }
  if (!after.data.posts?.some((post) => post.body.includes('初めてここに来た'))) {
    fail('サンプル投稿まで削除されています');
  }
  const again = await call('', '/api/register', {
    method: 'POST',
    body: { username: 'sleepy', password: 'sleepy-pass2' },
  });
  if (again.status !== 201 || again.data.user?.username !== 'sleepy') {
    fail(`同じユーザー名で再登録できません: ${again.status} ${again.data.error || ''}`);
  }
  const relog = await call('', '/api/login', {
    method: 'POST',
    body: { username: 'sleepy', password: 'sleepy-pass1' },
  });
  if (relog.status !== 401) fail('削除前のパスワードでログインできてしまいました');

  console.log('e2e ok');
} catch (error) {
  console.error(error);
  console.error(logs.slice(-4000));
  try {
    const pages = browser.contexts().flatMap((context) => context.pages());
    for (let i = 0; i < pages.length; i += 1) {
      await pages[i].screenshot({ path: path.join(shotDir, `failure-${i}.png`) });
    }
  } catch {
    /* ignore screenshot errors */
  }
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  child.kill('SIGTERM');
}
