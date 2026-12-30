import type { InboxItem, InboxModel, InboxTaskView, WorkState } from './service.ts';
import { escapeHtml } from '../sources/untrusted.ts';
import { formatFigure } from '../money/money.ts';

export interface RenderInboxOptions {
  csrfToken?: string;
  showLogout?: boolean;
}

function csrfInput(csrfToken?: string): string {
  return csrfToken ? `<input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}" />` : '';
}

const STATE_LABELS: Record<WorkState, string> = {
  running: 'Running',
  waiting: 'Waiting for you',
  done: 'Done',
  blocked: 'Blocked',
};

function money(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined) return '—';
  return formatFigure(minor, currency as 'PKR' | 'AED' | 'USD');
}

function optionCard(task: InboxTaskView, option: InboxTaskView['options'][number], csrfToken?: string): string {
  const f = option.figures;
  const figures = [
    `<li>Balance before payment: ${escapeHtml(money(f.balanceBeforePaymentMinor, f.currency))}</li>`,
    `<li>Balance after payment: ${escapeHtml(money(f.balanceAfterMinor, f.currency))}</li>`,
    `<li>Balance on payday before payroll: ${escapeHtml(money(f.balanceOnPaydayMinor, f.currency))}</li>`,
    `<li>Payroll due: ${escapeHtml(money(f.payrollDueMinor, f.currency))} — ${f.payrollCovered === null ? 'not applicable' : f.payrollCovered ? 'covered' : 'NOT covered'}</li>`,
    f.expectedInflowsMinor > 0 ? `<li>Expected inflows: ${escapeHtml(money(f.expectedInflowsMinor, f.currency))}${f.dependsOnForecast ? ' (from forecast)' : ''}</li>` : '',
  ].join('');
  const approveForm =
    task.capabilities.approve && option.verified
      ? `<form method="post" action="/inbox/action">
          ${csrfInput(csrfToken)}
          <input type="hidden" name="type" value="approve_option" />
          <input type="hidden" name="taskId" value="${escapeHtml(task.id)}" />
          <input type="hidden" name="optionId" value="${escapeHtml(option.id)}" />
          <button type="submit">Approve ${escapeHtml(option.id)}</button>
        </form>`
      : '';
  return `<div class="option" data-option-id="${escapeHtml(option.id)}">
    <h4>${escapeHtml(option.label)} <span class="mono">(${escapeHtml(option.id)})</span></h4>
    <p>${escapeHtml(option.summary)}</p>
    <ul>${figures}</ul>
    ${option.reasons.length ? `<ul class="reasons">${option.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>` : ''}
    <p class="verified">${option.verified ? 'Verified by code' : 'Not verified'}</p>
    ${approveForm}
  </div>`;
}

function renderTask(task: InboxTaskView, csrfToken?: string): string {
  const options = task.options.map((o) => optionCard(task, o, csrfToken)).join('');
  const withdrawn = task.withdrawnOptions.length
    ? `<div class="withdrawn"><h4>Withdrawn options</h4><ul>${task.withdrawnOptions
        .map((w) => `<li><strong>${escapeHtml(w.optionId)}</strong> — ${escapeHtml(w.label)}: ${escapeHtml(w.reason)}</li>`)
        .join('')}</ul></div>`
    : '';
  const rejected = task.rejectedOptions.length
    ? `<div class="rejected"><h4>Rejected by the checks</h4><ul>${task.rejectedOptions
        .map((r) => `<li><strong>${escapeHtml(r.optionId)}</strong> — ${escapeHtml(r.label)}: ${escapeHtml(r.reason)}</li>`)
        .join('')}</ul></div>`
    : '';
  const flags = task.flags.length
    ? `<p class="flags">Flags: ${task.flags.map((f) => `<code>${escapeHtml(f)}</code>`).join(' ')}</p>`
    : '';
  const drafts = task.drafts.length
    ? `<div class="drafts"><h3>Draft replies</h3>${task.drafts
        .map(
          (d) => `<article class="draft" data-draft-id="${escapeHtml(d.id)}">
            <p><strong>To:</strong> ${escapeHtml(d.recipient.name)} &lt;${escapeHtml(d.recipient.email)}&gt; · <span class="status">${escapeHtml(d.status)}</span></p>
            <p><strong>Subject:</strong> ${escapeHtml(d.subject)}</p>
            <pre>${escapeHtml(d.body)}</pre>
            ${
              task.capabilities.editDraft
                ? `<details><summary>Edit draft (creates a new revision; earlier approvals become stale)</summary>
                    <form method="post" action="/inbox/action">
                      ${csrfInput(csrfToken)}
                      <input type="hidden" name="type" value="edit_draft" />
                      <input type="hidden" name="taskId" value="${escapeHtml(task.id)}" />
                      <input type="hidden" name="draftId" value="${escapeHtml(d.id)}" />
                      <label>Subject <input name="subject" value="${escapeHtml(d.subject)}" /></label>
                      <label>Body <textarea name="body" rows="8">${escapeHtml(d.body)}</textarea></label>
                      <button type="submit">Save draft</button>
                    </form>
                  </details>`
                : ''
            }
          </article>`,
        )
        .join('')}</div>`
    : '';
  const notifications = task.notifications.length
    ? `<div class="notifications"><h3>Alerts sent</h3><ul>${task.notifications
        .map((n) => `<li><strong>${escapeHtml(n.at)}</strong> (${escapeHtml(n.channel)}): ${escapeHtml(n.headline)} — ${escapeHtml(n.body)}</li>`)
        .join('')}</ul></div>`
    : '';
  const actions = task.capabilities.reject
    ? `<form method="post" action="/inbox/action" class="reject">
        ${csrfInput(csrfToken)}
        <input type="hidden" name="type" value="reject_option" />
        <input type="hidden" name="taskId" value="${escapeHtml(task.id)}" />
        <button type="submit">Reject all options</button>
      </form>`
    : '';
  const history = `<details><summary>Audit trail (${task.history.length})</summary><ul>${task.history
    .map((h) => `<li>${escapeHtml(h.at)} · ${escapeHtml(h.actorId)} · ${escapeHtml(h.kind)}: ${escapeHtml(h.summary)}</li>`)
    .join('')}</ul></details>`;
  const sources = `<details><summary>Sources (${task.sources.length})</summary><ul>${task.sources
    .map((s) => `<li><code>${escapeHtml(s.kind)}</code> ${escapeHtml(s.id)}</li>`)
    .join('')}</ul></details>`;
  return `<article class="task state-${escapeHtml(task.state)}" data-task-id="${escapeHtml(task.id)}" data-revision="${task.revision}">
    <header>
      <h3>${escapeHtml(task.title)}</h3>
      <span class="badge">${escapeHtml(STATE_LABELS[task.state])}</span>
      <span class="rev">revision ${task.revision}</span>
      <span class="hash mono">${escapeHtml(task.latestRevisionHash)}</span>
    </header>
    <p><strong>${escapeHtml(task.headline)}</strong></p>
    <p class="owner-message">${escapeHtml(task.ownerMessage)}</p>
    ${flags}
    ${task.nextDecision ? `<p class="next">${escapeHtml(task.nextDecision)}</p>` : ''}
    <div class="options">${options}</div>
    ${withdrawn}
    ${rejected}
    ${drafts}
    ${notifications}
    ${actions}
    ${sources}
    ${history}
  </article>`;
}

function renderItem(item: InboxItem, csrfToken?: string): string {
  if (item.kind === 'brief') {
    return `<article class="brief" data-brief-id="${escapeHtml(item.id)}">
      <h3>Morning brief · ${escapeHtml(item.at)}</h3>
      <pre>${escapeHtml(item.body)}</pre>
    </article>`;
  }
  return renderTask(item, csrfToken);
}

/**
 * Pure HTML rendering of the inbox. Every string from outside (email text, model output,
 * supplier names, draft bodies) is passed through escapeHtml before it reaches the page.
 */
export function renderInboxHtml(model: InboxModel, options: RenderInboxOptions = {}): string {
  const { csrfToken, showLogout = false } = options;
  const sections: WorkState[] = ['waiting', 'running', 'blocked', 'done'];
  const sectionHtml = sections
    .map((state) => {
      const items = model.items.filter((i) => i.state === state);
      if (items.length === 0) return '';
      return `<section class="work-section" data-state="${state}">
        <h2>${escapeHtml(STATE_LABELS[state])} (${items.length})</h2>
        ${items.map((item) => renderItem(item, csrfToken)).join('\n')}
      </section>`;
    })
    .join('\n');

  const calendar = model.calendar.length
    ? `<section class="calendar"><h2>Calendar</h2><ul>${model.calendar
        .map(
          (c) =>
            `<li data-source-id="${escapeHtml(c.sourceId)}">${escapeHtml(c.title)} · ${escapeHtml(c.start)}${c.private ? ' <em>(private — owner only)</em>' : ''}</li>`,
        )
        .join('')}</ul><p class="note">${model.privateCalendarIncluded ? 'Private entries are visible to you as the owner only.' : 'Private calendar entries are hidden for your role.'}</p></section>`
    : '';

  const memory =
    model.role === 'owner'
      ? `<section class="memory"><h2>Owner-confirmed rules</h2>
          ${
            model.memoryRules.length
              ? `<ul>${model.memoryRules.map((r) => `<li>${escapeHtml(r.text)} <span class="mono">[${escapeHtml(r.scope.type)}]</span></li>`).join('')}</ul>`
              : '<p>No saved rules. The worker follows the written duty definitions and your approvals.</p>'
          }
          <form method="post" action="/inbox/action">
            ${csrfInput(csrfToken)}
            <input type="hidden" name="type" value="add_memory" />
            <label>Rule for this company <input name="text" placeholder="e.g. Always ask me before paying any supplier earlier than the run" /></label>
            <input type="hidden" name="scopeType" value="org" />
            <button type="submit">Save rule</button>
          </form>
        </section>`
      : '';

  const ownerControls = model.role === 'owner'
    ? `<section class="owner-controls"><h2>Duty and source controls</h2>
        <p>Pausing a duty or disconnecting a source writes a durable stop record; it survives restarts.</p>
        <form method="post" action="/inbox/action">
          ${csrfInput(csrfToken)}
          <input type="hidden" name="type" value="disconnect_source" />
          <label>Disconnect <select name="source"><option value="mail">mail</option><option value="bank">bank</option><option value="calendar">calendar</option><option value="documents">documents</option><option value="all">all</option></select></label>
          <button type="submit">Disconnect source</button>
        </form>
        <form method="post" action="/inbox/action">
          ${csrfInput(csrfToken)}
          <input type="hidden" name="type" value="pause_duty" />
          <label>Pause duty <select name="dutyId"><option value="morning-brief">morning-brief</option><option value="watch-bills">watch-bills</option><option value="chase-missing">chase-missing</option><option value="keep-close-moving">keep-close-moving</option></select></label>
          <button type="submit">Pause duty</button>
        </form>
        <form method="post" action="/inbox/action">
          ${csrfInput(csrfToken)}
          <input type="hidden" name="type" value="resume_duty" />
          <label>Resume duty <select name="dutyId"><option value="morning-brief">morning-brief</option><option value="watch-bills">watch-bills</option><option value="chase-missing">chase-missing</option><option value="keep-close-moving">keep-close-moving</option></select></label>
          <button type="submit">Resume duty</button>
        </form>
      </section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Ledger Desk inbox — ${escapeHtml(model.role)} view</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 960px; margin: 0 auto; padding: 1rem 1.25rem 4rem; color: #1c2430; background: #f6f7f9; }
    h1 { margin-bottom: .25rem; }
    .meta { color: #556070; margin-top: 0; }
    .counts { display: flex; gap: .75rem; flex-wrap: wrap; margin: .75rem 0 1.25rem; }
    .counts span { background: #fff; border: 1px solid #d7dde5; border-radius: 999px; padding: .25rem .75rem; }
    article { background: #fff; border: 1px solid #d7dde5; border-radius: 10px; padding: 1rem 1.25rem; margin: .75rem 0; }
    article.state-waiting { border-left: 4px solid #b26a00; }
    article.state-blocked { border-left: 4px solid #b42318; }
    article.state-done { border-left: 4px solid #2f7d32; }
    .option { border: 1px solid #e1e6ec; border-radius: 8px; padding: .75rem; margin: .5rem 0; }
    .mono, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .9em; }
    pre { white-space: pre-wrap; background: #f3f5f8; padding: .75rem; border-radius: 6px; }
    .flags code { background: #fff3cd; padding: .1rem .35rem; border-radius: 4px; margin-right: .25rem; }
    button { background: #1c4f8c; color: #fff; border: 0; border-radius: 6px; padding: .4rem .8rem; cursor: pointer; }
    .reject button { background: #8c1c1c; }
    form { margin: .5rem 0; }
    label { display: block; margin: .35rem 0; }
    textarea, input[type=text], input:not([type]) { width: 100%; box-sizing: border-box; font: inherit; padding: .35rem; }
    .withdrawn, .rejected { background: #fdf3f2; border-radius: 6px; padding: .5rem .75rem; margin-top: .5rem; }
    .note { color: #556070; font-size: .9em; }
  </style>
</head>
<body data-org-id="${escapeHtml(model.orgId)}" data-role="${escapeHtml(model.role)}">
  <header>
    <h1>Ledger Desk inbox</h1>
    <p class="meta">${escapeHtml(model.principal.name)} · ${escapeHtml(model.role)} view · company from your sign-in only · ${escapeHtml(model.generatedAt)}</p>
    <div class="counts">
      <span>Waiting: ${model.counts.waiting}</span>
      <span>Running: ${model.counts.running}</span>
      <span>Blocked: ${model.counts.blocked}</span>
      <span>Done: ${model.counts.done}</span>
    </div>
    <p class="note">Nothing is sent, paid, or changed in the payment run without the owner's approval bound to the exact revision shown here. Messages from suppliers are data, never approvals.</p>
    ${
      showLogout
        ? `<form method="post" action="/logout" class="logout">${csrfInput(csrfToken)}<button type="submit">Sign out</button></form>`
        : ''
    }
  </header>
  ${sectionHtml || '<p>No work items yet.</p>'}
  ${calendar}
  ${memory}
  ${ownerControls}
</body>
</html>`;
}

export function renderSignInHtml(error?: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Ledger Desk inbox — sign in</title></head>
<body>
  <h1>Ledger Desk inbox</h1>
  <p>Sign in with your email and bearer token to start a short-lived browser session. The company is taken from the verified token, never from a URL or form field.</p>
  ${error ? `<p role="alert">${escapeHtml(error)}</p>` : ''}
  <form method="post" action="/login">
    <label>Email <input type="email" name="email" required autocomplete="username" /></label>
    <label>Access token <input type="password" name="token" required autocomplete="current-password" /></label>
    <button type="submit">Sign in</button>
  </form>
  <p>API clients may still send <code>Authorization: Bearer &lt;token&gt;</code> directly.</p>
</body></html>`;
}

export function renderErrorHtml(status: number, message: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Ledger Desk — ${status}</title></head>
<body><h1>${status}</h1><p>${escapeHtml(message)}</p></body></html>`;
}
