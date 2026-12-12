import { useEffect, useId, useRef, useState } from 'react';
import type { AuthorizedSnapshot } from '../shared/access.js';
import { agentFocusLabels, availableAgentFocusTopics, type AgentFocusPreference, type AgentFocusTopic } from '../shared/agentFocus.js';
import { buildCareBrief, handoffTime } from '../shared/careAgent.js';
import type { Role } from '../shared/demo.js';
import { familyWeeks } from '../shared/familyAgent.js';
import { casePath, post, problemText, request } from './client';
import { Icon } from './icon';
import type { PageId } from './pages';
import { equipmentInfo, latestFirst } from './sessionAnalytics';
import { displayTime, progressSentence } from './ui';
import './agent-focus.css';

type Props = {
  role: Role;
  snapshot: AuthorizedSnapshot;
  caseId?: string;
  onNavigate: (page: PageId) => void;
  onAccessLost: (problem: unknown) => boolean;
};
type FocusCard = { detail: string; action: string } & ({ page: PageId } | { section: string });

function careFocusCard(topic: 'case-status' | 'care-attention' | 'next-visit', snapshot: AuthorizedSnapshot): FocusCard {
  const { status, attention, next } = buildCareBrief(snapshot);
  if (topic === 'case-status') {
    return { detail: status.heading, section: 'care-current-status', action: '查看個案狀態' };
  }
  if (topic === 'care-attention') {
    const first = attention[0];
    return {
      detail: first ? `${first.heading}。${first.sessionId}` : '近期紀錄沒有標記事項。',
      section: 'care-attention', action: '查看注意事項',
    };
  }
  const first = next[0];
  return {
    detail: first ? `${first.text}${first.due ? ` 期限 ${handoffTime(first.due)}。` : ''}` : '目前沒有已排定的後續事項。',
    section: 'care-next-visit', action: '查看回訪重點',
  };
}

function focusCard(topic: AgentFocusTopic, role: Role, snapshot: AuthorizedSnapshot): FocusCard {
  const { task, help, plan } = snapshot;
  const ordered = latestFirst(snapshot.sessions);
  const latest = ordered[0];
  const latestAlert = [...snapshot.alerts].sort((left, right) => right.time.localeCompare(left.time))[0];
  switch (topic) {
    case 'latest-session': {
      const recent = role === 'family' ? familyWeeks(snapshot).latest : latest;
      return {
        detail: recent
          ? `${displayTime(recent.date)}・${equipmentInfo[recent.equipment].label} ${recent.durationMinutes} 分鐘${recent.stoppedEarly ? '，有提早停止' : ''}。`
          : '目前沒有可查看的運動紀錄。',
        page: role === 'elder' ? 'elder-history' : role === 'family' ? 'family-overview' : 'coach-sessions',
        action: '查看運動紀錄',
      };
    }
    case 'weekly-activity': {
      const { current } = familyWeeks(snapshot);
      return {
        detail: current ? `${current.label} 運動 ${current.sessions} 次，共 ${current.minutes} 分鐘。` : '目前沒有可整理的週報。',
        page: 'family-weekly',
        action: '查看週報',
      };
    }
    case 'daily-reminders':
      return { detail: '查看每天的喝水、運動和吃藥時間。', page: 'elder-reminders', action: '查看提醒' };
    case 'care-progress':
      return {
        detail: help?.status === 'notified' ? '求助已登記，等候照護人員接手。'
          : progressSentence(task, Boolean(snapshot.sessions.find((session) => session.id === snapshot.scenarioSessionId)?.gap)),
        page: role === 'family' ? 'family-overview' : 'agents',
        action: '查看處理進度',
      };
    case 'case-status':
    case 'care-attention':
    case 'next-visit':
      return careFocusCard(topic, snapshot);
    case 'safety-events':
      return {
        page: 'medical-report', action: '查看事件紀錄',
        detail: latestAlert ? `${displayTime(latestAlert.time.slice(0, 10))}・${latestAlert.title}`
          : '目前沒有可查看的警示紀錄。',
      };
    case 'handoff-report':
      return { detail: '查看本案的交班摘要與可編輯草稿。', section: 'care-handoff-report', action: '前往交班報告' };
    case 'exercise-trend':
      return {
        detail: ordered.length ? `有 ${ordered.length} 場已登記紀錄可供比較。` : '目前沒有可比較的運動紀錄。',
        page: 'coach-trends',
        action: '查看趨勢與負荷',
      };
    case 'exercise-plan':
      return {
        detail: plan ? `每週安排 ${plan.weeklySessions} 次，每次 ${plan.minutesPerSession} 分鐘。` : '目前未登記運動安排。',
        page: role === 'coach' ? 'coach-trends' : 'medical-report',
        action: '查看運動安排',
      };
    case 'body-changes':
      return {
        detail: snapshot.baselines.length ? `有 ${snapshot.baselines.length} 次身體量測。` : '目前沒有可查看的身體量測。',
        page: role === 'elder' ? 'elder-body' : 'coach-baseline',
        action: '查看身體量測',
      };
    case 'vital-signs': {
      const measured = ordered.find(({ before, after }) => before || after);
      return {
        detail: measured
          ? `最近一筆量測在 ${displayTime(measured.date)} 的場次 ${measured.id}。`
          : '目前沒有可查看的運動前後量測。',
        page: 'medical-report',
        action: '查看量測紀錄',
      };
    }
    case 'version-history':
      return {
        detail: snapshot.versions[0] ? `最新可查看版本為 ${snapshot.versions[0].id}。` : '目前沒有可查看的版本紀錄。',
        page: 'medical-ledger',
        action: '查看來源與版本',
      };
  }
}

export function AgentFocus({ role, snapshot, caseId, onNavigate, onAccessLost }: Props) {
  const heading = useId();
  const editor = useId();
  const path = casePath('/api/agent-focus', caseId);
  const available = availableAgentFocusTopics(role, {
    exercise: Boolean(snapshot.familyReportThrough),
    care: snapshot.familyCanViewCareStatus === true,
    versions: snapshot.reviews !== undefined,
  });
  const [saved, setSaved] = useState<AgentFocusPreference>();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<AgentFocusTopic[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const currentRequest = useRef<AbortController>(null);
  const topics = saved?.topics?.filter((topic) => available.includes(topic)) ?? [];
  const draftTopics = draft.filter((topic) => available.includes(topic));
  const friendly = role === 'elder' || role === 'family';

  useEffect(() => {
    const controller = new AbortController();
    currentRequest.current = controller;
    setSaved(undefined);
    setEditing(false);
    setSaving(false);
    setError('');
    setNotice('');
    void request<AgentFocusPreference>(path, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setSaved(result); })
      .catch((problem: unknown) => {
        if (!controller.signal.aborted && !onAccessLost(problem)) setError(problemText(problem));
      });
    return () => controller.abort();
  }, [path, attempt, onAccessLost]);

  function openEditor() {
    setDraft(topics);
    setNotice('');
    setEditing(true);
  }

  function moveTopic(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= draftTopics.length) return;
    const next = [...draftTopics];
    [next[index], next[target]] = [next[target], next[index]];
    setDraft(next);
  }

  async function save(next: AgentFocusTopic[] | null) {
    const signal = currentRequest.current?.signal;
    if (saving || !signal || signal.aborted) return;
    setSaving(true);
    setError('');
    try {
      const result = await post<AgentFocusPreference>(path, { topics: next });
      if (signal.aborted) return;
      setSaved(result);
      setEditing(false);
      setNotice(result.topics ? '已儲存我的 Agent 重點。' : '已恢復預設。');
    } catch (problem) {
      if (!signal.aborted && !onAccessLost(problem)) setError(problemText(problem));
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  return (
    <section className="card agent-focus" aria-labelledby={heading}>
      <div className="agent-focus__header">
        <div className="card-title">
          <span className="icon-tile" aria-hidden="true"><Icon name="spark" /></span>
          <div>
              <h2 id={heading}>{friendly ? '我想先看的資訊' : '我的 Agent 重點'}</h2>
              <p>{available.length ? friendly ? '把常看的資訊放在這裡。' : '置頂你想先看的個案資訊。' : '可到照護團隊確認你的分享範圍。'}</p>
          </div>
        </div>
        {saved ? <button className="button button--outline" type="button" aria-controls={editing ? editor : undefined}
          aria-expanded={editing} disabled={saving || !available.length} onClick={editing ? () => setEditing(false) : openEditor}>
          {editing ? '收起設定' : '選擇重點'}
        </button> : error ? <button type="button" className="text-button" onClick={() => setAttempt((value) => value + 1)}>重新載入重點</button>
          : <small className="muted" role="status">載入重點…</small>}
      </div>
      {error && <p role="alert" className="form-error">{error}</p>}
      {notice && <p role="status" className="muted">{notice}</p>}
      {editing && <div className="agent-focus__editor" id={editor}>
        <p className="muted">選好主題後可以調整順序。{role === 'elder' ? '設定只會儲存在你的帳號。' : '設定只套用在你的帳號和目前個案。'}</p>
        <div className="agent-focus__chips" role="group" aria-label="可置頂的主題">
          {available.map((topic) => (
            <button key={topic} className="button button--outline" type="button" aria-pressed={draft.includes(topic)}
              disabled={saving} onClick={() => setDraft((previous) => previous.includes(topic)
                ? previous.filter((selected) => selected !== topic) : [...previous, topic])}>
              {agentFocusLabels[topic]}
            </button>
          ))}
        </div>
        {draftTopics.length > 0 && (
          <div className="agent-focus__order">
            <p>顯示順序</p>
            <ol aria-label="顯示順序">
              {draftTopics.map((topic, index) => (
                <li key={topic}>
                  <div>
                    <span>{agentFocusLabels[topic]}</span>
                    <span className="agent-focus__move">
                      <button type="button" className="button button--outline" aria-label={`${agentFocusLabels[topic]}往前`} disabled={saving || index === 0} onClick={() => moveTopic(index, -1)}>往前</button>
                      <button type="button" className="button button--outline" aria-label={`${agentFocusLabels[topic]}往後`} disabled={saving || index === draftTopics.length - 1} onClick={() => moveTopic(index, 1)}>往後</button>
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}
        <div className="agent-focus__actions">
          <button className="button button--primary" type="button" disabled={saving}
            onClick={() => void save(draftTopics)}>{saving ? '儲存中…' : '儲存重點'}</button>
          <button className="text-button" type="button" disabled={saving || (!topics.length && !draft.length)}
            onClick={() => void save(null)}>恢復預設</button>
        </div>
      </div>}
      {!editing && topics.length > 0 && <ul className="agent-focus__cards" aria-label="已置頂的重點">
        {topics.map((topic) => {
          const card = focusCard(topic, role, snapshot);
          return (
            <li key={topic}>
              <h3>{agentFocusLabels[topic]}</h3>
              <p>{card.detail}</p>
              {'page' in card ? <button type="button" className="text-button" onClick={() => onNavigate(card.page)}>{card.action}</button>
                : <a className="text-button" href={`#${card.section}`}>{card.action}</a>}
            </li>
          );
        })}
      </ul>}
    </section>
  );
}
