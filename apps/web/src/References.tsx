import { type Ref, useLayoutEffect, useRef, useState } from 'react';
import {
  postReference,
  type ReferenceItem,
  type ReferenceSelection,
  type ReferenceSet,
} from './api';

const NO_SETS: readonly ReferenceSet[] = [];

export function referencePostFeedback(
  result: Awaited<ReturnType<typeof postReference>>,
  submitted: HTMLDialogElement,
  active: HTMLDialogElement | null,
) {
  // A reply from a dismissed dialog cannot replace a different preview the owner opened.
  if (active && active !== submitted) return;
  if ('error' in result) return { error: { message: result.error, inPanel: active === null } };
  return result;
}

function referenceImage(item: ReferenceItem): string | undefined {
  if (item.image && /^\/api\/references\/[\w-]+\/[\w-]+\/image$/.test(item.image)) {
    return item.image;
  }
}

function SourceLink({ url }: { url: string }) {
  let source: URL;
  try {
    source = new URL(url);
  } catch {
    return null;
  }
  if (source.protocol !== 'https:') return null;
  return (
    <a className="reference-source" href={source.href} target="_blank" rel="noopener noreferrer">
      Source on {source.hostname} ↗
    </a>
  );
}

function appLabel({ app, platform }: ReferenceItem) {
  return platform ? `${app} · ${platform}` : app;
}

export function ReferenceCard({
  item,
  onOpen,
}: {
  item: ReferenceItem;
  onOpen: (button: HTMLButtonElement) => void;
}) {
  const image = referenceImage(item);
  return (
    <li className="reference-card">
      <button
        className="reference-trigger"
        type="button"
        aria-label={`${item.title}, ${item.app}`}
        aria-haspopup="dialog"
        onClick={(event) => onOpen(event.currentTarget)}
      >
        <span className="reference-thumbnail">
          {image ? <img src={image} alt="" /> : <span>Image unavailable</span>}
          {item.queued && <span className="pin-queued">Queued</span>}
        </span>
        <strong>{item.title}</strong>
        <span className="panel-note">{appLabel(item)}</span>
      </button>
      {!image && <SourceLink url={item.sourceUrl} />}
    </li>
  );
}

export function ReferenceDialog({
  dialogRef,
  item,
  disabledReason,
  pending,
  error,
  onClose,
  onStart,
}: {
  dialogRef?: Ref<HTMLDialogElement>;
  item: ReferenceItem;
  disabledReason?: string | undefined;
  pending?: boolean;
  error?: string | undefined;
  onClose: () => void;
  onStart: (comment: string) => void;
}) {
  const image = referenceImage(item);
  return (
    <dialog
      ref={dialogRef}
      className="review-card reference-dialog"
      aria-modal="true"
      aria-labelledby="reference-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <form
        className="review-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (disabledReason || pending) return;
          const comment = new FormData(event.currentTarget).get('comment');
          onStart(typeof comment === 'string' ? comment : '');
        }}
      >
        <div className="reference-dialog-content">
          <div className="reference-preview">
            {image ? <img src={image} alt="" /> : <span>Image unavailable</span>}
          </div>
          <div className="reference-details">
            <h2 id="reference-title">{item.title}</h2>
            <span className="panel-note">{appLabel(item)}</span>
            <SourceLink url={item.sourceUrl} />
            <label htmlFor="reference-comment">Comment (optional)</label>
            <textarea id="reference-comment" name="comment" />
          </div>
        </div>
        {error && (
          <p className="iteration-error" role="alert">
            {error}
          </p>
        )}
        {disabledReason && (
          <p id="reference-disabled" className="panel-note">
            {disabledReason}
          </p>
        )}
        <div className="card-actions">
          <button type="button" onClick={onClose}>
            Close
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!!disabledReason || pending}
            aria-describedby={disabledReason ? 'reference-disabled' : undefined}
          >
            Start from this one
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function References({
  sets = NO_SETS,
  disabledReason,
  onStarted,
  reloadSnapshot,
}: {
  sets?: readonly ReferenceSet[] | undefined;
  disabledReason?: string | undefined;
  onStarted: () => void;
  reloadSnapshot: () => void;
}) {
  const [selection, setSelection] = useState<ReferenceSelection>();
  const [goneFrom, setGoneFrom] = useState<readonly ReferenceSet[] | null>();
  const [error, setError] = useState<{ message: string; inPanel: boolean }>();
  const [pending, setPending] = useState(false);
  const posting = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const item = sets
    .find(({ id }) => id === selection?.set)
    ?.items.find(({ id }) => id === selection?.item);

  if (selection && !item) {
    setSelection(undefined);
    setGoneFrom(sets);
  } else if (goneFrom === null) {
    setGoneFrom(sets);
  } else if (goneFrom && sets.some(({ id }) => !goneFrom.some((set) => set.id === id))) {
    setGoneFrom(undefined);
  }

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (selection && modal) {
      modal.showModal();
      modal.querySelector('button')?.focus();
      return () => modal.close();
    }
    const opener = trigger.current;
    if (!opener) return;
    trigger.current = null;
    if (opener.isConnected && !opener.closest('[hidden]')) opener.focus();
    else document.querySelector<HTMLElement>('.panel-tabs [aria-selected="true"]')?.focus();
  }, [selection]);

  async function start(comment: string) {
    const modal = dialog.current;
    if (!selection || !modal || disabledReason || posting.current) return;
    posting.current = true;
    setPending(true);
    setError(undefined);
    const result = await postReference({ ...selection, comment });
    posting.current = false;
    setPending(false);

    if ('gone' in result) reloadSnapshot();
    const feedback = referencePostFeedback(result, modal, dialog.current);
    if (!feedback) return;
    if ('ok' in feedback) {
      setSelection(undefined);
      onStarted();
    } else if ('gone' in feedback) {
      setSelection(undefined);
      setGoneFrom(null);
    } else {
      setError(feedback.error);
    }
  }

  return (
    <div className="panel-content references">
      {goneFrom !== undefined && (
        <p className="banner" role="alert">
          This reference no longer exists
        </p>
      )}
      {error?.inPanel && (
        <p className="banner" role="alert">
          {error.message}
        </p>
      )}
      {sets.length === 0 && (
        <p className="panel-note">No references yet. Ask the art director for some.</p>
      )}
      {sets.map((set) => (
        <section key={set.id} aria-labelledby={`reference-${set.id}`}>
          <header className="reference-set-heading">
            <h3 id={`reference-${set.id}`}>“{set.query}”</h3>
            <time className="panel-note" dateTime={set.at}>
              {new Date(set.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </time>
          </header>
          <ul className="reference-grid">
            {set.items.map((item) => (
              <ReferenceCard
                key={item.id}
                item={item}
                onOpen={(button) => {
                  trigger.current = button;
                  setError(undefined);
                  setGoneFrom(undefined);
                  setSelection({ set: set.id, item: item.id });
                }}
              />
            ))}
          </ul>
        </section>
      ))}
      {item && (
        <ReferenceDialog
          dialogRef={dialog}
          item={item}
          disabledReason={disabledReason}
          pending={pending}
          error={error?.inPanel ? undefined : error?.message}
          onClose={() => setSelection(undefined)}
          onStart={start}
        />
      )}
    </div>
  );
}
