import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { clip, displayName, jstDateKey, jstDateLabel } from './format.js';
import { useApp } from './context.js';
import { useLiveRefresh } from './live.js';
import { Avatar, TimeText } from './ui.jsx';

export function Chat({ roomId }) {
  const app = useApp();
  const [rooms, setRooms] = useState([]);
  const [meta, setMeta] = useState(null);
  const [messages, setMessages] = useState([]);
  const [missing, setMissing] = useState('');
  const [peerInput, setPeerInput] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const scroller = useRef(null);
  const stick = useRef(true);
  const roomSeq = useRef(0);
  const listSeq = useRef(0);

  async function loadRooms() {
    const ticket = ++listSeq.current;
    try {
      const data = await api('/api/rooms');
      if (ticket === listSeq.current) setRooms(data.rooms);
    } catch {
      /* keep the list we have */
    }
  }

  async function loadRoom(id) {
    const ticket = ++roomSeq.current;
    try {
      const [roomData, messageData] = await Promise.all([
        api(`/api/rooms/${id}`),
        api(`/api/rooms/${id}/messages`),
      ]);
      if (ticket !== roomSeq.current) return;
      setMeta(roomData.room);
      setMessages(messageData.messages);
      setMissing('');
      const read = await api(`/api/rooms/${id}/read`, { method: 'POST', body: {} });
      app.setUnread(read.count);
    } catch (err) {
      if (ticket !== roomSeq.current) return;
      setMeta(null);
      setMessages([]);
      setMissing(err.message || 'チャットが見つかりません');
    }
  }

  useLiveRefresh(() => {
    if (app.me) loadRooms();
  }, app.subscribe, 'message,room', 15000, app.me?.username || '');

  useLiveRefresh(() => {
    if (app.me && roomId) loadRoom(roomId);
  }, app.subscribe, 'message,room', 8000, roomId || '');

  useEffect(() => {
    stick.current = true;
    if (!roomId) {
      setMeta(null);
      setMessages([]);
      setMissing('');
    }
  }, [roomId]);

  useEffect(() => {
    const el = scroller.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, roomId]);

  async function startFromInput(event) {
    event.preventDefault();
    const username = peerInput.trim();
    if (!username) return;
    if (username === app.me.username) {
      app.toast('自分自身とはチャットできません');
      return;
    }
    setPeerInput('');
    await app.openChat(username);
  }

  async function send() {
    const text = draft.trim();
    if (!text || busy || !meta?.canSend) return;
    setBusy(true);
    try {
      const data = await api(`/api/rooms/${roomId}/messages`, { method: 'POST', body: { body: text } });
      setDraft('');
      stick.current = true;
      setMessages((current) => (
        current.some((item) => item.id === data.message.id) ? current : [...current, data.message]
      ));
      loadRooms();
    } catch (err) {
      app.toast(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeMessage(message) {
    const ok = await app.confirm({
      title: 'このメッセージを削除しますか？',
      body: '相手の画面からも、削除されたメッセージとして表示されます。',
      confirmLabel: '削除する',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/messages/${message.id}`, { method: 'DELETE' });
      setMessages((current) => current.map((item) => (
        item.id === message.id ? { ...item, deleted: true, body: '' } : item
      )));
      app.toast('メッセージを削除しました');
    } catch (err) {
      app.toast(err.message);
    }
  }

  async function toggleBlock() {
    if (!meta) return;
    const blocking = !meta.blockedByMe;
    const ok = await app.confirm({
      title: blocking ? 'このユーザーをブロックしますか？' : 'ブロックを解除しますか？',
      body: blocking
        ? 'お互いに新しいメッセージを送れなくなります。過去のメッセージは残ります。'
        : '解除すると、またメッセージを送れるようになります。相手があなたをブロックしている場合は送れません。',
      confirmLabel: blocking ? 'ブロックする' : '解除する',
      danger: blocking,
    });
    if (!ok) return;
    try {
      const data = await api(`/api/rooms/${roomId}/block`, { method: 'POST', body: { on: blocking } });
      setMeta(data.room);
      app.toast(blocking ? 'ブロックしました' : 'ブロックを解除しました');
    } catch (err) {
      app.toast(err.message);
    }
  }

  let lastDay = '';

  if (!app.me) {
    return (
      <div className="column">
        <header className="page-head">
          <h1>個別チャット</h1>
          <p>1対1の会話は、ログインしたユーザー同士で使えます。</p>
        </header>
        <div className="card composer guest-gate" data-testid="chat-login-prompt">
          <p>相手のユーザー名を指定してチャットするには、ログインしてください。</p>
          <p className="hint">2ヶ月（60日）ログインがないアカウントは自動削除されます。</p>
          <div className="guest-actions">
            <button type="button" className="btn seal" onClick={() => app.navigate('/login')}>ログイン</button>
            <button type="button" className="btn ghost" onClick={() => app.navigate('/register')}>新規登録</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={roomId ? 'chat-layout in-room' : 'chat-layout'}>
      <section className="room-list">
        <div className="room-list-head">
          <h1>個別チャット</h1>
          <form className="peer-form" onSubmit={startFromInput}>
            <label htmlFor="peer-id">相手のユーザー名から開始</label>
            <div className="peer-row">
              <input
                id="peer-id"
                data-testid="peer-username"
                value={peerInput}
                placeholder="ユーザー名"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(event) => setPeerInput(event.target.value)}
              />
              <button className="btn seal" type="submit" data-testid="peer-start">開始</button>
            </div>
          </form>
        </div>
        {rooms.length === 0 ? (
          <p className="empty-list">まだチャットはありません。タイムラインの「個別チャット」か、上のID入力から始められます。</p>
        ) : null}
        <div className="room-items">
          {rooms.map((room) => (
            <button
              type="button"
              key={room.id}
              data-testid="room-item"
              className={room.id === roomId ? 'room-item active' : 'room-item'}
              onClick={() => app.navigate(`/chat/${room.id}`)}
            >
              <Avatar id={room.peer.username} name={displayName(room.peer)} />
              <span className="room-copy">
                <span className="room-name">
                  {displayName(room.peer)}
                  {room.blockedByMe ? <em>ブロック中</em> : null}
                </span>
                <span className="room-preview">{preview(room)}</span>
              </span>
              {room.unread > 0 ? <span className="unread">{room.unread}</span> : null}
            </button>
          ))}
        </div>
      </section>
      <section className="conversation">
        {!roomId ? (
          <div className="empty-conv">
            <p>左の一覧から選ぶか、相手のIDを入力して1対1のチャットを始められます。</p>
          </div>
        ) : null}
        {roomId && !meta && !missing ? (
          <div className="empty-conv"><p>読み込み中…</p></div>
        ) : null}
        {roomId && missing ? (
          <div className="empty-conv">
            <button type="button" className="chat-back" data-testid="chat-back" onClick={() => app.navigate('/chat')}>戻る</button>
            <p>{missing}</p>
          </div>
        ) : null}
        {roomId && meta ? (
          <>
            <header className="conv-head">
              <button type="button" className="chat-back" data-testid="chat-back" onClick={() => app.navigate('/chat')}>戻る</button>
              <Avatar id={meta.peer.username} name={displayName(meta.peer)} />
              <div className="conv-who">
                <strong>{displayName(meta.peer)}</strong>
                {meta.peer.sample ? <span className="badge">サンプル</span> : null}
                {meta.peer.nickname?.trim() ? <div className="id-chip">{meta.peer.username}</div> : null}
              </div>
              <button type="button" className="btn ghost" data-testid="block-toggle" onClick={toggleBlock}>
                {meta.blockedByMe ? 'ブロック解除' : 'ブロック'}
              </button>
            </header>
            <div
              className="messages"
              ref={scroller}
              onScroll={() => {
                const el = scroller.current;
                if (!el) return;
                stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              }}
            >
              {messages.map((message) => {
                const day = jstDateKey(message.createdAt);
                const showDay = day !== lastDay;
                lastDay = day;
                return (
                  <div key={message.id}>
                    {showDay ? <div className="date-div">{jstDateLabel(message.createdAt)}</div> : null}
                    {message.deleted ? (
                      <p className="deleted-line" data-testid="message">削除されたメッセージ</p>
                    ) : (
                      <div className={message.mine ? 'msg-row mine' : 'msg-row'} data-testid="message">
                        <div className="bubble">
                          <p>{message.body}</p>
                          <TimeText ts={message.createdAt} testId="message-time" />
                        </div>
                        {message.mine ? (
                          <button type="button" className="mini-action" data-testid="delete-message" onClick={() => removeMessage(message)}>
                            削除
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {meta.blockedByMe ? (
              <p className="chat-banner" data-testid="block-banner">ブロック中です。解除すると、またメッセージを送れます。</p>
            ) : null}
            {!meta.canSend && !meta.blockedByMe ? (
              <p className="chat-banner" data-testid="block-banner">現在このチャットには送信できません。</p>
            ) : null}
            <form
              className="composer-bar"
              onSubmit={(event) => {
                event.preventDefault();
                send();
              }}
            >
              <textarea
                data-testid="chat-body"
                value={draft}
                maxLength={app.config.messageMax}
                rows={2}
                disabled={!meta.canSend}
                placeholder={meta.canSend ? 'メッセージ（Enterで送信）' : '送信できません'}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    send();
                  }
                }}
              />
              <button className="btn seal" type="submit" data-testid="chat-send" disabled={!meta.canSend || busy || draft.trim().length === 0}>
                送信
              </button>
            </form>
          </>
        ) : null}
      </section>
    </div>
  );
}

function preview(room) {
  if (!room.lastMessage) return 'まだメッセージはありません';
  if (room.lastMessage.deleted) return '削除されたメッセージ';
  const prefix = room.lastMessage.mine ? 'あなた: ' : '';
  return prefix + clip(room.lastMessage.body, 42);
}
