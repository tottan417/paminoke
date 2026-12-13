import { useState } from 'react';
import { api, clearToken, copyText } from './api.js';
import { useApp } from './context.js';
import { InactiveNotice } from './Auth.jsx';

export function Settings() {
  const app = useApp();
  const [nickname, setNickname] = useState(app.me.nickname || '');
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const data = await api('/api/me', { method: 'PATCH', body: { nickname } });
      app.setMe(data.user);
      app.toast(data.user.nickname ? '表示名を保存しました' : '表示名をクリアしました');
    } catch (err) {
      app.toast(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    const ok = await app.confirm({
      title: 'ログアウトしますか？',
      body: 'このブラウザのログイン状態が消えます。ユーザー名とパスワードで、またログインできます。',
      confirmLabel: 'ログアウト',
      danger: true,
    });
    if (!ok) return;
    setLeaving(true);
    try {
      await api('/api/logout', { method: 'POST', body: {} });
    } catch {
      /* セッションが切れていても、端末側のログイン状態は消す */
    }
    clearToken();
    app.setMe(null);
    app.setUnread(0);
    app.toast('ログアウトしました');
    app.navigate('/');
    setLeaving(false);
  }

  return (
    <div className="column">
      <header className="page-head">
        <h1>設定</h1>
        <p>このアカウントのユーザー名です。メールアドレスは使いません。</p>
      </header>
      <section className="card settings-card">
        <h2>ユーザー名</h2>
        <p>個別チャットは、このユーザー名を相手に伝えて始められます。表示名を空にすると、タイムラインにはユーザー名が出ます。</p>
        <code className="big-id" data-testid="settings-username">{app.me.username}</code>
        <button
          type="button"
          className="btn"
          onClick={async () => {
            await copyText(app.me.username);
            app.toast('ユーザー名をコピーしました');
          }}
        >
          ユーザー名をコピー
        </button>
      </section>
      <form className="card settings-card" onSubmit={save}>
        <h2>表示名</h2>
        <p>未設定のときは、ユーザー名がそのまま表示されます。</p>
        <label className="field-label" htmlFor="nickname">表示名（{app.config.nicknameMax}文字まで）</label>
        <input
          id="nickname"
          data-testid="nickname"
          value={nickname}
          maxLength={app.config.nicknameMax}
          placeholder="未設定"
          onChange={(event) => setNickname(event.target.value)}
        />
        <div className="composer-actions">
          <button className="btn seal" type="submit" data-testid="nickname-save" disabled={busy}>
            {busy ? '保存中…' : '保存する'}
          </button>
        </div>
      </form>
      <section className="card settings-card">
        <h2>ルール</h2>
        <InactiveNotice />
        <button type="button" className="btn ghost" onClick={app.openPolicy}>利用規約・削除ポリシーを見る</button>
      </section>
      <section className="card settings-card danger-zone">
        <h2>ログアウト</h2>
        <p>ログアウトすると、このブラウザでは投稿や個別チャットができなくなります。アカウント自体は残ります。</p>
        <button type="button" className="btn danger" data-testid="logout" disabled={leaving} onClick={logout}>
          ログアウト
        </button>
      </section>
    </div>
  );
}
