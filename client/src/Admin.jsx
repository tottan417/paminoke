import { useEffect, useState } from 'react';
import { BrandMark, Modal, TimeText } from './ui.jsx';
import { displayName } from './format.js';

export function Admin() {
  const [key, setKey] = useState(() => sessionStorage.getItem('kagebanashi.adminKey') || '');
  const [authed, setAuthed] = useState(false);
  const [posts, setPosts] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [demo, setDemo] = useState(false);

  useEffect(() => {
    document.title = '運営 · ぱみのけ';
    fetch('/api/config')
      .then((res) => res.json())
      .then((data) => setDemo(!!data.usingDefaultAdminKey))
      .catch(() => {});
    if (sessionStorage.getItem('kagebanashi.adminKey')) {
      load(sessionStorage.getItem('kagebanashi.adminKey'));
    }
  }, []);

  async function load(adminKey) {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/admin/posts', { headers: { 'X-Admin-Key': adminKey } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '読み込めませんでした');
      sessionStorage.setItem('kagebanashi.adminKey', adminKey);
      setKey(adminKey);
      setPosts(data.posts || []);
      setAuthed(true);
    } catch (err) {
      setAuthed(false);
      sessionStorage.removeItem('kagebanashi.adminKey');
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-page">
      <div className="admin-wrap">
        <header className="admin-head">
          <a className="brand" href="/">
            <BrandMark />
            <span>
              <strong>ぱみのけ</strong>
              <small>運営</small>
            </span>
          </a>
          <a href="/">タイムラインへ</a>
        </header>
        {!authed ? (
          <form
            className="card settings-card"
            onSubmit={(event) => {
              event.preventDefault();
              if (!key.trim()) {
                setError('管理キーを入力してください');
                return;
              }
              load(key.trim());
            }}
          >
            <h1>運営画面</h1>
            <p>投稿の一覧を確認し、必要なものを削除できます。</p>
            <label className="field-label" htmlFor="admin-key">管理キー</label>
            <input
              id="admin-key"
              data-testid="admin-key"
              type="password"
              autoComplete="off"
              value={key}
              onChange={(event) => setKey(event.target.value)}
            />
            {demo ? (
              <p className="hint">
                デモ用管理キー: <code>kage-demo-2026</code>
                <button type="button" className="btn ghost" onClick={() => setKey('kage-demo-2026')}>入力する</button>
              </p>
            ) : (
              <p className="hint">環境変数 ADMIN_KEY で設定されたキーを入力してください。</p>
            )}
            {error ? <p className="form-error" role="alert">{error}</p> : null}
            <button className="btn seal" type="submit" data-testid="admin-login" disabled={busy}>
              {busy ? '確認中…' : '入る'}
            </button>
          </form>
        ) : (
          <>
            <div className="admin-toolbar">
              <div>
                <h1>投稿</h1>
                <p>表示中の投稿を確認し、削除できます。削除した投稿はタイムラインから消えます。</p>
              </div>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  sessionStorage.removeItem('kagebanashi.adminKey');
                  setAuthed(false);
                  setKey('');
                }}
              >
                ログアウト
              </button>
            </div>
            {notice ? <p className="hint" role="status">{notice}</p> : null}
            {posts.length === 0 ? <div className="card empty">投稿はありません。</div> : null}
            <div className="feed">
              {posts.map((post) => (
                <article className="card admin-card" key={post.id} data-testid="admin-post">
                  <div className="post-meta">
                    {post.parentId ? <span className="badge quiet">返信</span> : <span className="badge quiet">投稿</span>}
                    <TimeText ts={post.createdAt} testId="admin-post-time" />
                  </div>
                  <p className="post-body">{post.body}</p>
                  <p className="muted">
                    {post.author.guest
                      ? `${displayName(post.author)}（ゲスト）`
                      : `${displayName(post.author)}（${post.author.username}）`}
                  </p>
                  <div className="post-actions">
                    <button
                      type="button"
                      className="btn danger"
                      data-testid="admin-delete"
                      disabled={busy}
                      onClick={() => setPending(post)}
                    >
                      削除する
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </div>
      {pending ? (
        <Modal title="この投稿を削除しますか？" onClose={() => setPending(null)}>
          <p>タイムラインから消えます。本人が削除するのと同じように、元には戻せません。</p>
          <div className="modal-actions">
            <button type="button" className="btn ghost" data-testid="confirm-no" onClick={() => setPending(null)}>キャンセル</button>
            <button
              type="button"
              className="btn danger"
              data-testid="confirm-yes"
              onClick={async () => {
                const target = pending;
                setPending(null);
                try {
                  const res = await fetch(`/api/admin/posts/${target.id}/delete`, {
                    method: 'POST',
                    headers: { 'X-Admin-Key': key },
                  });
                  const data = await res.json().catch(() => ({}));
                  if (!res.ok) throw new Error(data.error || '削除に失敗しました');
                  setNotice('削除しました');
                  await load(key);
                } catch (err) {
                  setNotice(err.message);
                }
              }}
            >
              削除する
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
