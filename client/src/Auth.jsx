import { useState } from 'react';
import { api, setToken } from './api.js';
import { useApp } from './context.js';

export function InactiveNotice() {
  const { config } = useApp();
  const days = config.inactiveAccountDays ?? 60;
  return (
    <p className="hint" data-testid="inactive-notice">
      2ヶ月（60日）ログインがないアカウントは自動削除されます。
      {days !== 60 ? `このサーバーの設定は${days}日です。` : '投稿やチャットも一緒に削除され、同じユーザー名で登録し直せます。'}
    </p>
  );
}

export function Auth({ mode }) {
  const app = useApp();
  const isRegister = mode === 'register';
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const data = await api(isRegister ? '/api/register' : '/api/login', {
        method: 'POST',
        body: { username: username.trim(), password },
      });
      setToken(data.token);
      app.setMe(data.user);
      app.setUnread(data.unread || 0);
      app.toast(isRegister ? '登録しました' : 'ログインしました');
      app.navigate('/');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="column">
      <header className="page-head">
        <h1>{isRegister ? '新規登録' : 'ログイン'}</h1>
        <p>ユーザー名とパスワードだけです。メールアドレスや電話番号は要りません。</p>
      </header>
      <form className="card settings-card" onSubmit={submit}>
        <label className="field-label" htmlFor="auth-username">
          ユーザー名（{app.config.usernameMin}〜{app.config.usernameMax}文字）
        </label>
        <input
          id="auth-username"
          data-testid={isRegister ? 'register-username' : 'login-username'}
          value={username}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="username"
          maxLength={app.config.usernameMax}
          onChange={(event) => setUsername(event.target.value)}
        />
        <label className="field-label" htmlFor="auth-password">
          パスワード（{app.config.passwordMin}文字以上）
        </label>
        <input
          id="auth-password"
          data-testid={isRegister ? 'register-password' : 'login-password'}
          type="password"
          autoComplete={isRegister ? 'new-password' : 'current-password'}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <InactiveNotice />
        {error ? <p className="form-error" role="alert" data-testid="auth-error">{error}</p> : null}
        <div className="composer-actions">
          <button className="btn seal" type="submit" data-testid={isRegister ? 'register-submit' : 'login-submit'} disabled={busy}>
            {busy ? '送信中…' : isRegister ? '登録する' : 'ログイン'}
          </button>
        </div>
      </form>
      <p className="auth-switch">
        <button
          type="button"
          className="text-back"
          onClick={() => app.navigate(isRegister ? '/login' : '/register')}
        >
          {isRegister ? 'アカウントがある方はログイン' : 'はじめての方は新規登録'}
        </button>
      </p>
    </div>
  );
}
