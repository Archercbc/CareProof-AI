import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AuthorizedSnapshot } from '../shared/access.js';
import { answerCareQuestion, buildCareBrief, careHandoffDraft, handoffTime, type CareHandoffReport } from '../shared/careAgent.js';
import { casePath, problemText, request } from './client';
import { Badge, CardTitle } from './ui';
import './care-agent.css';

const options = ['個案目前的照護狀態？', '這次為什麼停？', '下次回訪要先確認什麼？'];
const reportLimit = 3000;

export function StaffAgentPage({ snapshot, caseId, onAccessLost, onOpenQueue }: {
  snapshot: AuthorizedSnapshot;
  caseId?: string;
  onAccessLost: (problem: unknown) => boolean;
  onOpenQueue: () => void;
}) {
  const brief = buildCareBrief(snapshot);
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<{ id: number; ask: string; reply: string }[]>([]);
  const box = useRef<HTMLInputElement>(null);

  function send(event: FormEvent) {
    event.preventDefault();
    const ask = draft.trim();
    if (!ask) return;
    setTurns((list) => [...list, { id: list.length + 1, ask, reply: answerCareQuestion(brief, ask) }]);
    setDraft('');
  }

  return (
    <div className="dashboard-stack care-agent">
      <section className="card" id="care-current-status" tabIndex={-1}>
        <div className="section-header">
          <CardTitle title="目前照護狀態" detail={`${snapshot.person.name}・${snapshot.person.id}`} icon="care" />
          <div className="care-agent__status-actions">
            <Badge tone={brief.status.tone}>{brief.status.heading}</Badge>
            <a className="text-button" href="#care-handoff-report">寫交班報告</a>
          </div>
        </div>
        <ul className="handoff__list">{brief.status.detail.map((item) => <li key={item}>{item}</li>)}</ul>
      </section>
      <div className="dashboard-grid dashboard-grid--two">
        <section className="card" id="care-attention" tabIndex={-1}>
          <CardTitle title="注意事項與來源" icon="info" />
          {brief.attention.length ? (
            <ul className="care-agent__items">
              {brief.attention.map(({ id, heading, detail, source }) => (
                <li key={id}><strong>{heading}</strong><p>{detail}</p><small>{source}</small></li>
              ))}
            </ul>
          ) : <p className="status-message">近期紀錄沒有標記事項。</p>}
        </section>
        <section className="card" id="care-next-visit" tabIndex={-1}>
          <CardTitle title="下次要做什麼" icon="clock" />
          {brief.next.length ? (
            <ol className="care-agent__items">
              {brief.next.map(({ text, source, due, owner }) => (
                <li key={text}>
                  <strong>{text}</strong>
                  <small>{[owner && `負責人 ${owner}`, due && `期限 ${handoffTime(due)}`, source].filter(Boolean).join('・')}</small>
                </li>
              ))}
            </ol>
          ) : <p className="status-message">目前沒有已排定的後續事項。</p>}
          <button className="button button--outline" type="button" onClick={onOpenQueue}>前往照護工作台</button>
        </section>
      </div>
      <CareHandoff caseId={caseId} template={careHandoffDraft(brief)} onAccessLost={onAccessLost} />
      <section className="card">
        <CardTitle title="詢問居服 Agent" icon="chat" />
        <ol className="family-agent__chat" aria-live="polite" aria-label="對話">
          {turns.map((turn) => (
            <li key={turn.id}>
              <div className="family-chat__question"><strong>你：</strong>{turn.ask}</div>
              <div className="family-chat__answer care-agent__answer"><strong>居服 Agent：</strong>{turn.reply}</div>
            </li>
          ))}
        </ol>
        <div className="family-agent__chips" role="group" aria-label="快速帶入">
          {options.map((ask) => (
            <button key={ask} type="button" className="button button--outline" onClick={() => { setDraft(ask); box.current?.focus(); }}>{ask}</button>
          ))}
        </div>
        <form className="family-agent__form" onSubmit={send}>
          <label className="field">
            <input ref={box} aria-label="想說的話" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={240} placeholder="詢問目前進度、需留意的事或回訪事項" />
          </label>
          <button type="submit" className="button button--primary" disabled={!draft.trim()}>送出</button>
        </form>
      </section>
    </div>
  );
}

function CareHandoff({ caseId, template, onAccessLost }: {
  caseId?: string;
  template: string;
  onAccessLost: (problem: unknown) => boolean;
}) {
  const [reports, setReports] = useState<CareHandoffReport[]>();
  const [workingCopy, setWorkingCopy] = useState<string>();
  const [error, setError] = useState('');
  const [savedNote, setSavedNote] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ note: string; requestId: string }>(null);
  const caseRequest = useRef<AbortController>(null);
  const path = casePath('/api/care-handoffs', caseId);

  useEffect(() => {
    const controller = new AbortController();
    caseRequest.current = controller;
    void request<{ reports: CareHandoffReport[] }>(path, { signal: controller.signal })
      .then(({ reports }) => { if (!controller.signal.aborted) setReports(reports); })
      .catch((problem: unknown) => {
        if (!controller.signal.aborted && !onAccessLost(problem)) setError(problemText(problem));
      });
    return () => controller.abort();
  }, [path, retry, onAccessLost]);

  const draft = workingCopy ?? template;
  const note = draft.trim();
  const excess = note.length - reportLimit;
  const latest = reports?.find((report) => report.note === savedNote);
  const alreadySaved = savedNote === note && Boolean(latest);

  async function save(event: FormEvent) {
    event.preventDefault();
    const signal = caseRequest.current?.signal;
    if (!signal || signal.aborted || !reports || busy || alreadySaved || !note || excess > 0) return;
    setBusy(true);
    setError('');
    try {
      if (pending.current?.note !== note) pending.current = { note, requestId: crypto.randomUUID() };
      const { report } = await request<{ report: CareHandoffReport }>(path, {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pending.current),
      });
      if (signal.aborted) return;
      setReports((items) => [report, ...(items ?? []).filter(({ id }) => id !== report.id)]);
      setSavedNote(report.note);
    } catch (problem: unknown) {
      if (!signal.aborted && !onAccessLost(problem)) setError(problemText(problem));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="card" id="care-handoff-report" tabIndex={-1}>
      <CardTitle title="交班報告" detail="確認來源與文字後存成具名紀錄" icon="file" />
      <form className="care-agent__draft" onSubmit={(event) => void save(event)}>
        <label className="field">
          <span>交班報告草稿</span>
          <textarea rows={9} value={draft} onChange={(event) => setWorkingCopy(event.target.value)} disabled={busy}
            aria-invalid={excess > 0 || undefined} aria-describedby={excess > 0 ? 'care-handoff-limit' : undefined} />
        </label>
        {excess > 0 && <p className="form-error" id="care-handoff-limit" role="alert">交班報告最多 {reportLimit} 字。請刪除至少 {excess} 字後再儲存。</p>}
        <div className="section-actions">
          <button className="button button--primary" type="submit" disabled={busy || !reports || alreadySaved || !note || excess > 0}>{busy ? '儲存中' : '確認並儲存報告'}</button>
          <button className="button button--outline" type="button" disabled={busy || workingCopy === undefined} onClick={() => setWorkingCopy(undefined)}>恢復目前摘要</button>
          <small className="muted">{note.length}／{reportLimit} 字</small>
        </div>
      </form>
      {error && (
        <div className="care-agent__feedback">
          <p className="form-error" role="alert">{error}</p>
          {!reports && <button className="button button--outline" type="button" onClick={() => { setError(''); setRetry((count) => count + 1); }}>重試載入報告</button>}
        </div>
      )}
      {alreadySaved && latest && <p className="status-message" role="status">已儲存・{latest.authorName}・{handoffTime(latest.savedAt)}</p>}
      <h3 className="list-title">已儲存的交班報告</h3>
      {!reports ? <p className="status-message">{error ? '目前無法載入交班報告。' : '正在載入已儲存的報告。'}</p>
        : reports.length ? (
          <div className="care-agent__history">
            {reports.map(({ id, authorName, savedAt, note: reportNote }) => (
              <details key={id}>
                <summary>{handoffTime(savedAt)}・{authorName}</summary>
                <p>{reportNote}</p>
              </details>
            ))}
          </div>
        ) : <p className="status-message">這位個案尚未儲存交班報告。</p>}
    </section>
  );
}
