import { useCallback, useEffect, useRef, useState } from 'react';
import { api, clearToken, copyText, getToken, readEvents, setToken } from './api.js';
import { AppContext } from './context.js';
import { Timeline, Thread } from './Timeline.jsx';
import { Chat } from './Chat.jsx';
import { useLiveRefresh } from './live.js';
import { Settings } from './Settings.jsx';
import { Auth } from './Auth.jsx';
import { Admin } from './Admin.jsx';
import {
  BrandMark,
  IconChat,
  IconSettings,
  IconTimeline,
  Modal,
  ToastStack,
} from './ui.jsx';

const DEFAULT_CONFIG = {
  postMax: 500,
  messageMax: 1000,
  nicknameMax: 20,
  usernameMin: 3,
  usernameMax: 20,
  passwordMin: 8,
  inactiveAccountDays: 60,
  usingDefaultAdminKey: false,
  reasons: ['スパム', '誹謗中傷', '違法・危険な内容', 'その他'],
};

function parseRoute(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/admin') return { name: 'admin' };
  if (path === '/settings') return { name: 'settings' };
  if (path === '/login') return { name: 'login' };
  if (path === '/register') return { name: 'register' };
  if (path.startsWith('/thread/')) return { name: 'thread', id: decodeURIComponent(path.slice('/thread/'.length)) };
  if (path === '/chat') return { name: 'chat', id: null };
  if (path.startsWith('/chat/')) return { name: 'chat', id: decodeURIComponent(path.slice('/chat/'.length)) };
  return { name: 'timeline', id: null };
}

export function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));
  const navigate = useCallback((path) => {
    if (window.location.pathname !== path) window.history.pushState({}, '', path);
    setRoute(parseRoute(path));
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  if (route.name === 'admin') return <Admin />;
  return <MainApp route={route} navigate={navigate} />;
}

function MainApp({ route, navigate }) {
  const [me, setMe] = useState(null);
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [unread, setUnread] = useState(0);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState('');
  const [toasts, setToasts] = useState([]);
  const [policy, setPolicy] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const resolveRef = useRef(null);
  const subs = useRef(new Set());
  const mainRef = useRef(null);

  const subscribe = useCallback((fn) => {
    subs.current.add(fn);
    return () => subs.current.delete(fn);
  }, []);

  const publish = useCallback((event, data) => {
    for (const fn of subs.current) fn(event, data);
  }, []);

  const toast = useCallback((message) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((current) => [...current, { id, message }].slice(-2));
    setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id));
    }, 2400);
  }, []);

  const confirm = useCallback((opts) => new Promise((resolve) => {
    resolveRef.current = resolve;
    setConfirmState(opts);
  }), []);

  const settle = useCallback((value) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setConfirmState(null);
    resolve?.(value);
  }, []);

  const refreshUnread = useCallback(async () => {
    const data = await api('/api/unread');
    setUnread(data.count || 0);
  }, []);

  const openChat = useCallback(async (username) => {
    if (!me) {
      toast('ログインすると個別チャットを始められます');
      navigate('/login');
      return;
    }
    try {
      const data = await api('/api/rooms', { method: 'POST', body: { username } });
      navigate(`/chat/${data.room.id}`);
    } catch (err) {
      toast(err.message);
    }
  }, [me, navigate, toast]);

  const openPolicy = useCallback(() => setPolicy(true), []);

  async function boot() {
    setBooting(true);
    setBootError('');
    try {
      const nextConfig = await api('/api/config').catch(() => DEFAULT_CONFIG);
      setConfig({ ...DEFAULT_CONFIG, ...nextConfig });
      const token = getToken();
      if (!token) {
        setMe(null);
        setUnread(0);
        return;
      }
      try {
        const session = await api('/api/session', { method: 'POST', body: { token } });
        setToken(session.token);
        setMe(session.user);
        setUnread(session.unread || 0);
      } catch (err) {
        if (err.status === 401) {
          clearToken();
          setMe(null);
          setUnread(0);
          return;
        }
        throw err;
      }
    } catch (err) {
      setBootError(err.message || '接続できませんでした');
    } finally {
      setBooting(false);
    }
  }

  useEffect(() => {
    boot();
  }, []);

  useEffect(() => {
    if (!me) return undefined;
    let stop = false;
    let ctrl;
    let timer;
    const wait = (ms) => new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
    });
    const connect = async () => {
      let delay = 800;
      while (!stop) {
        if (document.hidden) {
          await wait(2000);
          continue;
        }
        ctrl = new AbortController();
        try {
          await readEvents((event, data) => publish(event, data), ctrl.signal);
          delay = 800;
        } catch {
          if (stop) return;
        }
        if (stop) return;
        await wait(document.hidden ? 2000 : delay);
        delay = Math.min(delay * 2, 8000);
      }
    };
    const onVisibility = () => {
      if (document.hidden) ctrl?.abort();
    };
    document.addEventListener('visibilitychange', onVisibility);
    connect();
    return () => {
      stop = true;
      ctrl?.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [me?.username, publish]);

  useLiveRefresh(() => {
    if (me) refreshUnread().catch(() => {});
  }, subscribe, 'message,room', 6000, me?.username || '');

  useEffect(() => {
    const titles = {
      timeline: 'タイムライン',
      thread: '返信',
      chat: '個別チャット',
      settings: '設定',
      login: 'ログイン',
      register: '新規登録',
    };
    document.title = `${titles[route.name] || 'ぱみのけ'} · ぱみのけ`;
    mainRef.current?.scrollTo?.(0, 0);
  }, [route.name, route.id]);

  const go = useCallback((path) => {
    navigate(path);
  }, [navigate]);

  if (booting) {
    return (
      <div className="boot">
        <BrandMark />
        <p>読み込んでいます</p>
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="boot">
        <BrandMark />
        <p>{bootError}</p>
        <button type="button" className="btn seal" onClick={boot}>再試行</button>
      </div>
    );
  }

  const chatOpen = route.name === 'chat' && !!route.id;
  const context = {
    me,
    setMe,
    config,
    navigate: go,
    toast,
    confirm,
    subscribe,
    openChat,
    openPolicy,
    setUnread,
    unread,
  };

  return (
    <AppContext.Provider value={context}>
      <div className={chatOpen ? 'shell chat-open' : 'shell'} key={me?.username || 'guest'}>
        <aside className="side">
          <div className="brand">
            <BrandMark />
            <span>
              <strong className="brand-name">ぱみのけ</strong>
              <small>ユーザー名で話す</small>
            </span>
          </div>
          <nav className="nav" aria-label="メイン">
            <button
              type="button"
              className={route.name === 'timeline' || route.name === 'thread' ? 'nav-item active' : 'nav-item'}
              data-testid="nav-timeline"
              aria-current={route.name === 'timeline' ? 'page' : undefined}
              onClick={() => go('/')}
            >
              <IconTimeline />
              <span className="nav-label">タイムライン</span>
            </button>
            <button
              type="button"
              className={route.name === 'chat' ? 'nav-item active' : 'nav-item'}
              data-testid="nav-chat"
              aria-current={route.name === 'chat' ? 'page' : undefined}
              onClick={() => go('/chat')}
            >
              <IconChat />
              <span className="nav-label">個別チャット</span>
              {unread > 0 ? (
                <span className="unread" data-testid="unread-badge">{unread > 99 ? '99+' : unread}</span>
              ) : null}
            </button>
            <button
              type="button"
              className={route.name === 'settings' || route.name === 'login' || route.name === 'register' ? 'nav-item active' : 'nav-item'}
              data-testid="nav-settings"
              aria-current={route.name === 'settings' ? 'page' : undefined}
              onClick={() => go(me ? '/settings' : '/login')}
            >
              <IconSettings />
              <span className="nav-label">{me ? '設定' : 'ログイン'}</span>
            </button>
          </nav>
          <div className="side-foot">
            <button type="button" className="side-link" data-testid="open-policy" onClick={() => setPolicy(true)}>
              利用規約・削除ポリシー
            </button>
            {me ? (
              <div className="idcard">
                <div className="idcard-label">ユーザー名</div>
                {me.nickname?.trim() ? <div className="idcard-nick" data-testid="my-nick">{me.nickname.trim()}</div> : null}
                <div className="idcard-row">
                  <code data-testid="my-username">{me.username}</code>
                  <button
                    type="button"
                    className="copy-id"
                    data-testid="copy-username"
                    onClick={async () => {
                      await copyText(me.username);
                      toast('ユーザー名をコピーしました');
                    }}
                  >
                    コピー
                  </button>
                </div>
              </div>
            ) : (
              <div className="idcard">
                <div className="idcard-label">アカウント</div>
                <div className="guest-actions">
                  <button type="button" className="copy-id" onClick={() => go('/login')}>ログイン</button>
                  <button type="button" className="copy-id" onClick={() => go('/register')}>登録</button>
                </div>
              </div>
            )}
          </div>
        </aside>
        <main className={route.name === 'chat' ? 'main chat-mode' : 'main'} ref={mainRef}>
          <div className={route.name === 'chat' ? 'view view-chat' : 'view'}>
            {route.name === 'timeline' ? <Timeline /> : null}
            {route.name === 'thread' ? <Thread postId={route.id} /> : null}
            {route.name === 'chat' ? <Chat roomId={route.id} /> : null}
            {route.name === 'settings' && me ? <Settings /> : null}
            {(route.name === 'login' || (route.name === 'settings' && !me)) && !me ? <Auth mode="login" /> : null}
            {route.name === 'register' && !me ? <Auth mode="register" /> : null}
            {(route.name === 'login' || route.name === 'register') && me ? <Settings /> : null}
          </div>
          {route.name !== 'chat' ? (
            <footer className="footer">
              <button type="button" onClick={() => setPolicy(true)}>利用規約・削除ポリシー</button>
              <a href="/admin">運営画面</a>
            </footer>
          ) : null}
        </main>
        <ToastStack toasts={toasts} />
        {policy ? (
          <Modal title="利用規約・削除ポリシー" onClose={() => setPolicy(false)}>
            <div className="prose">
              <Policy />
            </div>
            <div className="modal-actions">
              <button type="button" className="btn" data-testid="policy-close" onClick={() => setPolicy(false)}>閉じる</button>
            </div>
          </Modal>
        ) : null}
        {confirmState ? (
          <Modal title={confirmState.title} onClose={() => settle(false)}>
            <p>{confirmState.body}</p>
            <div className="modal-actions">
              <button type="button" className="btn ghost" data-testid="confirm-no" autoFocus onClick={() => settle(false)}>
                キャンセル
              </button>
              <button
                type="button"
                className={confirmState.danger ? 'btn danger' : 'btn seal'}
                data-testid="confirm-yes"
                onClick={() => settle(true)}
              >
                {confirmState.confirmLabel || 'OK'}
              </button>
            </div>
          </Modal>
        ) : null}
      </div>
    </AppContext.Provider>
  );
}

function Policy() {
  return (
    <>
      <h3>利用規約</h3>
      <ul>
        <li>ぱみのけは、ユーザー名とパスワードで登録して使う掲示と1対1チャットの試作です。メールアドレスと電話番号は要りません。</li>
        <li>パスワードは平文では保存せず、ソルト付きのハッシュだけを保存します。ログイン後のセッショントークンはブラウザの localStorage に保存し、サーバーにはそのハッシュだけを保存します。</li>
        <li>2ヶ月（60日）ログインがないアカウントは自動削除されます。そのユーザーのセッション、投稿、返信、個別チャット、ブロックも一緒に削除され、同じユーザー名で登録し直せます。</li>
        <li>違法行為、暴力や自傷の助長、誹謗中傷、嫌がらせ、差別、わいせつ、スパム、他人の個人情報の投稿を禁止します。</li>
        <li>この試作は通信の秘匿を保証しません。個人を特定できる情報は書かないでください。データは永続を保証しません。</li>
      </ul>
      <h3>削除ポリシー</h3>
      <ul>
        <li>自分の投稿と自分のメッセージは、いつでも自分で削除できます。</li>
        <li>運営は管理画面から投稿を削除できます。</li>
        <li>ブロックすると、お互いに新しいメッセージを送れなくなります。過去のメッセージは残ります。解除できるのはブロックした本人だけです。</li>
      </ul>
    </>
  );
}
