import { type ComponentProps, type Ref, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnnotateButton } from './AnnotationOverlay';
import {
  type HistoryCommit,
  type HistoryEntry,
  type HistoryUndo,
  type HistoryUndoError,
  postHistoryUndo,
} from './api';
import { Drawing } from './Drawing';
import {
  historyDate,
  historyOutcome,
  historyPin,
  historyStateTab,
  historyUndoButton,
} from './history';

type UndoStatus = { pending: true } | { error: HistoryUndoError };
const UNDO_REFRESH_MS = 3000;

export function UndoDialog({
  subject,
  dialogRef,
  status,
  disconnected,
  onClose,
  onUndo,
}: {
  subject: string;
  dialogRef?: Ref<HTMLDialogElement>;
  status?: UndoStatus | undefined;
  disconnected?: boolean;
  onClose: () => void;
  onUndo: () => void;
}) {
  const pending = status && 'pending' in status;
  const error = status && 'error' in status ? status.error : undefined;
  const conflict = error?.code === 'undo-conflict';
  return (
    <dialog
      ref={dialogRef}
      className="review-card history-dialog"
      aria-modal="true"
      aria-labelledby="history-undo-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
    >
      {conflict ? (
        <>
          <h2 id="history-undo-title">Undo conflicts</h2>
          <p>Undo conflicts with later changes. Nothing was changed.</p>
          {!!error.files?.length && (
            <ul>
              {error.files.map((file) => (
                <li key={file}>
                  <code>{file}</code>
                </li>
              ))}
            </ul>
          )}
          <div className="card-actions">
            <button type="button" onClick={onClose}>
              Close
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending && !disconnected) onUndo();
          }}
        >
          <h2 id="history-undo-title">Undo {subject}?</h2>
          <p>This adds a new commit reverting these changes.</p>
          {error && (
            <p className="iteration-error" role="alert">
              {error.message}
            </p>
          )}
          {disconnected && <p className="panel-note">Reconnecting…</p>}
          <div className="card-actions">
            <button type="button" onClick={onClose} disabled={pending}>
              Cancel
            </button>
            <button type="submit" className="danger" disabled={pending || disconnected}>
              Undo
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}

function UndoControl({
  detail,
  connected,
  onUndone,
}: {
  detail: HistoryCommit;
  connected: boolean;
  onUndone: () => void;
}) {
  const [latest, setLatest] = useState<{ detail: HistoryCommit; undo: HistoryUndo }>();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<UndoStatus>();
  const posting = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const button = historyUndoButton(
    latest?.detail === detail ? latest.undo : detail.undo,
    connected,
  );

  useEffect(() => {
    if (!connected || !detail.undo.offered) return;
    // The studio stream tracks design/ changes. Undo also depends on the rest of the checkout.
    const controller = new AbortController();
    const { signal } = controller;
    const url = `/api/history/commit?${new URLSearchParams({ commit: detail.commit })}`;
    let timer = setTimeout(refresh, UNDO_REFRESH_MS);

    async function refresh() {
      try {
        if (document.hidden) return;
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error(`Studio answered ${response.status}.`);
        const { undo } = (await response.json()) as HistoryCommit;
        if (!signal.aborted) setLatest({ detail, undo });
      } catch {
        if (!signal.aborted) {
          setLatest({
            detail,
            undo: {
              offered: true,
              enabled: false,
              reason: 'Couldn’t check whether Undo is available.',
            },
          });
        }
      } finally {
        if (!signal.aborted) timer = setTimeout(refresh, UNDO_REFRESH_MS);
      }
    }

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [connected, detail]);

  useLayoutEffect(() => {
    const modal = dialog.current;
    const opener = trigger.current;
    if (!open || !modal) return;
    modal.showModal();
    modal.querySelector('button')?.focus();
    return () => {
      modal.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);

  useLayoutEffect(() => {
    if (status && 'error' in status && status.error.code === 'undo-conflict') {
      dialog.current?.querySelector('button')?.focus();
    }
  }, [status]);

  async function undo() {
    if (!connected || posting.current) return;
    posting.current = true;
    setStatus({ pending: true });
    const result = await postHistoryUndo(detail.commit);
    posting.current = false;
    if ('error' in result) setStatus(result);
    else {
      setOpen(false);
      onUndone();
    }
  }

  if (!button) return null;
  return (
    <>
      <div className="card-actions">
        <button
          ref={trigger}
          type="button"
          aria-haspopup="dialog"
          aria-describedby={button.reason ? 'history-undo-reason' : undefined}
          disabled={button.disabled}
          title={button.reason}
          onClick={() => {
            setStatus(undefined);
            setOpen(true);
          }}
        >
          Undo
        </button>
      </div>
      {button.reason && (
        <p id="history-undo-reason" className="panel-note">
          {button.reason}
        </p>
      )}
      {open && (
        <UndoDialog
          subject={detail.subject}
          dialogRef={dialog}
          status={status}
          disconnected={!connected}
          onClose={() => {
            if (!posting.current) setOpen(false);
          }}
          onUndo={undo}
        />
      )}
    </>
  );
}

function HistoryRowLabel({ entry }: { entry: HistoryEntry }) {
  const outcome = historyOutcome(entry.outcome);
  return (
    <>
      <strong>{entry.summary}</strong>
      <span className="history-meta panel-note">
        {outcome && (
          <span className={`status-chip ${outcome.label}`}>
            {outcome.icon && <span aria-hidden="true">{outcome.icon} </span>}
            {outcome.label}
          </span>
        )}
        {entry.kind === 'revert' && <span className="status-chip">Revert</span>}
        <span>
          <time dateTime={entry.date}>{historyDate(entry.date)}</time>
          {entry.seconds !== null && ` · ${entry.seconds} s`}
        </span>
      </span>
    </>
  );
}

export function HistoryList({
  entries,
  error,
  detail,
  selected,
  connected,
  onSelect,
  reload,
}: {
  entries?: HistoryEntry[] | undefined;
  error?: string | undefined;
  detail?: HistoryCommit | undefined;
  selected?: string | undefined;
  connected: boolean;
  onSelect: (commit: string) => void;
  reload: () => void;
}) {
  return (
    <div className="panel-content">
      {error ? (
        <div className="card-actions">
          <span role="alert">{error}</span>
          <button type="button" onClick={reload}>
            Retry
          </button>
        </div>
      ) : !entries ? (
        <p className="panel-note" role="status">
          Loading history…
        </p>
      ) : (
        entries.length === 0 && <p className="panel-note">No history yet</p>
      )}
      {!!entries?.length && (
        <ul className="history-list">
          {entries.map((entry) => {
            const { id, commit, outcome, pins } = entry;
            const active = commit !== null && commit === selected;
            return (
              <li key={id} className={active ? 'history-entry history-selected' : 'history-entry'}>
                {commit ? (
                  <button
                    className="history-row"
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onSelect(commit)}
                  >
                    <HistoryRowLabel entry={entry} />
                  </button>
                ) : (
                  <div className="history-row">
                    <HistoryRowLabel entry={entry} />
                  </div>
                )}
                {(outcome === 'refused' || outcome === 'abandoned') &&
                  pins.map((pin) => (
                    <div className="panel-note" key={pin.id}>
                      {historyPin(pin)}
                    </div>
                  ))}
                {active && detail && (
                  <UndoControl detail={detail} connected={connected} onUndone={reload} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const keepState = () => {};

export function HistoryComparison({
  detail,
  error,
  back,
  reload,
  size,
  extra,
  theme,
  viewports,
  annotations,
}: Pick<
  ComponentProps<typeof Drawing>,
  'size' | 'extra' | 'theme' | 'viewports' | 'annotations'
> & {
  detail?: HistoryCommit | undefined;
  error?: string | undefined;
  back: () => void;
  reload: () => void;
}) {
  const [choice, setChoice] = useState<string>();
  const tabs = detail?.states.map(historyStateTab) ?? [];
  const selected = tabs.find(({ id }) => id === choice) ?? tabs[0];
  const count = tabs.length + (detail?.more ?? 0);
  const missingSide =
    selected?.status === 'added' ? 'before' : selected?.status === 'removed' ? 'after' : undefined;
  return (
    <>
      <div className="preview-toolbar">
        {detail && (
          <>
            <strong>{detail.subject}</strong>
            <span>
              {count} {count === 1 ? 'state' : 'states'} touched
            </span>
          </>
        )}
        <button type="button" onClick={back}>
          Back to canvas
        </button>
      </div>
      {detail && selected ? (
        <>
          <div className="segments history-states" role="tablist" aria-label="Touched states">
            {tabs.map(({ id, chip, status }, index) => (
              <button
                key={id}
                id={`history-state-${index}`}
                type="button"
                role="tab"
                aria-selected={id === selected.id}
                aria-controls="history-drawings"
                tabIndex={id === selected.id ? 0 : -1}
                onClick={() => setChoice(id)}
                onKeyDown={(event) => {
                  const n = tabs.length;
                  const next =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? n - 1
                        : event.key === 'ArrowLeft'
                          ? (index - 1 + n) % n
                          : event.key === 'ArrowRight'
                            ? (index + 1) % n
                            : undefined;
                  const state = next === undefined ? undefined : tabs[next];
                  if (!state) return;
                  event.preventDefault();
                  setChoice(state.id);
                  document.getElementById(`history-state-${next}`)?.focus();
                }}
              >
                <code>{id}</code>
                {chip && <span className={`status-chip ${status}`}>{chip}</span>}
              </button>
            ))}
          </div>
          {detail.more > 0 && (
            <span className="panel-note history-more">and {detail.more} more</span>
          )}
          <div
            className="history-drawings"
            data-missing-side={missingSide}
            role="tabpanel"
            id="history-drawings"
            aria-labelledby={`history-state-${tabs.indexOf(selected)}`}
          >
            <Drawing
              {...{ size, extra, theme, viewports, annotations }}
              item={selected.item}
              history={detail}
              revision={0}
              valid={false}
              navigate={keepState}
            />
          </div>
        </>
      ) : (
        <>
          <AnnotateButton disabled />
          <div className="empty-drawing">
            {error ? (
              <>
                <p role="alert">{error}</p>
                <button type="button" onClick={reload}>
                  Retry
                </button>
              </>
            ) : detail ? (
              <p>No state changed in this commit</p>
            ) : (
              <p role="status">Loading commit…</p>
            )}
          </div>
        </>
      )}
    </>
  );
}
