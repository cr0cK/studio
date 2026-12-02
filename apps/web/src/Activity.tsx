import type { Iteration } from './api';

function duration(started: string, ready: string) {
  const seconds = Math.max(0, (Date.parse(ready) - Date.parse(started)) / 1000);
  return `${seconds.toLocaleString(undefined, { maximumFractionDigits: 1 })} s`;
}

export function Activity({ iterations }: { iterations: Iteration[] }) {
  return (
    <section className="panel-content" aria-label="Activity">
      {iterations.length === 0 && <p>No iterations yet</p>}
      {iterations.map(({ id, state, started, ready, plan, activity }) => (
        <section key={id} className="review-card activity-card">
          <h3>
            Iteration {id} <span className="status-chip">{state}</span>
          </h3>
          {ready && <p className="panel-note">Time to ready · {duration(started, ready)}</p>}
          {plan && (
            <dl className="activity-plan">
              <dt>Level</dt>
              <dd>{plan.level}</dd>
              <dt>Targets</dt>
              <dd>
                <code>{plan.targets.join(', ')}</code>
              </dd>
              <dt>Reason</dt>
              <dd>{plan.reason}</dd>
            </dl>
          )}
          {activity && activity.length > 0 && (
            <>
              <h4>Workers</h4>
              <ul className="workers">
                {activity.map(({ worker, file, state, errors, at }) => (
                  <li key={JSON.stringify([worker, file])}>
                    <div>
                      <strong>{worker}</strong> <code>{file}</code>
                    </div>
                    <div>
                      <span className={`status-chip ${state}`}>{state}</span>
                      {state === 'failed' &&
                        errors !== undefined &&
                        ` · ${errors} ${errors === 1 ? 'error' : 'errors'}`}
                      {' · '}
                      <time dateTime={at}>{new Date(at).toLocaleTimeString()}</time>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      ))}
    </section>
  );
}
