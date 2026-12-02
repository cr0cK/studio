import { useEffect, useState } from 'react';
import type { CheckpointAnswer, CheckpointArtifact, CheckpointItem } from './api';
import { useDecision } from './decisions';

function inline(text: string) {
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(/`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*/g)) {
    const [part] = match;
    const start = match.index;
    parts.push(text.slice(end, start));
    if (part.startsWith('`')) parts.push(<code key={start}>{part.slice(1, -1)}</code>);
    else if (part.startsWith('**')) parts.push(<strong key={start}>{part.slice(2, -2)}</strong>);
    else parts.push(<em key={start}>{part.slice(1, -1)}</em>);
    end = start + part.length;
  }
  parts.push(text.slice(end));
  return parts;
}

/** The generated IA uses headings, paragraphs and pipe tables. React escapes all text. */
export function Markdown({ source }: { source: string }) {
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const blocks = [];
  const heading = /^(#{1,6})\s+(.+)$/;
  const bullet = /^\s*[-*+]\s+(.+)$/;
  const number = /^\s*\d+[.)]\s+(.+)$/;
  const row = /^\s*\|.*\|\s*$/;
  const divider = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/;
  const cells = (line: string) => line.trim().slice(1, -1).split('|');
  const table = (index: number) =>
    row.test(lines[index] ?? '') && divider.test(lines[index + 1] ?? '');
  for (let index = 0; index < lines.length; ) {
    const start = index;
    const line = lines[index++] ?? '';
    if (line.trim() === '') continue;
    const title = heading.exec(line);
    if (title) {
      const Tag = title[1]?.length === 1 ? 'h4' : 'h5';
      blocks.push(<Tag key={start}>{inline(title[2] ?? '')}</Tag>);
      continue;
    }
    if (table(start)) {
      const headings = cells(line);
      const rows = [];
      index++;
      while (row.test(lines[index] ?? '')) {
        const values = cells(lines[index] ?? '');
        rows.push(
          <tr key={index}>
            {headings.map((label, column) => (
              <td key={label}>{inline(values[column]?.trim() ?? '')}</td>
            ))}
          </tr>,
        );
        index++;
      }
      blocks.push(
        <table key={start}>
          <thead>
            <tr>
              {headings.map((label) => (
                <th key={label} scope="col">
                  {inline(label.trim())}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{rows}</tbody>
        </table>,
      );
      continue;
    }
    const list = number.test(line) ? number : bullet.test(line) ? bullet : undefined;
    if (list) {
      const items = [<li key={start}>{inline(line.replace(list, '$1'))}</li>];
      while (list.test(lines[index] ?? '')) {
        const item = (lines[index] ?? '').replace(list, '$1');
        items.push(<li key={index}>{inline(item)}</li>);
        index++;
      }
      const Tag = list === number ? 'ol' : 'ul';
      blocks.push(<Tag key={start}>{items}</Tag>);
      continue;
    }
    const paragraph = [line];
    for (
      let next = lines[index];
      next?.trim() &&
      !heading.test(next) &&
      !bullet.test(next) &&
      !number.test(next) &&
      !table(index);
      next = lines[index]
    ) {
      paragraph.push(next);
      index++;
    }
    blocks.push(<p key={start}>{inline(paragraph.join('\n'))}</p>);
  }
  return <div className="ia-markdown">{blocks}</div>;
}

function IaArtifact({ artifact }: { artifact: CheckpointArtifact }) {
  const [loaded, setLoaded] = useState<{
    href: string;
    attempt: number;
    result: { text: string } | { error: string };
  }>();
  const [attempt, setAttempt] = useState(0);
  const href = artifact.href;
  const result =
    loaded && loaded.href === href && loaded.attempt === attempt ? loaded.result : undefined;
  useEffect(() => {
    if (!href) return;
    const request = new AbortController();
    void (async () => {
      try {
        const response = await fetch(href, { signal: request.signal });
        if (!response.ok) throw new Error();
        const text = await response.text();
        if (!request.signal.aborted) setLoaded({ href, attempt, result: { text } });
      } catch {
        if (!request.signal.aborted)
          setLoaded({ href, attempt, result: { error: 'Couldn’t load the artifact.' } });
      }
    })();
    return () => request.abort();
  }, [href, attempt]);
  return (
    <div>
      <code>{artifact.path}</code>
      {!href ? (
        <p>Artifact unavailable.</p>
      ) : !result ? (
        <p>Loading…</p>
      ) : 'error' in result ? (
        <p role="alert">
          {result.error}{' '}
          <button type="button" onClick={() => setAttempt((n) => n + 1)}>
            Reload artifact
          </button>
        </p>
      ) : (
        <Markdown source={result.text} />
      )}
    </div>
  );
}

export function CheckpointCard({
  item,
  disabled,
  openDirection,
}: {
  item: CheckpointItem['checkpoint'];
  disabled: boolean;
  openDirection: (href: string, label: string) => void;
}) {
  const [refusing, setRefusing] = useState(false);
  const [comment, setComment] = useState('');
  const { pending, error, send } = useDecision();
  const locked = disabled || pending || !item.active;
  function answer(answer: CheckpointAnswer) {
    if (locked) return;
    void send('/api/checkpoint-answer', { checkpoint: item.id, ...answer }).then((ok) => {
      if (ok) setRefusing(false);
    });
  }
  const chosen = item.answer?.action === 'choose' ? item.answer.choice : undefined;
  return (
    <section className="review-card checkpoint" aria-label={`Checkpoint · ${item.step}`}>
      <strong>Checkpoint · {item.step}</strong>
      {item.step === 'IA' ? (
        item.artifacts.map((artifact) => <IaArtifact key={artifact.path} artifact={artifact} />)
      ) : (
        <ul className="directions">
          {item.artifacts.map(({ href, label, choice }) => (
            <li key={choice ?? label}>
              {href ? (
                <a
                  href={href}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    openDirection(href, label);
                  }}
                >
                  {label}
                </a>
              ) : (
                <span>{label} · Unavailable</span>
              )}
              {item.active && choice !== undefined && (
                <button
                  type="button"
                  disabled={locked || refusing || !href}
                  aria-label={`Choose ${label}`}
                  onClick={() => answer({ action: 'choose', choice })}
                >
                  Choose
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {item.answer?.action === 'accept' && <p>Accepted</p>}
      {chosen !== undefined && (
        <p>
          Chosen · {item.artifacts.find((artifact) => artifact.choice === chosen)?.label ?? chosen}
        </p>
      )}
      {item.answer?.action === 'refuse' && <p>Refused · {item.answer.comment}</p>}
      {item.active &&
        (refusing ? (
          <form
            className="review-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (comment.trim()) answer({ action: 'refuse', comment });
            }}
          >
            <textarea
              aria-label="Refusal comment"
              placeholder="What should change?"
              disabled={locked}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
            />
            <div className="card-actions">
              <button type="button" disabled={pending} onClick={() => setRefusing(false)}>
                Cancel
              </button>
              <button type="submit" className="primary" disabled={locked || !comment.trim()}>
                Send refusal
              </button>
            </div>
          </form>
        ) : (
          <div className="card-actions">
            <button type="button" disabled={locked} onClick={() => setRefusing(true)}>
              Refuse
            </button>
            {item.step === 'IA' && (
              <button
                type="button"
                className="primary"
                disabled={locked}
                onClick={() => answer({ action: 'accept' })}
              >
                Accept
              </button>
            )}
          </div>
        ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
