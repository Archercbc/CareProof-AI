import { useMemo, useRef, useState, type FormEvent } from 'react';
import type { AuthorizedSnapshot } from '../shared/access.js';
import {
  coachAgentReport,
  coachQuestions,
  coachReply,
  type CoachAgentReport,
  type CoachFinding,
  type CoachRecommendation,
  type FindingLevel,
  type TrackingStatus,
} from '../shared/coachAgent.js';
import { riskLabels, type RiskLevel } from '../shared/risk.js';
import { TrendChart } from './charts';
import { compactDate } from './sessionAnalytics';
import { Badge, CardTitle } from './ui';
import './coach-agent.css';

const riskTone: Record<RiskLevel, 'red' | 'amber' | 'teal'> = { urgent: 'red', watch: 'amber', safe: 'teal' };
const findingTone: Record<FindingLevel, 'red' | 'amber' | 'teal'> = { urgent: 'red', watch: 'amber', info: 'teal' };
const findingLabel: Record<FindingLevel, string> = { urgent: '緊急', watch: '留意', info: '資訊' };
const trackingTone: Record<TrackingStatus, 'teal' | 'amber' | 'neutral'> = { 達成: 'teal', 追蹤中: 'neutral', 待確認: 'amber' };

const detailPages = [
  { page: 'coach-sessions', label: '查看場次分析' },
  { page: 'coach-trends', label: '查看趨勢與負荷' },
  { page: 'coach-baseline', label: '查看前後測' },
] as const;

type Props = {
  snapshot: AuthorizedSnapshot;
  onNavigate?: (page: typeof detailPages[number]['page']) => void;
};

export function CoachAgentPage({ snapshot, onNavigate }: Props) {
  const report = useMemo(() => coachAgentReport(snapshot), [snapshot]);
  const { input, risk, findings, recommendations, tracking, events } = report;
  const mainFindingCount = 3;
  const riskLabel = !input.sessionsAnalysed && !events.pendingHelp
    ? '缺少場次'
    : risk.level === 'safe' ? '近期無提醒' : riskLabels[risk.level];
  const nextStep = recommendations[0];
  const range = input.dateRange ? `${compactDate(input.dateRange.from)}–${compactDate(input.dateRange.to)}` : '暫無場次';

  return (
    <div className="dashboard-stack coach-agent">
      <section className="card">
        <CardTitle title="近期重點" detail={`${input.person}・${range}・${input.sessionsAnalysed} 場紀錄`} icon="agent" />
        <div className="coach-agent__priority">
          <div className="coach-agent__risk">
            <div className="coach-agent__finding-head">
              <strong>近期紀錄</strong>
              <Badge tone={input.sessionsAnalysed || events.pendingHelp ? riskTone[risk.level] : 'neutral'}>{riskLabel}</Badge>
            </div>
            <p>{report.summary}</p>
            {!!risk.reasons.length && (input.sessionsAnalysed > 0 || events.pendingHelp) && (
              <ul className="coach-agent__reasons">
                {risk.reasons.map((reason) => <li key={reason}>{reason}</li>)}
              </ul>
            )}
          </div>
          {nextStep && (
            <div className="coach-agent__next">
              <h3>下一步</h3>
              <Recommendation item={nextStep} />
            </div>
          )}
        </div>
        {recommendations.length > 1 && (
          <details className="coach-agent__disclosure">
            <summary>其他建議（{recommendations.length - 1}）</summary>
            <ul className="coach-agent__recs">
              {recommendations.slice(1).map((item) => <li key={item.title}><Recommendation item={item} /></li>)}
            </ul>
          </details>
        )}
        {onNavigate && (
          <div className="coach-agent__links" role="group" aria-label="查看詳細資料">
            {detailPages.map(({ page, label }) => (
              <button key={page} type="button" className="button button--outline" onClick={() => onNavigate(page)}>{label}</button>
            ))}
          </div>
        )}
      </section>

      {findings.length > 0 && (
        <section className="card">
          <CardTitle title="重點發現" icon="spark" />
          <FindingList findings={findings.slice(0, mainFindingCount)} />
          {findings.length > mainFindingCount && (
            <details className="coach-agent__disclosure">
              <summary>展開其餘發現（{findings.length - mainFindingCount}）</summary>
              <FindingList findings={findings.slice(mainFindingCount)} />
            </details>
          )}
        </section>
      )}

      <CoachChat key={report.generatedFor} report={report} />

      {tracking.length > 0 && (
        <section className="card">
          <CardTitle title="持續追蹤" detail="依已登錄場次更新" icon="calendar" />
          <div className="table-wrap">
            <table className="sessions-table">
              <thead><tr><th>追蹤項目</th><th>指標</th><th>目標</th><th>期限</th><th>狀態</th></tr></thead>
              <tbody>
                {tracking.map((row) => (
                  <tr key={row.item}>
                    <th scope="row">{row.item}{row.detail && <small className="coach-agent__tracking-detail">{row.detail}</small>}</th>
                    <td>{row.metric}</td>
                    <td>{row.target}</td>
                    <td>{compactDate(row.due)}</td>
                    <td><Badge tone={trackingTone[row.status]}>{row.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {input.sessionsAnalysed > 0 && <TrendDetails report={report} />}
    </div>
  );
}

function Recommendation({ item }: { item: CoachRecommendation }) {
  return (
    <div className="coach-agent__rec">
      <div className="coach-agent__finding-head">
        <strong>{item.title}</strong>
        {item.needsMedicalConfirm && <Badge tone="amber">需醫療人員確認</Badge>}
      </div>
      <span className="coach-agent__detail">{item.detail}</span>
      {item.rationale.length > 0 && <small className="coach-agent__why">{item.rationale}</small>}
    </div>
  );
}

function FindingList({ findings }: { findings: CoachFinding[] }) {
  return (
    <ul className="coach-agent__findings">
      {findings.map((finding) => (
        <li key={finding.title} className={`coach-agent__finding coach-agent__finding--${finding.level}`}>
          <div className="coach-agent__finding-head">
            <Badge tone={findingTone[finding.level]}>{findingLabel[finding.level]}</Badge>
            <strong>{finding.title}</strong>
          </div>
          <span className="coach-agent__detail">{finding.detail}</span>
          {finding.evidence.length > 0 && (
            <details className="coach-agent__evidence">
              <summary>查看依據</summary>
              <ul>{finding.evidence.map((line) => <li key={line}>{line}</li>)}</ul>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

function TrendDetails({ report }: { report: CoachAgentReport }) {
  const { input: { plan }, trends } = report;
  const { weekly, intensity, sameLoad } = trends;
  const fatigue = trends.fatigue.at(-1);
  return (
    <details className="card coach-agent__trend">
      <summary>查看趨勢摘要</summary>
      <p className="coach-agent__why">{plan
        ? `已確認安排為每週 ${plan.weeklySessions} 次、每次 ${plan.minutesPerSession} 分鐘、${plan.metsLow}–${plan.metsHigh} METs，心率上限 ${plan.bpmCeiling} bpm。`
        : '目前沒有經確認的運動安排，圖表呈現已記錄的場次數值。'}</p>
      <h3 className="coach-agent__subhead">每週紀錄</h3>
      <ul className="coach-agent__weeks">
        {weekly.map((week) => (
          <li key={week.weekStart}>
            <strong>{compactDate(week.weekStart)} 當週</strong>
            <span>{week.sessions}{week.targetSessions !== null ? `／${week.targetSessions}` : ''} 次・{week.minutes}{week.targetMinutes !== null ? `／${week.targetMinutes}` : ''} 分鐘</span>
            {week.completionPct !== null && (
              <Badge tone={week.completionPct >= 100 ? 'teal' : 'neutral'}>次數達成 {week.completionPct}%</Badge>
            )}
          </li>
        ))}
      </ul>
      <div className="trend-grid trend-grid--three coach-agent__charts">
        <TrendChart title="每場平均強度" unit="METs" color="#7a5a8c"
          points={intensity.map((row) => ({ label: compactDate(row.date), value: row.avgMets, excluded: row.stoppedEarly }))}
          note={plan ? `${intensity.filter(({ inPlanRange }) => inPlanRange).length}／${intensity.length} 場在安排範圍。空心點為提早停止的場次。` : '空心點為提早停止的場次。'} />
        <TrendChart title="自覺費力（RPE）" unit="分" color="#a4462f"
          points={intensity.map((row) => ({ label: compactDate(row.date), value: row.rpe }))} />
        {sameLoad && (
          <TrendChart title={`阻力 ${sameLoad.resistance} 的每瓦心跳`} unit="bpm/W" color="#496e60"
            points={sameLoad.rows.map((row) => ({ label: compactDate(row.date), value: row.bpmPerWatt, excluded: row.stoppedEarly }))}
            note="比較相同阻力的紀錄。空心點為提早停止的場次。" />
        )}
      </div>
      {fatigue && (
        <>
          <h3 className="coach-agent__subhead">{fatigue.sessionId} 疲累中止紀錄</h3>
          <p className="coach-agent__detail">
            第 {fatigue.steadyFrom}–{fatigue.fadeAfter} 分鐘平均 {fatigue.steadyWatts} W，後段平均 {fatigue.lateWatts} W。
            {fatigue.bpmDrift !== null && `前後段心率約為 ${fatigue.steadyBpm} 與 ${fatigue.lateBpm} bpm。`}
            {fatigue.minSpo2 !== null && `最低血氧 ${fatigue.minSpo2}%。`}
          </p>
        </>
      )}
    </details>
  );
}

function CoachChat({ report }: { report: CoachAgentReport }) {
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<{ id: number; ask: string; reply: string }[]>([]);
  const box = useRef<HTMLInputElement>(null);

  function send(event: FormEvent) {
    event.preventDefault();
    const ask = draft.trim();
    if (!ask) return;
    const reply = coachReply(ask, report);
    setTurns((list) => [...list, { id: list.length + 1, ask, reply }]);
    setDraft('');
  }

  return (
    <section className="card">
      <CardTitle title="詢問教練 Agent" detail={`依${report.input.name}目前授權的紀錄回答`} icon="chat" />
      <ol className="family-agent__chat" aria-live="polite" aria-label="對話">
        {turns.map((turn) => (
          <li key={turn.id}>
            <div className="family-chat__question"><strong>你：</strong>{turn.ask}</div>
            <div className="family-chat__answer"><strong>教練 Agent：</strong>{turn.reply}</div>
          </li>
        ))}
      </ol>
      <div className="family-agent__chips" role="group" aria-label="快速帶入">
        {coachQuestions.map((question) => (
          <button key={question} type="button" className="button button--outline" onClick={() => { setDraft(question); box.current?.focus(); }}>{question}</button>
        ))}
      </div>
      <form className="family-agent__form" onSubmit={send}>
        <label className="field">
          <input ref={box} aria-label="想說的話" value={draft} maxLength={240} onChange={(event) => setDraft(event.target.value)} placeholder="輸入想問教練 Agent 的話" />
        </label>
        <button type="submit" className="button button--primary" disabled={!draft.trim()}>送出</button>
      </form>
    </section>
  );
}
