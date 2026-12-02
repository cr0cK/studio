import { type FormEvent, useRef, useState } from 'react';
import { type Annotation, type ChatItem, type CheckpointItem, post } from './api';
import { CheckpointCard } from './Checkpoint';

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function sendAnswer(
  item: ChatItem,
  answer: string,
  pending: Set<number>,
  submit = post,
): Promise<boolean> | undefined {
  if (item.answer || pending.has(item.n) || answer.trim() === '') return;
  pending.add(item.n);
  return submit('/api/answer', { ask: item.n, answer }).then((ok) => {
    if (!ok) pending.delete(item.n);
    return ok;
  });
}

export interface AnswerControls {
  pending: ReadonlySet<number>;
  failed: ReadonlySet<number>;
  send: (item: ChatItem, answer: string) => void;
}

export function useAnswers(disabled: boolean): AnswerControls {
  const requests = useRef(new Set<number>());
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());
  const [failed, setFailed] = useState<ReadonlySet<number>>(new Set());

  function send(item: ChatItem, answer: string) {
    if (disabled) return;
    const request = sendAnswer(item, answer, requests.current);
    if (!request) return;
    setPending(new Set(requests.current));
    setFailed((current) => new Set([...current].filter((n) => n !== item.n)));
    void request.then((ok) => {
      if (ok === false) {
        setPending(new Set(requests.current));
        setFailed((current) => new Set(current).add(item.n));
      }
    });
  }

  return { pending, failed, send };
}

export function Question({
  item,
  disabled,
  answers,
}: {
  item: ChatItem;
  disabled: boolean;
  answers: AnswerControls;
}) {
  const [free, setFree] = useState('');
  const answered = item.answer !== undefined;
  const locked = disabled || answered || answers.pending.has(item.n);
  const send = (answer: string) => {
    if (!locked) answers.send(item, answer);
  };
  return (
    <div className="question">
      <p>{item.text}</p>
      <div className="options">
        {[...new Set(item.options)].map((option) => (
          <button
            key={option}
            type="button"
            disabled={locked}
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
          disabled={locked}
          onChange={(e) => setFree(e.target.value)}
        />
        <button type="submit" disabled={locked || free.trim() === ''}>
          Answer
        </button>
      </form>
      {answered && <p className="answer">Answered: {item.answer?.text}</p>}
      {!answered && answers.failed.has(item.n) && <p role="alert">Couldn’t send the answer.</p>}
    </div>
  );
}

/** The `Chat` panel: free messages to the art director and its replies, in order (LIV §3.4). */
export function Chat({
  items,
  disabled,
  answers,
  orphaned,
  checkpointsDisabled = disabled,
  openDirection = () => {},
}: {
  items: (ChatItem | CheckpointItem)[];
  disabled: boolean;
  answers: AnswerControls;
  orphaned: readonly Annotation[];
  checkpointsDisabled?: boolean;
  openDirection?: (href: string, label: string) => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (disabled || message === '' || sending) return;
    setSending(true);
    // The draft stays when the studio refuses the message.
    void post('/api/chat', { text }).then((ok) => {
      setSending(false);
      if (ok) setText((now) => (now === text ? '' : now));
    });
  };
  return (
    <section className="chat" aria-label="Chat">
      <ol>
        {items.map((item) =>
          item.kind === 'checkpoint' ? (
            <li key={item.n} className="chat-item agent">
              <CheckpointCard
                item={item.checkpoint}
                disabled={checkpointsDisabled}
                openDirection={openDirection}
              />
              <time>{time(item.at)}</time>
            </li>
          ) : item.kind === 'ask' ? (
            <li key={item.n} className="chat-item agent ask">
              <Question item={item} disabled={disabled} answers={answers} />
              <time>{time(item.at)}</time>
            </li>
          ) : (
            <li key={item.n} className={`chat-item ${item.from}`}>
              <p>{item.text}</p>
              <time>{time(item.at)}</time>
            </li>
          ),
        )}
        {orphaned.map((pin) => (
          <li key={`pin-${pin.id}`} className="chat-item owner">
            <strong>Orphaned · Pin {pin.id}</strong>
            {pin.queued && <span className="pin-queued">Queued</span>}
            <p>{pin.comment}</p>
          </li>
        ))}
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
