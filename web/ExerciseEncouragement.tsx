import { useEffect, useState, type FormEvent } from 'react';
import type { ExercisePlan } from '../shared/demo.js';
import { addCalendarDays, encouragementLimits, type EncouragementAssessment, type EncouragementEvent, type EncouragementRule, type EncouragementView } from '../shared/encouragement.js';
import { casePath, post, problemText, request, RequestError } from './client';
import { Icon } from './icon';
import { Badge, CardTitle, displayTime } from './ui';
import './exercise-encouragement.css';

const endpoint = '/api/exercise-encouragement';
const assessmentLabels: Record<EncouragementAssessment['status'], string> = {
  'insufficient-data': '紀錄不足',
  'below-plan': '低於設定場次',
  'within-plan': '在設定範圍內',
  'above-plan': '超出設定分鐘',
  hold: '待照護確認',
};
const eventLabels: Record<EncouragementEvent['kind'], string> = {
  encouragement: '已送出鼓勵',
  'above-plan': '已標記運動量偏高',
  'below-plan': '已標記場次偏少',
};
const sentTime = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei' });

function WeekAssessment({ label, assessment }: { label: string; assessment: EncouragementAssessment }) {
  const { weekStart, weekEnd, sessions, minutes, status } = assessment;
  return (
    <div className="exercise-rule__assessment">
      <div><strong>{label}</strong><small>{displayTime(weekStart)} 至 {displayTime(weekEnd)}</small></div>
      <p><strong>{sessions}</strong> 場・<strong>{minutes}</strong> 分鐘</p>
      <Badge tone={status === 'within-plan' ? 'teal' : 'amber'}>{assessmentLabels[status]}</Badge>
    </div>
  );
}

type RuleDraft = { enabled: boolean; minimum: string; maximum: string };

function RuleEditor({ initial, plan, hasElderAccount, saving, refreshing, onSave }: {
  initial: EncouragementRule | null;
  plan: ExercisePlan | null;
  hasElderAccount: boolean;
  saving: boolean;
  refreshing: boolean;
  onSave: (rule: EncouragementRule) => Promise<void>;
}) {
  const [draft, setDraft] = useState<RuleDraft>();
  const values = draft ?? {
    enabled: initial?.enabled ?? false,
    minimum: String(initial?.minWeeklySessions ?? plan?.weeklySessions ?? ''),
    maximum: String(initial?.maxWeeklyMinutes ?? (plan ? plan.weeklySessions * plan.minutesPerSession : '')),
  };
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  function edit(change: Partial<RuleDraft>) {
    setDraft({ ...values, ...change });
    setNotice('');
    setError('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || refreshing) return;
    setError('');
    setNotice('');
    try {
      await onSave({ enabled: values.enabled, minWeeklySessions: Number(values.minimum), maxWeeklyMinutes: Number(values.maximum) });
      setDraft(undefined);
      setNotice('規則已儲存。');
    } catch (problem) {
      setError(problemText(problem));
    }
  }

  return (
    <form className="exercise-rule__form" onSubmit={(event) => void save(event)}>
      <fieldset disabled={saving}>
        <legend>運動量提醒條件</legend>
        <label className="exercise-rule__toggle">
          <input type="checkbox" checked={values.enabled} onChange={(event) => edit({ enabled: event.target.checked })} />
          <span>啟用運動量提醒</span>
        </label>
        <div className="exercise-rule__fields">
          <div className="field">
            <label htmlFor="exercise-sessions">每週最低場次</label>
            <input id="exercise-sessions" aria-describedby="exercise-sessions-help" required type="number"
              min={1} max={encouragementLimits.sessions} value={values.minimum} onChange={(event) => edit({ minimum: event.target.value })} />
            <small id="exercise-sessions-help">{hasElderAccount ? '低於這個場次，符合條件時會送出站內鼓勵。' : '低於這個場次，在專業工作台標記場次偏少。'}</small>
          </div>
          <div className="field">
            <label htmlFor="exercise-minutes">每週分鐘上限</label>
            <input id="exercise-minutes" aria-describedby="exercise-minutes-help" required type="number"
              min={1} max={encouragementLimits.minutes} value={values.maximum} onChange={(event) => edit({ maximum: event.target.value })} />
            <small id="exercise-minutes-help">超過這個分鐘數，在專業工作台標記運動量偏高。</small>
          </div>
        </div>
        <p className="exercise-rule__explain">
          兩項條件同時成立時，優先標記分鐘偏高。有待確認的安全事件或紀錄不足時，暫緩送出鼓勵。此門檻僅供站內週次觀察與關懷提醒，不構成或變更現行醫囑運動處方（心率／強度上限仍以運動安排為準）。
        </p>
        <button className="button button--primary" type="submit" disabled={refreshing}>{saving ? '儲存中…' : '儲存規則'}</button>
      </fieldset>
      {notice && <p className="status-message" role="status">{notice}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
  );
}

export function ExerciseEncouragement({ caseId, plan, onAccessDenied }: {
  caseId?: string; plan: ExercisePlan | null; onAccessDenied: () => void;
}) {
  const [view, setView] = useState<EncouragementView>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [refreshState, setRefreshState] = useState<'idle' | 'loading' | 'updated'>('idle');
  const path = casePath(endpoint, caseId);
  const refreshing = refreshState === 'loading';

  useEffect(() => {
    const controller = new AbortController();
    request<EncouragementView>(path, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setView(result);
        setError('');
        setRefreshState(retry > 0 ? 'updated' : 'idle');
      })
      .catch((problem: unknown) => {
        if (controller.signal.aborted) return;
        setError(problemText(problem));
        setRefreshState('idle');
        if (problem instanceof RequestError && [401, 403].includes(problem.status)) setView(undefined);
        if (problem instanceof RequestError && problem.status === 403) onAccessDenied();
      });
    return () => controller.abort();
  }, [path, retry, onAccessDenied]);

  function refresh() {
    setError('');
    setRefreshState('loading');
    setRetry((value) => value + 1);
  }

  async function saveRule(rule: EncouragementRule) {
    setSaving(true);
    setError('');
    setRefreshState('idle');
    try {
      setView(await post<EncouragementView>(path, rule));
    } catch (problem) {
      if (problem instanceof RequestError && problem.status === 403) {
        setView(undefined);
        setError(problemText(problem));
        onAccessDenied();
      }
      throw problem;
    } finally {
      setSaving(false);
    }
  }

  if (!view && error) return (
    <section className="card empty-state">
      <p role="alert">{error}</p>
      <button className="button button--outline" type="button" onClick={refresh}>重新載入</button>
    </section>
  );
  if (!view) return <section className="card empty-state"><p role="status">正在載入運動量提醒…</p></section>;

  return (
    <div className="exercise-rule">
      <section className="card exercise-rule__settings">
        <div className="section-header">
          <CardTitle title="此個案的提醒規則" icon="pulse" />
          <Badge tone={view.rule?.enabled ? 'teal' : 'neutral'}>{view.rule ? view.rule.enabled ? '已啟用' : '已停用' : '尚未設定規則'}</Badge>
        </div>
        {plan && <p className="exercise-rule__plan">現行運動安排為每週 {plan.weeklySessions} 次，每次 {plan.minutesPerSession} 分鐘。</p>}
        {!plan && <p className="status-message">這位長輩尚未有運動安排，系統會暫緩鼓勵。</p>}
        {!view.hasElderAccount && <p className="status-message">此個案目前沒有長輩登入帳號，提醒記錄會留在專業工作台。</p>}
        {view.canEdit
          ? <RuleEditor initial={view.rule} plan={plan} hasElderAccount={view.hasElderAccount}
              saving={saving} refreshing={refreshing} onSave={saveRule} />
          : <p className="status-message">{view.rule
            ? `低於 ${view.rule.minWeeklySessions} 場或高於 ${view.rule.maxWeeklyMinutes} 分鐘時提醒。`
            : '請由有設定權限的照護成員建立規則。'}</p>}
      </section>

      <div className="exercise-rule__results">
        <section className="card">
          <div className="section-header exercise-rule__results-header">
            <CardTitle title="依已儲存門檻試算" icon="calendar" />
            <button className="button button--outline" type="button" disabled={saving || refreshing} onClick={refresh}>
              {refreshing ? '更新中…' : '重新載入結果'}
            </button>
          </div>
          {refreshState === 'updated' && <p className="status-message" role="status">提醒結果已更新。</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          {view.latest ? (
            <>
              <WeekAssessment label="最近結束的一週" assessment={view.latest} />
              {view.preview && <WeekAssessment label="更早有紀錄的一週" assessment={view.preview} />}
              <p className="exercise-rule__explain">可比較歷週紀錄與目前門檻。實際送出或標記的結果列在下方。</p>
            </>
          ) : <p className="status-message">儲存門檻後，即可試算最近一週的紀錄。</p>}
        </section>

        <section className="card">
          <CardTitle title="實際提醒紀錄" icon="clock" />
          {view.rule?.enabled && view.latest ? (
            <p className="exercise-rule__explain">
              台灣時間每週一 00:00 後評估前一週。本週的紀錄將於 {displayTime(addCalendarDays(view.latest.weekStart, 14))} 00:00 後開始評估。新規則從儲存當週生效。
            </p>
          ) : (
            <p className="exercise-rule__explain">{view.rule
              ? '自動提醒已停用，先前的提醒仍會保留。'
              : '啟用並儲存後，最快會在下個週一 00:00 後評估本週紀錄（台灣時間）。'}</p>
          )}
          {view.events.length ? (
            <ul className="exercise-rule__events">
              {view.events.map((event) => (
                <li key={`${event.weekStart}-${event.kind}`}>
                  <strong>{eventLabels[event.kind]}</strong>
                  <small>評估週次 {displayTime(event.weekStart)} 至 {displayTime(event.weekEnd)}</small>
                  <p>{event.message}</p>
                  <time dateTime={event.createdAt}>建立時間 {sentTime.format(new Date(event.createdAt))}</time>
                </li>
              ))}
            </ul>
          ) : <p className="status-message">目前還沒有送出或標記的提醒。</p>}
        </section>
      </div>
    </div>
  );
}

export function ExerciseEncouragementAlert({ caseId, onOpen }: { caseId?: string; onOpen: () => void }) {
  const view = useVisibleRequest<EncouragementView>(casePath(endpoint, caseId));
  const event = view?.events.find(({ weekStart }) => weekStart === view.latest?.weekStart);

  if (!event) return null;
  return (
    <section className="card exercise-rule__workspace-notice">
      <div>
        <CardTitle title={eventLabels[event.kind]} icon={event.kind === 'encouragement' ? 'heart' : 'alert'} />
        <p>{event.message}</p>
      </div>
      <button className="button button--outline" type="button" onClick={onOpen}>查看運動量提醒</button>
    </section>
  );
}

function useVisibleRequest<T>(path: string) {
  const [result, setResult] = useState<T>();

  useEffect(() => {
    let active: AbortController | undefined;
    function refresh() {
      if (document.visibilityState !== 'visible') return;
      active?.abort();
      const controller = new AbortController();
      active = controller;
      request<T>(path, { signal: controller.signal })
        .then((value) => { if (!controller.signal.aborted) setResult(value); })
        .catch((problem: unknown) => {
          if (!controller.signal.aborted && problem instanceof RequestError && [401, 403].includes(problem.status)) setResult(undefined);
        });
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 30_000);
    return () => {
      active?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [path]);
  return result;
}

export function ExerciseEncouragementInbox() {
  const events = useVisibleRequest<{ events: EncouragementEvent[] }>(endpoint + '/inbox')?.events;
  if (!events?.length) return null;
  return (
    <section className="card exercise-inbox" aria-labelledby="exercise-inbox-title">
      <div className="exercise-inbox__title">
        <span className="section-mark"><Icon name="heart" size={23} /></span>
        <h2 id="exercise-inbox-title">給你的運動鼓勵</h2>
      </div>
      <ul>
        {events.slice(0, 3).map((event) => (
          <li key={event.weekStart}>
            <time dateTime={event.createdAt}>{sentTime.format(new Date(event.createdAt))}</time>
            <p>{event.message}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
