import { useRef, useState } from 'react';
import { api, copyText } from './api.js';
import { clip, displayName } from './format.js';
import { useApp } from './context.js';
import { useLiveRefresh } from './live.js';
import { Avatar, IconCopy, TimeText } from './ui.jsx';

export function Timeline() {
  const app = useApp();
  const [posts, setPosts] = useState(null);
  const [body, setBody] = useState('');
  const [guestName, setGuestName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const seen = useRef(false);

  async function load() {
    const ticket = ++seq.current;
    try {
      const data = await api('/api/posts');
      if (ticket !== seq.current) return;
      seen.current = true;
      setPosts(data.posts);
      setError('');
    } catch (err) {
      if (ticket === seq.current && !seen.current) setError(err.message);
    }
  }

  useLiveRefresh(load, app.subscribe, 'post', 15000);

  async function submit(event) {
    event.preventDefault();
    const text = body.trim();
    if (!text || text.length > app.config.postMax || busy) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/posts', {
        method: 'POST',
        body: app.me ? { body: text } : { body: text, guestName },
      });
      setBody('');
      if (!app.me) setGuestName('');
      app.toast('投稿しました');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function removePost(post) {
    const ok = await app.confirm({
      title: 'この投稿を削除しますか？',
      body: '削除するとタイムラインから消え、元に戻せません。',
      confirmLabel: '削除する',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/posts/${post.id}`, { method: 'DELETE' });
      app.toast('投稿を削除しました');
      await load();
    } catch (err) {
      app.toast(err.message);
    }
  }

  const length = body.trim().length;

  return (
    <div className="column">
      <header className="page-head">
        <h1>タイムライン</h1>
        <p>{app.me ? '投稿は、ログイン中のユーザー名に紐づきます。' : 'ログインしていなくても投稿できます。個別チャットはログインが必要です。'}</p>
      </header>
      <form className="card composer" onSubmit={submit}>
        {!app.me ? (
          <>
            <label className="field-label" htmlFor="guest-name">名前（任意）</label>
            <input
              id="guest-name"
              data-testid="guest-name"
              value={guestName}
              maxLength={20}
              placeholder="空欄なら名無し"
              onChange={(event) => setGuestName(event.target.value)}
            />
          </>
        ) : null}
        <div className="field-label">
          <label htmlFor="post-body">投稿</label>
          <span data-testid="char-count" className={length >= app.config.postMax ? 'over' : ''}>
            {length} / {app.config.postMax}
          </span>
        </div>
        <textarea
          id="post-body"
          data-testid="post-body"
          value={body}
          maxLength={app.config.postMax}
          onChange={(event) => setBody(event.target.value)}
        />
        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <div className="composer-actions">
          <button className="btn seal" type="submit" data-testid="post-submit" disabled={busy || length === 0}>
            {busy ? '投稿中…' : '投稿する'}
          </button>
        </div>
      </form>
      {posts === null && !error ? <p className="muted">読み込み中…</p> : null}
      {error && posts === null ? <p className="form-error">{error}</p> : null}
      {posts && posts.length === 0 ? (
        <div className="card empty">まだ投稿がありません。最初のひとことを書いてみましょう。</div>
      ) : null}
      <div className="feed">
        {posts?.map((post) => (
          <PostCard
            key={post.id}
            post={post}
            mode="timeline"
            onCopy={async (id) => {
              await copyText(id);
              app.toast('ユーザー名をコピーしました');
            }}
            onOpenThread={() => app.navigate(`/thread/${post.id}`)}
            onChat={() => app.openChat(post.author.username)}
            onDelete={() => removePost(post)}
          />
        ))}
      </div>
    </div>
  );
}

export function Thread({ postId }) {
  const app = useApp();
  const [data, setData] = useState(null);
  const [missing, setMissing] = useState('');
  const [body, setBody] = useState('');
  const [replyName, setReplyName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);

  async function load() {
    const ticket = ++seq.current;
    try {
      const next = await api(`/api/posts/${postId}`);
      if (ticket !== seq.current) return;
      setData(next);
      setMissing('');
    } catch (err) {
      if (ticket !== seq.current) return;
      setMissing(err.message || 'この投稿は表示できません');
      setData(null);
    }
  }

  useLiveRefresh(load, app.subscribe, 'post', 15000, postId);

  async function submit(event) {
    event.preventDefault();
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/posts', {
        method: 'POST',
        body: app.me
          ? { body: text, parentId: data?.post.id || postId }
          : { body: text, parentId: data?.post.id || postId, guestName: replyName },
      });
      setBody('');
      if (!app.me) setReplyName('');
      app.toast('返信しました');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function removePost(post) {
    const ok = await app.confirm({
      title: 'この投稿を削除しますか？',
      body: '削除すると元に戻せません。',
      confirmLabel: '削除する',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/posts/${post.id}`, { method: 'DELETE' });
      app.toast('投稿を削除しました');
      if (post.id === data?.post.id) app.navigate('/');
      else await load();
    } catch (err) {
      app.toast(err.message);
    }
  }

  const copyId = async (id) => {
    await copyText(id);
    app.toast('ユーザー名をコピーしました');
  };

  return (
    <div className="column">
      <button type="button" className="text-back" onClick={() => app.navigate('/')}>← タイムライン</button>
      {missing ? <div className="card empty">{missing}</div> : null}
      {data ? (
        <>
          <PostCard
            post={data.post}
            mode="thread-root"
            onCopy={copyId}
            onChat={() => app.openChat(data.post.author.username)}
            onDelete={() => removePost(data.post)}
          />
          <div className="replies">
            {data.replies.length === 0 ? <p className="muted">まだ返信はありません。</p> : null}
            {data.replies.map((reply) => (
              <PostCard
                key={reply.id}
                post={reply}
                mode="reply"
                onCopy={copyId}
                onChat={() => app.openChat(reply.author.username)}
                onDelete={() => removePost(reply)}
              />
            ))}
          </div>
          <form className="card composer" onSubmit={submit}>
            {!app.me ? (
              <>
                <label className="field-label" htmlFor="guest-reply-name">名前（任意）</label>
                <input
                  id="guest-reply-name"
                  data-testid="guest-reply-name"
                  value={replyName}
                  maxLength={20}
                  placeholder="空欄なら名無し"
                  onChange={(event) => setReplyName(event.target.value)}
                />
              </>
            ) : null}
            <div className="field-label">
              <label htmlFor="reply-body">返信</label>
              <span>{body.trim().length} / {app.config.postMax}</span>
            </div>
            <textarea
              id="reply-body"
              data-testid="reply-body"
              value={body}
              maxLength={app.config.postMax}
              placeholder="この投稿への返信"
              onChange={(event) => setBody(event.target.value)}
            />
            {error ? <p className="form-error" role="alert">{error}</p> : null}
            <div className="composer-actions">
              <button className="btn seal" type="submit" data-testid="reply-submit" disabled={busy || body.trim().length === 0}>
                {busy ? '送信中…' : '返信する'}
              </button>
            </div>
          </form>
        </>
      ) : null}
    </div>
  );
}

function PostCard({ post, mode, onCopy, onOpenThread, onChat, onDelete }) {
  const guest = !!post.author.guest;
  const hasNick = !guest && !!post.author.nickname?.trim();
  const name = displayName(post.author);
  return (
    <article className={mode === 'reply' ? 'post card reply' : 'post card'} data-testid="post-card">
      <header className="post-head">
        <Avatar id={guest ? name : post.author.username} name={name} />
        <div className="post-who">
          <div className="post-name">
            <strong data-testid={guest || hasNick ? undefined : 'author-username'}>{name}</strong>
            {guest ? <span className="badge">ゲスト</span> : null}
            {post.author.sample ? <span className="badge">サンプル</span> : null}
            {!guest ? (
              <button type="button" className="copy-mini" aria-label={`${post.author.username} をコピー`} onClick={() => onCopy(post.author.username)}>
                <IconCopy />
              </button>
            ) : null}
          </div>
          <div className="post-meta">
            {!guest && hasNick ? <span className="id-chip" data-testid="author-username">{post.author.username}</span> : null}
            <TimeText ts={post.createdAt} />
          </div>
        </div>
      </header>
      <p className="post-body">{post.body}</p>
      {mode === 'timeline' && post.latestReply ? (
        <button type="button" className="reply-preview" onClick={onOpenThread}>
          <strong>{post.latestReply.nickname?.trim() || post.latestReply.username}</strong>
          {clip(post.latestReply.body, 80)}
        </button>
      ) : null}
      <div className="post-actions">
        {mode === 'timeline' ? (
          <button type="button" className="action" data-testid="open-replies" onClick={onOpenThread}>
            返信{post.replyCount ? ` ${post.replyCount}` : ''}
          </button>
        ) : null}
        {post.mine ? (
          <button type="button" className="action danger" data-testid="delete-post" onClick={onDelete}>削除</button>
        ) : null}
        {!post.mine && !guest ? (
          <button type="button" className="action strong" data-testid="open-dm" onClick={onChat}>個別チャット</button>
        ) : null}
      </div>
    </article>
  );
}
