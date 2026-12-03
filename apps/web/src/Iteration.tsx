import { type ReactNode, useState } from 'react';
import type { DirtyDesign, FindingsSnapshot, Iteration } from './api';
import { useDecision } from './decisions';
import { type FindingControls, FindingList } from './Findings';

export function IterationCard({
  iteration,
  reviewControls,
  reviewed,
  connected,
  agentAvailable,
  sessionEnded,
  findings,
  findingControls,
}: {
  iteration: Iteration;
  reviewControls?: ReactNode;
  reviewed: boolean;
  connected: boolean;
  agentAvailable: boolean;
  sessionEnded: boolean;
  findings: FindingsSnapshot | undefined;
  findingControls: FindingControls;
}) {
  const { id, state, snapshot, summary, baselineMoved, error, checkpoint } = iteration;
  const [comment, setComment] = useState('');
  const decision = useDecision(iteration.ready);
  const locked = !connected || decision.pending;
  const stale = error?.code === 'changed-since-review' && !baselineMoved;
  const busy = state === 'accepting' || (state === 'refusing' && !error);
  const review =
    !checkpoint && (state === 'ready' || state === 'accepting' || state === 'refusing' || stale);
  const abandon = baselineMoved || sessionEnded || iteration.restored || state === 'failed';
  const failure = stale
    ? undefined
    : baselineMoved
      ? decision.error
      : (error?.message ?? decision.error);
  const send = (action: string, fields: Record<string, unknown> = {}) =>
    decision.send(`/api/iteration/${action}`, { iteration: id, ...fields });

  return (
    <section className="iteration-bar" aria-label="Open iteration">
      <div className="iteration-heading">
        <strong>Iteration {id}</strong>
        <span className={`status-chip ${state}`}>{state}</span>
        {summary && !checkpoint && <span className="iteration-summary">{summary}</span>}
      </div>
      {(baselineMoved || stale) && (
        <p className="iteration-warning" role="status">
          {baselineMoved ? 'The branch or design/ in HEAD moved.' : 'design/ changed since review'}
        </p>
      )}
      {failure && (
        <p className="iteration-error" role="alert">
          {failure}
        </p>
      )}
      {state === 'failed' && findings?.findings.length ? (
        <div className="iteration-findings">
          <strong>Findings left</strong>
          {findings.outdated && <span className="status-chip warning">Outdated</span>}
          <FindingList items={findings.findings} controls={findingControls} />
        </div>
      ) : null}
      {(review || abandon || (state === 'refusing' && error)) && (
        <form
          className="iteration-actions"
          onSubmit={(event) => {
            event.preventDefault();
            if (!locked && !baselineMoved && state === 'failed' && agentAvailable)
              void send('retry', { comment });
          }}
        >
          {review && !baselineMoved && reviewControls}
          {state === 'failed' && !baselineMoved && (
            <input
              aria-label="Retry comment"
              placeholder="Comment for the art director"
              value={comment}
              disabled={locked || !agentAvailable}
              onChange={(event) => setComment(event.target.value)}
            />
          )}
          <div className="card-actions">
            {abandon && (
              <button type="button" disabled={locked || busy} onClick={() => void send('abandon')}>
                Abandon
              </button>
            )}
            {state === 'failed' && !baselineMoved && (
              <button type="submit" className="primary" disabled={locked || !agentAvailable}>
                Retry
              </button>
            )}
            {state === 'refusing' && error && !baselineMoved && (
              <button
                type="button"
                className="primary"
                disabled={locked}
                onClick={() => void send('retry')}
              >
                Retry
              </button>
            )}
            {review && !baselineMoved && (
              <>
                <button
                  type="button"
                  disabled={locked || stale || !reviewed || state !== 'ready'}
                  onClick={() => void send('refuse', { snapshot })}
                >
                  Refuse
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={locked || stale || !reviewed || state !== 'ready'}
                  onClick={() => void send('accept', { snapshot })}
                >
                  Accept
                </button>
              </>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

export function DirtyDesignCard({ dirty, disabled }: { dirty: DirtyDesign; disabled: boolean }) {
  const [confirm, setConfirm] = useState(false);
  const { pending, error, send } = useDecision();
  const locked = disabled || pending;
  return (
    <section className="iteration-bar" aria-label="Uncommitted design files">
      <strong>Uncommitted design files</strong>
      <ul className="dirty-files">
        {dirty.files.map((file) => (
          <li key={file}>
            <code>{file}</code>
          </li>
        ))}
      </ul>
      {error && (
        <p className="iteration-error" role="alert">
          {error}
        </p>
      )}
      {confirm && dirty.canDiscard && (
        <p role="status">Discard these changes and restore design/ to HEAD?</p>
      )}
      <div className="card-actions">
        {confirm && dirty.canDiscard ? (
          <>
            <button type="button" disabled={pending} onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button
              type="button"
              disabled={locked}
              onClick={() => void send('/api/iteration/discard', { iteration: dirty.iteration })}
            >
              Confirm discard
            </button>
          </>
        ) : (
          <>
            {dirty.canDiscard && (
              <button type="button" disabled={locked} onClick={() => setConfirm(true)}>
                Discard
              </button>
            )}
            <button
              type="button"
              className="primary"
              disabled={locked}
              onClick={() => void send('/api/iteration/commit', { iteration: dirty.iteration })}
            >
              Commit
            </button>
          </>
        )}
      </div>
    </section>
  );
}
