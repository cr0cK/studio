import { type FormEvent, useState } from 'react';
import { type ChatItem, post } from './api';

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function Question({ item, disabled }: { item: ChatItem; disabled: boolean }) {
  const [free, setFree] = useState('');
  const answered = item.answer !== undefined;
  const send = (answer: string) => void post('/api/answer', { ask: item.n, answer });
  return (
    <li className="chat-item agent ask">
      <p>{item.text}</p>
      <div className="options">
        {(item.options ?? []).map((option) => (
          <button
            key={option}
            type="button"
            disabled={disabled || answered}
            aria-pressed={item.answer?.text === option}
            onClick={() => send(option)}
          >
            {option}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (free.trim() !== '') send(free);
        }}
      >
        <input
          aria-label="Your answer"
          value={free}
          disabled={disabled || answered}
          onChange={(e) => setFree(e.target.value)}
        />
        <button type="submit" disabled={disabled || answered || free.trim() === ''}>
          Answer
        </button>
      </form>
      {answered && <p className="answer">Answered: {item.answer?.text}</p>}
      <time>{time(item.at)}</time>
    </li>
  );
}

/** The `Chat` panel: free messages to the art director and its replies, in order (LIV §3.4). */
export function Chat({ items, disabled }: { items: ChatItem[]; disabled: boolean }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (message === '' || sending) return;
    setSending(true);
    // The draft stays when the studio refuses the message.
    void post('/api/chat', { text: message }).then((ok) => {
      setSending(false);
      if (ok) setText((now) => (now === text ? '' : now));
    });
  };
  return (
    <section className="chat" aria-label="Chat">
      <h2>Chat</h2>
      <ol>
        {items.map((item) =>
          item.kind === 'ask' ? (
            <Question key={item.n} item={item} disabled={disabled} />
          ) : (
            <li key={item.n} className={`chat-item ${item.from}`}>
              <p>{item.text}</p>
              <time>{time(item.at)}</time>
            </li>
          ),
        )}
      </ol>
      <form onSubmit={submit}>
        <input
          aria-label="Message"
          placeholder="Message the art director"
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={disabled || sending || text.trim() === ''}>
          Send
        </button>
      </form>
    </section>
  );
}
