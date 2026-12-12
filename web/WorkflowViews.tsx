import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { AuthorizedSnapshot, ClinicalAgentAction, ClinicalAgentResult, ClinicalBrief, Link } from '../shared/access.js';
import { buildCareBrief } from '../shared/careAgent.js';
import { CLINICAL_FOCUS_KEYS, type ClinicalFocusKey, type ClinicalIndicatorCard, type ClinicalIndicatorKey, type MedicationContext } from '../shared/clinical.js';
import { buildClinicalIndicatorReport } from '../shared/clinicalIndicators.js';
import type { CareStatus, DemoSnapshot, Equipment, SafetyAlert, Session, SessionDraft, VerifyMode, VerifyResult } from '../shared/demo.js';
import { buildMedicationContext } from '../shared/medications.js';
import {
  ClinicalAgentCommunicationPanel,
  ClinicalAgentFollowUps,
  ClinicalAgentPolicyBar,
  ClinicalAgentViewpointCard,
  HandoffPreviewModal,
  type AgentFollowUpOption,
} from './ClinicalAgentPanel';
import { ClinicalIndicatorsCard } from './ClinicalIndicatorsCard';
import { ClinicalTopicModal, type ClinicalTopicKind } from './ClinicalTopicModal';
import { MedicationPanel } from './MedicationPanel';
import { SessionInspectModal } from './SessionInspectModal';
import { ClinicalBpChart, ClinicalHrChart, CompareBar, MetricLanes, ZoneBar } from './charts';
import { casePath, post, problemText, request } from './client';
import { Icon } from './icon';
import {
  compactDate,
  equipmentInfo,
  heartRateCoverageLabel,
  latestFirst,
  planSummary,
  selectPlanScopeSessions,
  summarizeSessionStats,
  weekday,
  weekSummary,
} from './sessionAnalytics';
import { Badge, CardTitle, CountUp, displayTime, gapPhrase, Metric, offset, progressSentence, shortStatus, statusLabels, statusSteps, stopPhrase, Term, Timeline, type RunAction } from './ui';

const nextCareStep = {
  pending: { action: 'accept', button: '接手待辦' },
  accepted: { action: 'adjust', button: '記錄已協助重戴' },
  adjusted: { action: 'followup', button: '確認回訪結果' },
  followup: { action: 'close', button: '確認結案' },
  closed: null,
} as const;

function CareSteps({ current }: { current: CareStatus }) {
  const currentIndex = statusSteps.indexOf(current);
  return (
    <ol className="care-steps" aria-label="照護處理進度">
      {statusSteps.map((step, index) => (
        <li key={step} aria-current={index === currentIndex ? 'step' : undefined} className={index <= currentIndex ? 'care-steps__reached' : undefined}>
          <span><Icon name={index < currentIndex ? 'check' : step === 'closed' ? 'shield' : 'care'} size={15} /></span>
          {shortStatus[step]}
        </li>
      ))}
    </ol>
  );
}

// 長輩自述疲累而中止時，居服員下次回訪要逐項確認
const revisitChecks = [
  '詢問當時喘、累的情形，以及是否胸悶、頭暈',
  '量測血壓、血氧與脈搏',
  '了解睡眠、進食與服藥是否有變化',
  '確認下一場是否需要降低強度，並回報教練',
];

function RevisitChecklist({ session }: { session: Session }) {
  return (
    <div className="callout callout--amber">
      <Icon name="info" size={18} />
      <div>
        <strong>下次回訪注意事項</strong>
        {session.selfReport && <p>{session.id} 長輩表示：「{session.selfReport}」</p>}
        <ul className="handoff__list">{revisitChecks.map((line) => <li key={line}>{line}</li>)}</ul>
      </div>
    </div>
  );
}

type QueueId = 'wear' | 'help';

function today(snapshot: DemoSnapshot) {
  return snapshot.sessions.find((item) => item.id === snapshot.scenarioSessionId)?.date ?? snapshot.sessions[0]?.date ?? '';
}

function scenarioOf(snapshot: DemoSnapshot) {
  return snapshot.sessions.find((item) => item.id === snapshot.scenarioSessionId);
}

export function CareQueue({ snapshot, runAction, busy, onOpenHandoff }: {
  snapshot: DemoSnapshot; runAction: RunAction; busy: boolean; onOpenHandoff: () => void;
}) {
  const { task, help } = snapshot;
  const brief = buildCareBrief(snapshot);
  const [selectedId, setSelectedId] = useState<QueueId>(help?.status === 'notified' ? 'help' : 'wear');
  const step = task && nextCareStep[task.status];
  const scenario = scenarioOf(snapshot);
  const fatigue = scenario?.stopReason === 'fatigue' ? scenario : null;
  // 疲累中止的待辦是回訪確認，不是重新配戴
  const stepButton = fatigue && task?.status === 'accepted' ? '記錄回訪重點' : step?.button;
  const followupVisit = snapshot.sessions.find((item) => item.id === snapshot.followUpSessionId);
  const date = today(snapshot);
  const week = weekSummary(snapshot.sessions.filter((item) => item.date <= date), snapshot.plan, date);
  const queue = [
    ...(help ? [{ id: 'help' as const, title: '本人求助', state: help.status === 'accepted' ? '已接手' : '等待接手', actionable: help.status === 'notified', owner: help.recipient }] : []),
    ...(task ? [{ id: 'wear' as const, title: fatigue ? '回訪確認' : '手環配戴確認', state: statusLabels[task.status], actionable: task.status !== 'closed', owner: task.owner }] : []),
  ];
  const selected = queue.find((item) => item.id === selectedId) ?? queue[0];
  const waiting = queue.filter((item) => item.actionable).length;
  const bucketOf = (item: (typeof queue)[number]) => {
    if (item.id === 'help') return help?.status === 'notified' ? '待接手' : '已完成';
    if (!task || task.status === 'pending') return '待接手';
    if (task.status === 'closed') return '已完成';
    return '即將回訪';
  };
  const buckets = ['待接手', '即將回訪', '已完成'] as const;
  const vitals = latestFirst(snapshot.sessions.filter((item) => item.date <= date && item.before)).slice(0, 4);

  return (
    <div className="dashboard-stack">
      <div className="metrics metrics--four" aria-label="今日摘要">
        <Metric label="需處理" value={waiting} unit="件" icon="care" tone={waiting ? 'amber' : 'neutral'} />
        <Metric label="等待接手的求助" value={help?.status === 'notified' ? 1 : 0} unit="件" icon="help" tone={help?.status === 'notified' ? 'red' : 'neutral'} />
        <Metric label="本週運動" value={`${week.count}/${week.targetSessions}`} unit="次" icon="calendar" />
        <Metric label="已結案" value={task?.status === 'closed' ? 1 : 0} unit="件" icon="check" />
      </div>

      <div className="dashboard-grid dashboard-grid--care">
        <div className="dashboard-column">
          <section className="card queue-card">
            <CardTitle title="照護佇列" detail={`${snapshot.person.name}・目前 ${queue.length} 筆`} icon="care" />
            {queue.length ? buckets.map((title) => {
              const items = queue.filter((item) => bucketOf(item) === title);
              if (!items.length) return null;
              return (
                <div key={title}>
                  <h3 className="list-title">{title}</h3>
                  <ul className="queue-list">
                    {items.map((item) => (
                      <li key={item.id}>
                        <button className={`queue-item${item.id === selected?.id ? ' queue-item--selected' : ''}`} type="button" aria-pressed={item.id === selected?.id} onClick={() => setSelectedId(item.id)}>
                          <span className="queue-item__name"><Icon name={item.id === 'help' ? 'help' : 'care'} size={18} />{item.title}</span>
                          <span className="queue-item__owner">{item.owner || '負責人尚未寫入'}</span>
                          <Badge tone={item.actionable ? (item.id === 'help' ? 'red' : 'amber') : 'teal'}>{item.state}</Badge>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            }) : fatigue ? (
              <>
                <p className="status-message">{fatigue.id} {stopPhrase(fatigue)}。尚未建立待辦，下次回訪請逐項確認。</p>
                <RevisitChecklist session={fatigue} />
              </>
            ) : <p className="status-message">{(() => {
              const gap = scenario ? gapPhrase(scenario) : null;
              return gap ? `${gap}，原因待確認。目前尚未有回報，所以這裡沒有待辦。` : '目前沒有配戴回報或待接手的求助。';
            })()}</p>}
          </section>

          <section className="card handoff">
            <div className="section-header">
              <CardTitle title="交班摘要" icon="agent" />
            </div>
            <p className="status-message">{brief.next[0]?.text ?? `${brief.status.heading}。`}</p>
            <div className="section-actions">
              <button className="button button--outline" type="button" onClick={onOpenHandoff}>撰寫或查看交班報告</button>
            </div>
          </section>
        </div>

        <div className="dashboard-column">
          {selected?.id === 'wear' && task && (
            <section className="card task-card">
              <div className="section-header">
                <CardTitle title={fatigue ? '回訪確認待辦' : '配戴確認待辦'} icon="care" />
                <Badge tone={task.status === 'pending' ? 'amber' : 'teal'}>{statusLabels[task.status]}</Badge>
              </div>
              <div className="task-report"><small>本人回報</small><p>「{task.report}」</p></div>
              {fatigue ? <RevisitChecklist session={fatigue} /> : (() => {
                const gap = scenario ? gapPhrase(scenario) : null;
                return gap ? <p className="status-message">原始缺測仍在：{gap}，原因待確認。</p> : null;
              })()}
              <dl className="fact-list">
                <div><dt>指派人員</dt><dd>{task.owner}</dd></div>
                <div><dt>處理期限</dt><dd>{displayTime(task.due)}</dd></div>
                <div><dt>待辦編號</dt><dd>{task.id}</dd></div>
              </dl>
              <CareSteps current={task.status} />
              {step && (
                <div className="task-card__action">
                  {task.status === 'adjusted' && followupVisit && (
                    <div className="callout callout--amber">
                      <Icon name="info" size={18} />
                      <div>
                        <strong>確認的是已有的回訪結果</strong>
                        <p>回訪場次 {followupVisit.id}・{displayTime(followupVisit.date)} {followupVisit.time}。依據：{fatigue
                          ? `${stopPhrase(followupVisit) ?? `完成 ${followupVisit.durationMinutes}／${followupVisit.targetMinutes} 分鐘`}，自評費力 ${followupVisit.rpe} 分。`
                          : followupVisit.gap ? `${gapPhrase(followupVisit)}，原因待確認。` : '這場沒有標成心跳缺測。'}</p>
                      </div>
                    </div>
                  )}
                  <p className="muted">{progressSentence(task, true)}</p>
                  <button className="button button--primary" type="button" disabled={busy} onClick={() => void runAction({ role: 'care', action: step.action })}>
                    {busy ? '送出中' : stepButton}<Icon name="arrow" size={17} />
                  </button>
                </div>
              )}
            </section>
          )}
          {selected?.id === 'help' && help && (
            <section className="card task-card">
              <div className="section-header">
                <CardTitle title="本人求助" detail="安全流程・直接通知" icon="help" />
                <Badge tone={help.status === 'accepted' ? 'teal' : 'red'}>{help.status === 'accepted' ? '已接手' : '等待接手'}</Badge>
              </div>
              <dl className="fact-list"><div><dt>指定人員</dt><dd>{help.recipient}</dd></div></dl>
              {help.status === 'notified' && (
                <button className="button button--primary" type="button" disabled={busy} onClick={() => void runAction({ role: 'care', action: 'accept-help' })}>接手求助</button>
              )}
            </section>
          )}

          <section className="card">
            <CardTitle title="最近的運動前後量測" detail="居服員訪視時登錄" icon="drop" />
            <div className="table-wrap">
              <table className="sessions-table">
                <thead><tr><th>日期</th><th>項目</th><th>時間</th><th>運動前</th><th>運動後</th></tr></thead>
                <tbody>
                  {vitals.map((item) => (
                    <tr key={item.id}>
                      <th scope="row">{compactDate(item.date)}</th>
                      <td>{equipmentInfo[item.equipment].label}</td>
                      <td>{item.durationMinutes} 分</td>
                      <td>{item.before!.systolic}/{item.before!.diastolic}</td>
                      <td>{item.after!.systolic}/{item.after!.diastolic}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>

      <section className="card timeline-card">
        <CardTitle title="照護事件紀錄" detail="最新事件在前" icon="clock" />
        {snapshot.timeline.length ? <Timeline items={snapshot.timeline} /> : <p className="status-message">目前沒有可查看的照護事件。</p>}
      </section>
    </div>
  );
}

const safetySteps = ['偵測', '提示停止', '通知指定人員', '真人接手', '紀錄與回診檢視'];

// 自述疲累中止交給居服員下次回訪；回訪完成前停在「通知居服員」
function SafetyFlow({ alert, revisit }: { alert: SafetyAlert; revisit?: 'pending' | 'done' }) {
  const reached = alert.level === 'stop' ? 5 : revisit === 'pending' ? 3 : 4;
  const steps = alert.level === 'stop' ? safetySteps : revisit ? ['自述中止', '提醒', '通知居服員', '下次回訪確認', '紀錄'] : ['偵測', '提醒', '通知教練', '教練追蹤', '紀錄'];
  return (
    <ol className="safety-flow" aria-label="安全流程進度">
      {steps.map((step, index) => (
        <li key={step} className={index < reached ? 'safety-flow__done' : undefined} style={{ animationDelay: `${index * 120}ms` }}>
          <span>{index < reached ? <Icon name="check" size={14} /> : index + 1}</span>{step}
        </li>
      ))}
    </ol>
  );
}

export function CareSafety({ snapshot, runAction, busy }: { snapshot: DemoSnapshot; runAction: RunAction; busy: boolean }) {
  const plan = snapshot.plan;
  return (
    <div className="dashboard-stack">
      <section className="card safety-banner">
        <Icon name="stop" size={30} />
        <div>
          <h2>安全流程不等待 Agent</h2>
          <p>本人求助或超過安全上限時，系統依場域事先核定的規則直接通知指定人員；單純資料缺測先視為資料／設備事件，不判定健康異常。</p>
        </div>
      </section>

      {snapshot.help && (
        <section className={`card help-live${snapshot.help.status === 'notified' ? ' help-live--pulse' : ''}`}>
          <div className="section-header">
            <CardTitle title="本人求助" detail={`通知對象：${snapshot.help.recipient}`} icon="help" />
            <Badge tone={snapshot.help.status === 'accepted' ? 'teal' : 'red'}>{snapshot.help.status === 'accepted' ? '已接手' : '等待接手'}</Badge>
          </div>
          {snapshot.help.status === 'notified' && (
            <button className="button button--primary" type="button" disabled={busy} onClick={() => void runAction({ role: 'care', action: 'accept-help' })}>我來接手<Icon name="arrow" size={17} /></button>
          )}
        </section>
      )}

      {snapshot.alerts.map((alert) => (
        <section key={alert.id} className={`card alert-card alert-card--${alert.level}`}>
          <div className="section-header">
            <CardTitle title={alert.title} detail={`${displayTime(alert.time)}・場次 ${alert.sessionId}`} icon={alert.level === 'stop' ? 'stop' : 'alert'} />
            <Badge tone={alert.level === 'stop' ? 'red' : 'amber'}>{alert.level === 'stop' ? '停止運動' : '留意'}</Badge>
          </div>
          <SafetyFlow alert={alert} revisit={snapshot.sessions.find((item) => item.id === alert.sessionId)?.stopReason !== 'fatigue' ? undefined
            : alert.sessionId === snapshot.scenarioSessionId && (snapshot.task?.status === 'followup' || snapshot.task?.status === 'closed') ? 'done' : 'pending'} />
          <dl className="fact-list">
            <div><dt>發生情形</dt><dd>{alert.detail}</dd></div>
            <div><dt>觸發規則</dt><dd>{alert.rule}</dd></div>
            <div><dt>通知對象</dt><dd>{alert.notified}</dd></div>
            <div><dt>處理結果</dt><dd>{alert.resolution}</dd></div>
          </dl>
        </section>
      ))}

      <section className="card">
        <CardTitle title="目前生效的規則" detail={plan ? `由${plan.confirmedBy}確認` : undefined} icon="shield" />
        <div className="table-wrap">
          <table className="sessions-table">
            <thead><tr><th>條件</th><th>系統動作</th><th>交給誰</th></tr></thead>
            <tbody>
              <tr><td>心率高於 {plan?.bpmCeiling ?? '—'}</td><td>畫面提示停止運動、直接通知</td><td>居服員</td></tr>
              <tr><td>本人按下求助</td><td>直接通知，不經 Agent 或存證</td><td>居服員；家屬依本人同意</td></tr>
              <tr><td>自覺費力 ≥ 7</td><td>提醒於下次訓練前了解</td><td>運動教練</td></tr>
              <tr><td>自述喘或疲累而中止</td><td>提醒下次回訪優先確認呼吸與疲勞</td><td>居服員；同步家屬與教練</td></tr>
              <tr><td>心率資料缺測</td><td>標記缺口、不補值，建立待確認</td><td>居服員確認原因</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// 服務紀錄匯出：Excel 讀取 UTF-8 需要 BOM
function downloadCsv(rows: string[][], name: string) {
  const text = '\ufeff' + rows.map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

const equipmentByLabel: Record<string, Equipment> = {
  騎乘訓練台: 'cycle',
  手搖機: 'arm',
  數位重訓: 'strength',
};

function wholeNumber(value: string, label: string) {
  const text = value.trim();
  if (!/^\d+$/.test(text)) throw new Error(`${label}須為整數。`);
  return Number(text);
}

function splitCsv(line: string) {
  return line.split(',').map((cell) => cell.trim());
}

// 標題列固定，數位重訓可在後面加動作與向心、離心公斤
function parseSessionCsv(text: string): SessionDraft[] {
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) throw new Error('請貼上標題列與至少一筆場次。');
  if (lines.length > 21) throw new Error('一次最多匯入 20 筆。');
  const header = splitCsv(lines[0]);
  const expected = ['日期', '時間', '器材', '運動分鐘', '阻力', '踏頻', '心率', '自覺費力'];
  if (expected.some((name, index) => header[index] !== name)) {
    throw new Error('標題列須為：日期,時間,器材,運動分鐘,阻力,踏頻,心率,自覺費力。');
  }
  return lines.slice(1).map((line, index) => {
    try {
      const cells = splitCsv(line);
      const equipment = equipmentByLabel[cells[2] ?? ''];
      if (!equipment) throw new Error('器材請填騎乘訓練台、手搖機或數位重訓。');
      const bpmText = cells[6] ?? '';
      return {
        date: cells[0] ?? '',
        time: cells[1] ?? '',
        equipment,
        durationMinutes: wholeNumber(cells[3] ?? '', '運動分鐘'),
        resistance: equipment === 'strength' ? 0 : wholeNumber(cells[4] ?? '', '阻力'),
        rpm: equipment === 'strength' ? null : wholeNumber(cells[5] ?? '', '踏頻'),
        bpm: bpmText === '' ? null : wholeNumber(bpmText, '心率'),
        rpe: wholeNumber(cells[7] ?? '', '自覺費力'),
        strength: equipment === 'strength' ? {
          exercise: cells[8] ?? '',
          concentricKg: wholeNumber(cells[9] ?? '', '向心公斤'),
          eccentricKg: wholeNumber(cells[10] ?? '', '離心公斤'),
        } : null,
      };
    } catch (problem) {
      const detail = problem instanceof Error ? problem.message : '格式不正確。';
      throw new Error(`第 ${index + 1} 列：${detail}`, { cause: problem });
    }
  });
}

function SessionLog({ busy, onLog }: { busy: boolean; onLog: (entries: SessionDraft[]) => Promise<boolean> }) {
  const [date, setDate] = useState('2026-12-08');
  const [time, setTime] = useState('09:40');
  const [equipment, setEquipment] = useState<Equipment>('cycle');
  const [durationMinutes, setDurationMinutes] = useState('20');
  const [resistance, setResistance] = useState('2');
  const [rpm, setRpm] = useState('48');
  const [bpm, setBpm] = useState('96');
  const [rpe, setRpe] = useState('4');
  const [exercise, setExercise] = useState('坐姿推胸');
  const [concentricKg, setConcentricKg] = useState('8');
  const [eccentricKg, setEccentricKg] = useState('10');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  function oneDraft(): SessionDraft {
    return {
      date,
      time,
      equipment,
      durationMinutes: wholeNumber(durationMinutes, '運動分鐘'),
      resistance: equipment === 'strength' ? 0 : wholeNumber(resistance, '阻力'),
      rpm: equipment === 'strength' ? null : wholeNumber(rpm, '踏頻'),
      bpm: bpm.trim() === '' ? null : wholeNumber(bpm, '心率'),
      rpe: wholeNumber(rpe, '自覺費力'),
      strength: equipment === 'strength' ? {
        exercise: exercise.trim(),
        concentricKg: wholeNumber(concentricKg, '向心公斤'),
        eccentricKg: wholeNumber(eccentricKg, '離心公斤'),
      } : null,
    };
  }

  async function submitOne(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setDone('');
    try {
      const ok = await onLog([oneDraft()]);
      if (ok) setDone('已登錄這一場，下方服務表與其他角色的場次清單會看得到。');
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '請檢查欄位。');
    }
  }

  // 選到檔案就讀取內容並匯入，讀完清空選擇，同一檔可以再選一次
  async function importFile(file: File | undefined, input: HTMLInputElement) {
    setError('');
    setDone('');
    if (!file) return;
    try {
      const entries = parseSessionCsv(await file.text());
      const ok = await onLog(entries);
      if (ok) setDone(`已從 ${file.name} 匯入 ${entries.length} 場。`);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '請檢查表格。');
    } finally {
      input.value = '';
    }
  }

  return (
    <section className="card">
      <CardTitle title="登錄新的一場" detail="單筆填寫，或選擇 CSV 檔（含標題列，最多 20 筆）" icon="file" />
      <form className="log-grid" onSubmit={(event) => void submitOne(event)}>
        <label className="field">日期<input type="date" value={date} onChange={(event) => setDate(event.target.value)} required /></label>
        <label className="field">時間<input type="time" value={time} onChange={(event) => setTime(event.target.value)} required /></label>
        <label className="field">器材
          <select value={equipment} onChange={(event) => setEquipment(event.target.value as Equipment)}>
            <option value="cycle">騎乘訓練台</option>
            <option value="arm">手搖機</option>
            <option value="strength">數位重訓</option>
          </select>
        </label>
        <label className="field">運動分鐘<input inputMode="numeric" value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} required /></label>
        {equipment !== 'strength' && (
          <>
            <label className="field">阻力<input inputMode="numeric" value={resistance} onChange={(event) => setResistance(event.target.value)} required /></label>
            <label className="field">踏頻<input inputMode="numeric" value={rpm} onChange={(event) => setRpm(event.target.value)} required /></label>
          </>
        )}
        <label className="field">心率<input inputMode="numeric" value={bpm} placeholder="可空白，不補值" onChange={(event) => setBpm(event.target.value)} /></label>
        <label className="field">自覺費力 0–10<input inputMode="numeric" value={rpe} onChange={(event) => setRpe(event.target.value)} required /></label>
        {equipment === 'strength' && (
          <>
            <label className="field">動作<input value={exercise} onChange={(event) => setExercise(event.target.value)} required /></label>
            <label className="field">向心公斤<input inputMode="numeric" value={concentricKg} onChange={(event) => setConcentricKg(event.target.value)} required /></label>
            <label className="field">離心公斤<input inputMode="numeric" value={eccentricKg} onChange={(event) => setEccentricKg(event.target.value)} required /></label>
          </>
        )}
        <div className="log-actions">
          <button className="button button--primary" type="submit" disabled={busy}>登錄這一場</button>
        </div>
      </form>
      <label className="field log-csv">選擇 CSV 檔
        <input type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => void importFile(event.target.files?.[0], event.target)} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {done && <p className="status-message" role="status">{done}</p>}
    </section>
  );
}

export function CareService({ snapshot, busy, onLog }: {
  snapshot: DemoSnapshot;
  busy: boolean;
  onLog: (entries: SessionDraft[]) => Promise<boolean>;
}) {
  const sessions = latestFirst(snapshot.sessions);
  const reached = sessions.filter((item) => item.durationMinutes >= item.targetMinutes).length;
  const minutes = sessions.reduce((sum, item) => sum + item.durationMinutes, 0);
  const rows = sessions.map((item) => {
    const alert = snapshot.alerts.find((entry) => entry.sessionId === item.id);
    const fatigue = item.stopReason === 'fatigue';
    const care = item.id === snapshot.scenarioSessionId && snapshot.task ? `${fatigue ? '回訪確認' : '配戴確認'}：${statusLabels[snapshot.task.status]}` : '';
    const event = fatigue ? ['自述疲累中止', care].filter(Boolean).join('・') : alert ? alert.title : care || (item.gap ? '心率缺測' : '');
    return [
      item.date, item.time, item.id, equipmentInfo[item.equipment].label, String(item.durationMinutes), String(item.targetMinutes),
      item.durationMinutes >= item.targetMinutes ? '達成' : '未達成', String(item.avgMets),
      item.before ? `${item.before.systolic}/${item.before.diastolic}` : '', item.after ? `${item.after.systolic}/${item.after.diastolic}` : '',
      event, '設備紀錄＋居服員登錄',
    ];
  });
  const header = ['日期', '時間', '場次', '項目', '運動分鐘', '安排分鐘', '達成', '強度METs', '運動前血壓', '運動後血壓', '事件', '來源'];

  return (
    <div className="dashboard-stack">
      <SessionLog busy={busy} onLog={onLog} />
      <div className="metrics metrics--four">
        <Metric label="服務場次" value={sessions.length} unit="場" icon="calendar" />
        <Metric label="累積運動" value={minutes} unit="分鐘" icon="clock" />
        <Metric label="達成安排" value={`${reached}/${sessions.length}`} unit="場" icon="check" />
        <Metric label="照護事件" value={snapshot.alerts.length + (snapshot.task ? 1 : 0)} unit="件" icon="care" tone="amber" />
      </div>
      <section className="card">
        <div className="section-header">
          <CardTitle title="服務紀錄" detail={`${snapshot.person.name}・${snapshot.person.id}・${compactDate(sessions.at(-1)?.date ?? '')} – ${compactDate(sessions[0]?.date ?? '')}`} icon="file" />
          <button type="button" className="button button--primary" onClick={() => downloadCsv([header, ...rows], `CareProof-服務紀錄-${snapshot.person.id}.csv`)}>
            <Icon name="download" size={17} />匯出 Excel（CSV）
          </button>
        </div>
        <div className="table-wrap">
          <table className="sessions-table">
            <thead><tr>{header.slice(0, 11).map((cell) => <th key={cell}>{cell}</th>)}</tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row[2]}>
                  {row.slice(0, 11).map((cell, index) => <td key={index}>{index === 6 ? <Badge tone={cell === '達成' ? 'teal' : 'amber'}>{cell}</Badge> : cell || '—'}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted service-note">紀錄整理供人員查核；涉及長照補助、核銷或健保給付時，實際適用項目與申報資格須依主管機關及各制度的最新規定確認。</p>
      </section>
    </div>
  );
}

function SessionSource({ session }: { session: Session }) {
  const readings = session.samples.flatMap(({ bpm }) => bpm === null ? [] : [bpm]);
  return (
    <>
      <dl className="provenance-grid">
        <div><dt>場次識別碼</dt><dd>{session.id}</dd></div>
        <div><dt>來源</dt><dd>{session.source}</dd></div>
        <div><dt>開始時間</dt><dd>{displayTime(session.date)} {session.time}</dd></div>
        <div><dt>量測條件</dt><dd>{session.conditions}</dd></div>
        <div><dt>有效心率取樣</dt><dd>{readings.length} / {session.samples.length}</dd></div>
        <div><dt>心率覆蓋</dt><dd>{heartRateCoverageLabel(session)}</dd></div>
        <div><dt>實測心率範圍</dt><dd>{readings.length ? `${Math.min(...readings)}–${Math.max(...readings)} bpm` : '—'}</dd></div>
        <div><dt>心電／心輸出量</dt><dd>未提供（需相應設備）</dd></div>
      </dl>
      {session.samples.length > 0 && (
        <details className="records-disclosure">
          <summary>逐分鐘原始取樣 <span>{session.samples.length} 個時間點</span></summary>
          <div className="records-table-wrap">
            <table className="records-table">
              <thead><tr><th>時間</th><th>心率</th><th>血氧</th><th>踏頻</th><th>功率</th><th>阻力</th><th>METs</th></tr></thead>
              <tbody>
                {session.samples.map((sample) => (
                  <tr key={sample.minute} className={sample.bpm === null ? 'row-missing' : undefined}>
                    <th scope="row">{offset(sample.minute)}</th>
                    <td>{sample.bpm ?? '缺測'}</td><td>{sample.spo2 ?? '缺測'}</td><td>{sample.rpm ?? '—'}</td>
                    <td>{sample.watts ?? '—'}</td><td>{sample.resistance ?? '—'}</td><td>{sample.mets ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}

const clinicalShortcuts: { action: ClinicalAgentAction; label: string; tone?: 'guard' }[] = [
  { action: 'summary', label: '整理回診重點摘要' },
  { action: 'indicators', label: '指標解讀與共照建議' },
  { action: 'medications', label: '現行用藥與服藥關聯' },
  { action: 'alerts', label: '超上限與缺測場次' },
  { action: 'vitals', label: '血壓與血氧反應' },
  { action: 'strength', label: '重訓向心／離心' },
  { action: 'baselines', label: '前後測變化' },
  { action: 'versions', label: '版本與存證核對' },
  { action: 'prescription', label: '（邊界示範）調整處方', tone: 'guard' },
];

function baselineIntervalDays(fromIso: string, toIso: string) {
  const from = Date.parse(`${fromIso}T00:00:00Z`);
  const to = Date.parse(`${toIso}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to) || to < from) return null;
  return Math.round((to - from) / 86400000);
}

function BaselineRangeControls({
  baselines,
  beforeIdx,
  afterIdx,
  onChangeBefore,
  onChangeAfter,
}: {
  baselines: AuthorizedSnapshot['baselines'];
  beforeIdx: number;
  afterIdx: number;
  onChangeBefore: (idx: number) => void;
  onChangeAfter: (idx: number) => void;
}) {
  if (baselines.length < 2) return null;
  const before = baselines[beforeIdx];
  const after = baselines[afterIdx];
  const days = before && after ? baselineIntervalDays(before.date, after.date) : null;

  if (baselines.length === 2) {
    return (
      <div className="clinical-baseline-pickers">
        <span>{before.date}・{before.label}</span>
        <span>→</span>
        <span>{after.date}・{after.label}</span>
        {days !== null && <Badge tone="neutral">間隔 {days} 天</Badge>}
      </div>
    );
  }

  return (
    <div className="clinical-baseline-pickers">
      <label>
        <span>基準</span>
        <select
          className="compact-select"
          aria-label="選擇前測日期"
          value={beforeIdx}
          onChange={(event) => onChangeBefore(Number(event.target.value))}
        >
          {baselines.slice(0, -1).map((item, idx) => (
            <option key={item.date + idx} value={idx}>{item.date}・{item.label}</option>
          ))}
        </select>
      </label>
      <span>→</span>
      <label>
        <span>追蹤</span>
        <select
          className="compact-select"
          aria-label="選擇後測日期"
          value={afterIdx}
          onChange={(event) => onChangeAfter(Number(event.target.value))}
        >
          {baselines.map((item, idx) => (
            idx > beforeIdx ? (
              <option key={item.date + idx} value={idx}>{item.date}・{item.label}</option>
            ) : null
          ))}
        </select>
      </label>
      {days !== null && <Badge tone="neutral">間隔 {days} 天</Badge>}
    </div>
  );
}

function BaselinesCompareModal({
  snapshot,
  onClose,
}: {
  snapshot: AuthorizedSnapshot;
  onClose: () => void;
}) {
  const sortedBaselines = [...snapshot.baselines].sort((a, b) => a.date.localeCompare(b.date));
  const [beforeIdx, setBeforeIdx] = useState(0);
  const [afterIdx, setAfterIdx] = useState(Math.max(1, sortedBaselines.length - 1));
  const safeBeforeIdx = Math.min(beforeIdx, Math.max(0, sortedBaselines.length - 2));
  const safeAfterIdx = Math.min(Math.max(afterIdx, safeBeforeIdx + 1), Math.max(0, sortedBaselines.length - 1));
  const before = sortedBaselines[safeBeforeIdx];
  const after = sortedBaselines.length >= 2 ? sortedBaselines[safeAfterIdx] : undefined;

  function handleBeforeChange(nextBefore: number) {
    setBeforeIdx(nextBefore);
    if (safeAfterIdx <= nextBefore) setAfterIdx(nextBefore + 1);
  }

  return (
    <div
      className="session-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="session-modal session-modal--wide" role="dialog" aria-modal="true" aria-label="前後測對照（7 項）">
        <header className="session-modal__head">
          <div>
            <h3>前後測對照（7 項）</h3>
            <p className="muted">
              {snapshot.person.name}（{snapshot.person.id}）・{before && after ? `${before.source}・共 ${sortedBaselines.length} 筆` : '需兩次同項目實測（不補值）'}
            </p>
          </div>
          <button type="button" className="clinical-toggle" onClick={onClose} aria-label="關閉">
            <Icon name="close" size={16} />關閉
          </button>
        </header>
        <div className="session-modal__body">
          {before && after ? (
            <>
              <BaselineRangeControls
                baselines={sortedBaselines}
                beforeIdx={safeBeforeIdx}
                afterIdx={safeAfterIdx}
                onChangeBefore={handleBeforeChange}
                onChangeAfter={setAfterIdx}
              />
              <div className="compare-grid">
                <CompareBar label="握力（肌少指標）" before={before.gripKg} after={after.gripKg} unit="kg" max={35} />
                <CompareBar label="最大攝氧量 VO2max" before={before.vo2max} after={after.vo2max} unit="ml/kg/min" max={30} />
                <CompareBar label="30 秒坐站（下肢肌力）" before={before.sitToStand} after={after.sitToStand} unit="次" max={20} />
                <CompareBar label="骨骼肌重" before={before.muscleKg} after={after.muscleKg} unit="kg" max={30} />
                <CompareBar label="體脂率" before={before.bodyFatPct} after={after.bodyFatPct} unit="%" max={45} better="down" />
                <CompareBar label="體重" before={before.weightKg} after={after.weightKg} unit="kg" max={80} better="down" />
                <CompareBar label="安靜心率" before={before.restingBpm} after={after.restingBpm} unit="bpm" max={100} better="down" />
              </div>
            </>
          ) : (
            <div className="session-modal__callout">
              <p style={{ margin: 0 }}>尚無完整前後測紀錄（不補值）。</p>
            </div>
          )}
        </div>
        <footer className="session-modal__foot">
          <button type="button" className="button button--primary" onClick={onClose}>
            關閉
          </button>
        </footer>
      </div>
    </div>
  );
}

const topicModalButtonLabel: Record<ClinicalTopicKind, string> = {
  alerts: '異常與缺測明細',
  vitals: '血壓／血氧對照',
  strength: '重訓負荷對照',
};

type PendingAgentRequest = {
  action?: ClinicalAgentAction;
  message?: string;
  focus?: ClinicalFocusKey[];
  promptLabel?: string;
  nonce: number;
};

type AgentTurn = {
  id: string;
  promptLabel: string;
  result: ClinicalAgentResult;
  at: string;
};

function ClinicalAgentWorkflow({
  caseId,
  snapshot,
  medicationContext,
  snapshotKey,
  selectedFocus,
  pendingRequest,
  hasExternalModalOpen,
  onAccessLost,
  onInspectSession,
  onJumpToTimeline,
  onOpenLedger,
  onOpenReport,
  onHandoffReview,
  onRefreshWorkspace,
}: {
  caseId?: string;
  snapshot: AuthorizedSnapshot;
  medicationContext: MedicationContext;
  snapshotKey: string;
  selectedFocus: ClinicalFocusKey[];
  pendingRequest?: PendingAgentRequest | null;
  hasExternalModalOpen: boolean;
  onAccessLost: (error: unknown) => boolean;
  onInspectSession: (id: string) => void;
  onJumpToTimeline: (id: string) => void;
  onOpenLedger: () => void;
  onOpenReport: () => void;
  onHandoffReview: (sessionId: string, draft: string) => void;
  onRefreshWorkspace: () => void;
}) {
  const [brief, setBrief] = useState<ClinicalBrief | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [showPipeline, setShowPipeline] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [handoffModalOpen, setHandoffModalOpen] = useState(false);
  const [medicationModalOpen, setMedicationModalOpen] = useState(false);
  const [baselinesModalOpen, setBaselinesModalOpen] = useState(false);
  const [topicModal, setTopicModal] = useState<ClinicalTopicKind | null>(null);
  const briefFocus: ClinicalFocusKey[] = selectedFocus.includes('medications')
    ? selectedFocus
    : [...selectedFocus, 'medications'];
  const expectedSteps = 5;
  const [visibleSteps, setVisibleSteps] = useState(expectedSteps);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [error, setError] = useState('');
  const [history, setHistory] = useState<AgentTurn[]>([]);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const lastHandledNonce = useRef<number>(0);
  const focusParam = briefFocus.join(',');

  const activeTurn = history.find((item) => item.id === activeTurnId) ?? history[0] ?? null;
  const result = activeTurn?.result ?? null;

  useEffect(() => {
    setHistory([]);
    setActiveTurnId(null);
    setError('');
  }, [caseId, snapshot.person.id]);

  useEffect(() => {
    let active = true;
    const base = casePath('/api/clinical-brief', caseId);
    const sep = base.includes('?') ? '&' : '?';
    const url = `${base}${sep}focus=${encodeURIComponent(focusParam)}`;
    void request<ClinicalBrief>(url)
      .then((data) => {
        if (!active) return;
        setBrief(data);
        setVisibleSteps(data.steps.length);
      })
      .catch((problem) => {
        if (active && !onAccessLost(problem)) setError(problemText(problem));
      });
    return () => { active = false; };
  }, [caseId, snapshotKey, focusParam, onAccessLost]);

  useEffect(() => {
    if ((!drawerOpen && !handoffModalOpen && !medicationModalOpen && !baselinesModalOpen && !topicModal) || hasExternalModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (topicModal) setTopicModal(null);
        else if (baselinesModalOpen) setBaselinesModalOpen(false);
        else if (medicationModalOpen) setMedicationModalOpen(false);
        else if (handoffModalOpen) setHandoffModalOpen(false);
        else setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, handoffModalOpen, medicationModalOpen, baselinesModalOpen, topicModal, hasExternalModalOpen]);

  async function replayPreReview() {
    if (replaying) return;
    setShowPipeline(true);
    setReplaying(true);
    setError('');
    setVisibleSteps(0);
    try {
      const next = await post<ClinicalBrief>(casePath('/api/clinical-brief/run', caseId), { focus: briefFocus });
      setBrief(next);
      for (let step = 1; step <= next.steps.length; step++) {
        await new Promise((resolve) => setTimeout(resolve, 210));
        setVisibleSteps(step);
      }
      onRefreshWorkspace();
    } catch (problem) {
      if (!onAccessLost(problem)) setError(problemText(problem));
      setVisibleSteps(brief?.steps.length ?? expectedSteps);
    } finally {
      setReplaying(false);
    }
  }

  const runQuery = useCallback(async (payload: { action?: ClinicalAgentAction; message?: string; focus?: ClinicalFocusKey[]; promptLabel?: string }) => {
    if (busyRef.current) return;
    const label = payload.promptLabel
      ?? payload.message
      ?? clinicalShortcuts.find((s) => s.action === payload.action)?.label
      ?? '臨床查核';
    const effectiveFocus = payload.focus && payload.focus.length > 0
      ? payload.focus
      : (selectedFocus.length > 0 ? selectedFocus : [...CLINICAL_FOCUS_KEYS]);
    busyRef.current = true;
    setBusy(true);
    setBusyLabel(label);
    setError('');
    try {
      const reply = await post<ClinicalAgentResult>(
        casePath('/api/clinical-agent', caseId),
        {
          action: payload.action,
          message: payload.message,
          focus: effectiveFocus,
        },
      );
      const turn: AgentTurn = {
        id: `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        promptLabel: label,
        result: reply,
        at: new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }),
      };
      setHistory((prev) => [turn, ...prev].slice(0, 8));
      setActiveTurnId(turn.id);
      onRefreshWorkspace();
    } catch (problem) {
      if (!onAccessLost(problem)) setError(problemText(problem));
    } finally {
      busyRef.current = false;
      setBusy(false);
      setBusyLabel('');
    }
  }, [caseId, onAccessLost, onRefreshWorkspace, selectedFocus]);

  useEffect(() => {
    if (!pendingRequest || pendingRequest.nonce === lastHandledNonce.current) return;
    lastHandledNonce.current = pendingRequest.nonce;
    setDrawerOpen(true);
    void runQuery({
      action: pendingRequest.action,
      message: pendingRequest.message,
      focus: pendingRequest.focus,
      promptLabel: pendingRequest.promptLabel,
    });
  }, [pendingRequest, runQuery]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = query.trim();
    if (!cleaned) return;
    void runQuery({ message: cleaned, promptLabel: cleaned });
    setQuery('');
  }

  function handleRunFollowUp(option: AgentFollowUpOption) {
    void runQuery({
      action: option.action,
      message: option.message,
      promptLabel: option.label,
    });
  }

  function follow() {
    if (!result?.follow) return;
    if (result.follow.target === 'report') {
      setDrawerOpen(false);
      onOpenReport();
    } else if (result.follow.target === 'ledger') {
      setDrawerOpen(false);
      onOpenLedger();
    } else if (result.follow.target === 'session' && result.follow.sessionId) {
      setDrawerOpen(false);
      onInspectSession(result.follow.sessionId);
    }
  }

  const warnStepCount = brief ? brief.steps.filter((s) => s.status === 'warn').length : 0;

  return (
    <>
      <section className="card clinical-agent" aria-label="專業資料 Agent 主動預審工作流">
        <div className="section-header">
          <CardTitle
            title="回診預審"
            detail={brief ? brief.trigger : `執行 ${expectedSteps} 項檢核中…`}
            icon="agent"
          />
          <div className="clinical-agent__head-actions">
            <button
              type="button"
              className={showPipeline ? 'clinical-toggle clinical-toggle--active' : 'clinical-toggle'}
              aria-expanded={showPipeline}
              onClick={() => setShowPipeline((prev) => !prev)}
            >
              {showPipeline ? '收合軌跡' : `檢核軌跡（${brief?.steps.length ?? expectedSteps}${warnStepCount ? `・${warnStepCount} 留意` : ''}）`}
            </button>
            <button type="button" className="clinical-toggle" disabled={replaying} onClick={() => void replayPreReview()}>
              <Icon name="reset" size={14} />{replaying ? '檢核中…' : '重新預審'}
            </button>
            <button type="button" className="button button--primary" onClick={() => setDrawerOpen(true)}>
              <Icon name="chat" size={16} />醫療 AI Agent
            </button>
            <button type="button" className="button button--outline" onClick={onOpenReport}>
              <Icon name="file" size={16} />回診報表
            </button>
          </div>
        </div>

        {brief && (
          <>
            {showPipeline && (
              <ol className="agent-pipeline" aria-label="Agent 受控工具執行鏈">
                {brief.steps.map((step, index) => {
                  const done = index < visibleSteps;
                  const running = replaying && index === visibleSteps;
                  return (
                    <li
                      key={step.id}
                      className={`agent-step ${done ? `agent-step--${step.status}` : running ? 'agent-step--running' : 'agent-step--pending'}`}
                    >
                      <div className="agent-step__head">
                        <strong>{step.label}</strong>
                        <Badge tone={!done ? 'neutral' : step.status === 'warn' ? 'amber' : 'teal'}>
                          {running ? '執行中' : !done ? '待執行' : step.status === 'warn' ? '需關注' : '通過'}
                        </Badge>
                      </div>
                      <code>{step.tool}()</code>
                      <p>{done ? step.detail : '等候前一步驟完成…'}</p>
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="agent-handoff-grid">
              <div className="agent-box">
                <div className="agent-box__head">
                  <strong>回診重點</strong>
                  <Badge tone="neutral">僅依實測</Badge>
                </div>
                <ul className="agent-highlights">
                  {brief.highlights.map((item) => (
                    <li key={item.id} className={`agent-highlight agent-highlight--${item.tone}`}>
                      <div>
                        <strong>{item.title}</strong>
                        <p>{item.detail}</p>
                      </div>
                      {item.sessionId && (
                        <button type="button" className="text-button" onClick={() => onInspectSession(item.sessionId!)}>
                          查看場次
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="agent-box agent-box--handoff">
                <div className="agent-box__head">
                  <strong>醫師具名覆核</strong>
                  <Badge tone={brief.handoff.pendingReview ? 'amber' : 'teal'}>
                    {brief.handoff.pendingReview ? '待覆核' : '已覆核'}
                  </Badge>
                </div>
                <p className="agent-handoff__summary">{brief.handoff.summary}</p>
                <blockquote className="agent-draft-box">
                  <small>預擬覆核草稿（須由醫師確認修改）：</small>
                  <p>{brief.handoff.draftNote}</p>
                </blockquote>
                <div className="agent-handoff__actions">
                  {brief.handoff.versionId ? (
                    <button
                      type="button"
                      className="button button--primary"
                      onClick={() => onHandoffReview(brief.handoff.versionSessionId, brief.handoff.draftNote)}
                    >
                      前往具名覆核<Icon name="arrow" size={16} />
                    </button>
                  ) : (
                    <button type="button" className="button button--outline" onClick={onOpenLedger}>
                      來源與版本<Icon name="arrow" size={16} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </>
        )}

        {error && !drawerOpen && <p className="form-error" role="alert">{error}</p>}
      </section>

      {!drawerOpen && (
        <button
          type="button"
          className="clinical-drawer-tab"
          onClick={() => setDrawerOpen(true)}
          aria-label="展開右側醫療 AI Agent 抽屜"
        >
          <Icon name="agent" size={16} />
          <span>醫療 Agent</span>
          {warnStepCount > 0 && <em className="clinical-drawer-tab__dot" aria-label="有待留意項目" />}
        </button>
      )}

      <div
        className={drawerOpen ? 'clinical-drawer-backdrop clinical-drawer-backdrop--open' : 'clinical-drawer-backdrop'}
        role="presentation"
        aria-hidden={!drawerOpen}
        onClick={(event) => {
          if (event.target === event.currentTarget) setDrawerOpen(false);
        }}
      >
        <aside
          className={drawerOpen ? 'clinical-drawer clinical-drawer--open' : 'clinical-drawer'}
          role="dialog"
          aria-modal={drawerOpen}
          aria-label="受控醫療 AI Agent 即時追問與共照溝通建議"
        >
          <header className="clinical-drawer__head">
            <div>
              <div className="clinical-drawer__title-row">
                <h3>醫療 AI Agent</h3>
                <Badge tone="teal">受控護欄</Badge>
              </div>
              <small>跨指標判讀、證據溯源與跨角色共照溝通建議</small>
            </div>
            <button type="button" className="clinical-toggle" onClick={() => setDrawerOpen(false)} aria-label="關閉醫療 AI Agent">
              <Icon name="close" size={16} />收起
            </button>
          </header>

          <div className="clinical-drawer__body">
            <ClinicalAgentPolicyBar
              personName={snapshot.person.name}
              caseId={snapshot.person.id}
              authorizedMedications={medicationContext.medicationsAuthorized}
            />

            <div className="clinical-agent__chips" aria-label="醫療 Agent 快捷任務">
              {clinicalShortcuts.map((item) => (
                <button
                  key={item.action}
                  type="button"
                  disabled={busy}
                  className={item.tone === 'guard'
                    ? 'clinical-chip clinical-chip--guard'
                    : result?.action === item.action ? 'clinical-chip clinical-chip--active' : 'clinical-chip'}
                  onClick={() => void runQuery({ action: item.action, promptLabel: item.label })}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <form className="clinical-agent__form" onSubmit={submit}>
              <input
                aria-label="輸入臨床問題或指令給醫療 AI Agent"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                maxLength={240}
                placeholder="問 Agent（例：這週有漏服降壓藥嗎？怎麼跟家屬說明？）"
              />
              <button type="submit" className="button button--primary" disabled={busy || !query.trim()}>
                {busy ? '推演中…' : '送出'}
              </button>
            </form>

            {busy && (
              <div className="agent-thinking" role="status" aria-live="polite">
                <span className="agent-live-dot" aria-hidden="true" />
                <span>正在整理實測紀錄與臨床重點（{busyLabel}）…</span>
              </div>
            )}

            {error && <p className="form-error" role="alert">{error}</p>}

            {history.length > 1 && (
              <div className="agent-history" aria-label="本次對話查核紀錄">
                <div className="agent-history__head">
                  <small>本次查核紀錄（{history.length} 輪）</small>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setHistory([]);
                      setActiveTurnId(null);
                    }}
                  >
                    全部清除
                  </button>
                </div>
                <div className="agent-history__list">
                  {history.map((turn) => (
                    <button
                      key={turn.id}
                      type="button"
                      className={turn.id === activeTurn?.id ? 'agent-history__item agent-history__item--active' : 'agent-history__item'}
                      onClick={() => setActiveTurnId(turn.id)}
                    >
                      <span>{turn.promptLabel}</span>
                      <time>{turn.at}</time>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {result ? (
              <div className={result.blocked ? 'clinical-agent__result clinical-agent__result--blocked' : 'clinical-agent__result'} role="region" aria-live="polite">
                <div className="clinical-agent__result-head">
                  <div>
                    <small className="agent-result-prompt">任務：{activeTurn?.promptLabel}</small>
                    <strong>{result.title}</strong>
                  </div>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setHistory([]);
                      setActiveTurnId(null);
                    }}
                  >
                    清除
                  </button>
                </div>

                {!result.blocked && (result.viewpoint || result.indicatorReport) ? (
                  <div className="agent-result-split">
                    <div className="agent-result-split__left">
                      <p className="clinical-agent__summary">{result.summary}</p>
                      <ul className="clinical-agent__list">
                        {result.bullets.map((line, index) => <li key={index}>{line}</li>)}
                      </ul>
                      {result.viewpoint && (
                        <ClinicalAgentViewpointCard
                          viewpoint={result.viewpoint}
                          snapshot={snapshot}
                          onInspectSession={(sid) => {
                            setDrawerOpen(false);
                            onInspectSession(sid);
                          }}
                        />
                      )}
                    </div>
                    <div className="agent-result-split__right">
                      <ClinicalAgentCommunicationPanel
                        key={activeTurn?.id ?? result.action}
                        result={result}
                        snapshot={snapshot}
                      />
                      <ClinicalAgentFollowUps
                        result={result}
                        snapshot={snapshot}
                        medicationContext={result.medicationContext ?? medicationContext}
                        busy={busy}
                        onRunFollowUp={handleRunFollowUp}
                      />
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="clinical-agent__summary">{result.summary}</p>
                    <ul className="clinical-agent__list">
                      {result.bullets.map((line, index) => <li key={index}>{line}</li>)}
                    </ul>
                    <ClinicalAgentFollowUps
                      result={result}
                      snapshot={snapshot}
                      medicationContext={result.medicationContext ?? medicationContext}
                      busy={busy}
                      onRunFollowUp={handleRunFollowUp}
                    />
                  </>
                )}

                <div className="clinical-agent__foot">
                  <small>{result.disclaimer}</small>
                  <div className="clinical-agent__foot-actions">
                    {!result.blocked && result.action === 'indicators' && (result.viewpoint || result.indicatorReport) && (
                      <button
                        type="button"
                        className="button button--primary"
                        onClick={() => setHandoffModalOpen(true)}
                      >
                        共照交接單預覽
                      </button>
                    )}
                    {!result.blocked && result.action === 'medications' && (
                      <button
                        type="button"
                        className="button button--primary"
                        onClick={() => setMedicationModalOpen(true)}
                      >
                        完整用藥關聯
                      </button>
                    )}
                    {!result.blocked && result.action === 'baselines' && (
                      <button
                        type="button"
                        className="button button--primary"
                        onClick={() => setBaselinesModalOpen(true)}
                      >
                        前後測對照
                      </button>
                    )}
                    {!result.blocked && (result.action === 'alerts' || result.action === 'vitals' || result.action === 'strength') && (
                      <button
                        type="button"
                        className="button button--primary"
                        onClick={() => setTopicModal(result.action as ClinicalTopicKind)}
                      >
                        {topicModalButtonLabel[result.action as ClinicalTopicKind]}
                      </button>
                    )}
                    {result.follow
                      && result.action !== 'medications'
                      && result.action !== 'baselines'
                      && result.action !== 'alerts'
                      && result.action !== 'vitals'
                      && result.action !== 'strength' && (
                      <button type="button" className="button button--outline" onClick={follow}>
                        {result.follow.label}<Icon name="arrow" size={15} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="clinical-drawer__empty">
                <p>我是受控醫療 AI Agent，能協助您：</p>
                <ul>
                  <li><strong>跨維度整合判讀</strong>：把指標趨勢、服藥紀錄與異常場次串聯成可溯源依據</li>
                  <li><strong>跨角色共照溝通建議</strong>：一鍵整理「給長輩／給家屬／給運動教練」三種溝通重點並自動套用隱私分級</li>
                  <li><strong>嚴守安全邊界</strong>：缺測不補值，主動攔截處方調整與診斷請求，留由醫師決定</li>
                </ul>
              </div>
            )}
          </div>
        </aside>
      </div>

      {handoffModalOpen && result && (
        <HandoffPreviewModal
          result={result}
          snapshot={snapshot}
          onClose={() => setHandoffModalOpen(false)}
          onOpenReport={() => {
            setHandoffModalOpen(false);
            setDrawerOpen(false);
            onOpenReport();
          }}
        />
      )}

      {medicationModalOpen && (
        <div
          className="session-modal-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) setMedicationModalOpen(false);
          }}
        >
          <div className="session-modal session-modal--wide" role="dialog" aria-modal="true" aria-label="現行用藥與交叉關聯">
            <header className="session-modal__head">
              <div>
                <h3>現行用藥與交叉關聯</h3>
                <p className="muted">
                  {snapshot.person.name}（{snapshot.person.id}）・近 {medicationContext.adherence.windowDays} 日
                </p>
              </div>
              <button type="button" className="clinical-toggle" onClick={() => setMedicationModalOpen(false)} aria-label="關閉">
                <Icon name="close" size={16} />關閉
              </button>
            </header>
            <div className="session-modal__body">
              <MedicationPanel
                context={result?.medicationContext ?? medicationContext}
                onSelectSession={(sid) => {
                  setMedicationModalOpen(false);
                  onInspectSession(sid);
                }}
              />
            </div>
            <footer className="session-modal__foot">
              <button type="button" className="button button--primary" onClick={() => setMedicationModalOpen(false)}>
                關閉
              </button>
            </footer>
          </div>
        </div>
      )}

      {baselinesModalOpen && (
        <BaselinesCompareModal
          snapshot={snapshot}
          onClose={() => setBaselinesModalOpen(false)}
        />
      )}

      {topicModal && (
        <ClinicalTopicModal
          topic={topicModal}
          snapshot={snapshot}
          crossChecks={medicationContext.crossChecks}
          initialSessionId={result?.follow?.sessionId}
          onClose={() => setTopicModal(null)}
          onJumpToTimeline={(sid) => {
            setTopicModal(null);
            setDrawerOpen(false);
            onJumpToTimeline(sid);
          }}
        />
      )}
    </>
  );
}

type DateRangePreset = 'all' | '7d' | '14d' | 'custom';

function shiftIsoDate(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function MedicalClinical({ snapshot, caseId, sessionId, link, onSelect, onOpenMedications, onOpenLedger, onOpenReport, onHandoffReview, onRefreshWorkspace, onAccessLost }: {
  snapshot: AuthorizedSnapshot;
  caseId?: string;
  sessionId: string;
  link?: Link;
  onSelect: (id: string) => void;
  onOpenMedications: () => void;
  onOpenLedger: () => void;
  onOpenReport: () => void;
  onHandoffReview: (sessionId: string, draft: string) => void;
  onRefreshWorkspace: () => void;
  onAccessLost: (error: unknown) => boolean;
}) {
  const [showAllLanes, setShowAllLanes] = useState(false);
  const INDICATOR_ONLY_KEYS: readonly ClinicalIndicatorKey[] = ['sarcopenia', 'metabolic', 'cardiac_resting_hr'];
  const [selectedFocus, setSelectedFocus] = useState<ClinicalFocusKey[]>([...INDICATOR_ONLY_KEYS]);
  const [pendingAgentRequest, setPendingAgentRequest] = useState<PendingAgentRequest | null>(null);
  const [inspectSessionId, setInspectSessionId] = useState<string | null>(null);
  const timelineRef = useRef<HTMLElement | null>(null);
  const allOrdered = latestFirst(snapshot.sessions).reverse();
  const minDate = allOrdered[0]?.date ?? '';
  const maxDate = allOrdered.at(-1)?.date ?? '';
  const [rangePreset, setRangePreset] = useState<DateRangePreset>('all');
  const [fromDate, setFromDate] = useState(minDate);
  const [toDate, setToDate] = useState(maxDate);
  const [beforeIdx, setBeforeIdx] = useState(0);
  const [afterIdx, setAfterIdx] = useState(Math.max(0, snapshot.baselines.length - 1));

  const hasExerciseSummary = link
    ? link.scopes.includes('exercise-summary')
    : (snapshot.sessions.length > 0 || snapshot.plan !== null);

  if (!hasExerciseSummary) {
    return (
      <section className="card empty-state" role="status">
        <h2>目前授權範圍未包含運動摘要</h2>
        <p>目前授權範圍未包含運動摘要，請向長輩確認授權設定。若具備版本查驗授權，仍可前往「來源與版本」檢視版本鏈與具名覆核。</p>
        <div className="section-actions">
          <button className="button button--outline" type="button" onClick={onOpenLedger}>前往來源與版本</button>
        </div>
      </section>
    );
  }

  if (allOrdered.length === 0) {
    return (
      <section className="card empty-state" role="status">
        <h2>資料庫目前尚無運動紀錄</h2>
        <p>目前資料庫尚無可供檢視的運動場次紀錄（系統不自動補值）。</p>
      </section>
    );
  }

  const effectiveFrom = rangePreset === 'all'
    ? minDate
    : rangePreset === '7d'
      ? shiftIsoDate(maxDate, -6)
      : rangePreset === '14d'
        ? shiftIsoDate(maxDate, -13)
        : fromDate || minDate;
  const effectiveTo = rangePreset === 'custom' ? (toDate || maxDate) : maxDate;

  const isInvalidRange = rangePreset === 'custom' && Boolean(fromDate) && Boolean(toDate) && fromDate > toDate;
  const filtered = isInvalidRange
    ? []
    : allOrdered.filter((item) => (!effectiveFrom || item.date >= effectiveFrom) && (!effectiveTo || item.date <= effectiveTo));
  const isEmptyFiltered = !isInvalidRange && filtered.length === 0;
  const ordered = filtered;
  const plan = snapshot.plan;
  const selected = ordered.find((item) => item.id === sessionId) ?? ordered.at(-1) ?? null;
  const selectedIndex = selected ? ordered.findIndex((item) => item.id === selected.id) : -1;
  const fullPeriod = planSummary(allOrdered, plan);
  const scopeSelection = selectPlanScopeSessions(allOrdered, plan);
  const statSessions = rangePreset === 'all' ? scopeSelection.sessions : ordered;
  const stats = summarizeSessionStats(statSessions, plan);
  const avgMetsAll = stats.avgMets !== null ? stats.avgMets.toFixed(1) : '—';
  const scopeBadgeText = rangePreset === 'all'
    ? (scopeSelection.scope === 'plan' && plan && fullPeriod.end
      ? `本期計畫 ${compactDate(plan.startDate)}–${compactDate(fullPeriod.end)}・${stats.count} 場`
      : `全紀錄（尚無本期計畫場次）・${stats.count} 場`)
    : `篩選區間 ${compactDate(effectiveFrom)}–${compactDate(effectiveTo)}・${stats.count} 場`;
  const sortedBaselines = [...snapshot.baselines].sort((a, b) => a.date.localeCompare(b.date));
  const safeBeforeIdx = Math.min(beforeIdx, Math.max(0, sortedBaselines.length - 2));
  const safeAfterIdx = Math.min(Math.max(afterIdx, safeBeforeIdx + 1), Math.max(0, sortedBaselines.length - 1));
  const before = sortedBaselines[safeBeforeIdx];
  const after = sortedBaselines.length >= 2 ? sortedBaselines[safeAfterIdx] : undefined;
  const lanes = showAllLanes
    ? (['bpm', 'spo2', 'watts', 'mets', 'rpm', 'resistance'] as const)
    : (['bpm', 'spo2', 'watts', 'mets'] as const);

  function pickPreset(next: DateRangePreset) {
    setRangePreset(next);
    if (next === 'all') {
      setFromDate(minDate);
      setToDate(maxDate);
    } else if (next === '7d') {
      setFromDate(shiftIsoDate(maxDate, -6));
      setToDate(maxDate);
    } else if (next === '14d') {
      setFromDate(shiftIsoDate(maxDate, -13));
      setToDate(maxDate);
    }
  }

  function toggleFocus(key: ClinicalFocusKey) {
    setSelectedFocus((current) => {
      if (current.includes(key)) {
        return current.length > 1 ? current.filter((item) => item !== key) : current;
      }
      return INDICATOR_ONLY_KEYS.filter((item) => item === key || current.includes(item));
    });
  }

  function askAgentAboutIndicator(card: ClinicalIndicatorCard) {
    setPendingAgentRequest({
      action: 'indicators',
      focus: [card.key, 'medications'],
      promptLabel: `解讀「${card.title}」與共照建議`,
      nonce: Date.now(),
    });
  }

  const medicationContext = buildMedicationContext(snapshot);
  const indicatorReport = buildClinicalIndicatorReport(snapshot, { focus: selectedFocus, medicationContext });
  const inspectedSession = inspectSessionId
    ? snapshot.sessions.find((item) => item.id === inspectSessionId) ?? null
    : null;

  function openSessionModal(targetId: string) {
    onSelect(targetId);
    setInspectSessionId(targetId);
  }

  function jumpToTimeline(targetId: string) {
    onSelect(targetId);
    timelineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <div className="dashboard-stack">
      <p className="case-banner">
        {snapshot.person.name}・{snapshot.person.id}・{snapshot.person.age} 歲・{snapshot.person.heightCm} cm・{snapshot.person.condition}
        {selected ? `・檢視場次 ${displayTime(selected.date)} ${selected.time}（${selected.id}）` : ''}
      </p>

      <ClinicalAgentWorkflow
        caseId={caseId}
        snapshot={snapshot}
        medicationContext={medicationContext}
        snapshotKey={`${snapshot.person.id}-${snapshot.sessions.length}-${snapshot.versions.length}-${snapshot.reviews?.length ?? 0}-${snapshot.medicationLogs?.length ?? 0}`}
        selectedFocus={selectedFocus}
        pendingRequest={pendingAgentRequest}
        hasExternalModalOpen={Boolean(inspectSessionId)}
        onAccessLost={onAccessLost}
        onInspectSession={openSessionModal}
        onJumpToTimeline={jumpToTimeline}
        onOpenLedger={onOpenLedger}
        onOpenReport={onOpenReport}
        onHandoffReview={onHandoffReview}
        onRefreshWorkspace={onRefreshWorkspace}
      />

      <ClinicalIndicatorsCard
        report={indicatorReport}
        audience="medical"
        mode="overview"
        selectedFocus={selectedFocus}
        onToggleFocus={toggleFocus}
        onSelectSession={openSessionModal}
        onAskAgent={askAgentAboutIndicator}
        medicationBadge={
          !medicationContext.medicationsAuthorized
            ? { label: '用藥資料未授權', warn: false, onClick: onOpenMedications }
            : medicationContext.activeMedications.length === 0
              ? { label: '無慢性病用藥', warn: false, onClick: onOpenMedications }
              : {
                  label: [
                    medicationContext.logsAuthorized && medicationContext.adherence.adherenceRatePct !== null
                      ? `用藥遵從 ${medicationContext.adherence.adherenceRatePct}%`
                      : `${medicationContext.activeMedications.length} 項用藥`,
                    medicationContext.crossChecks.length > 0
                      ? `${medicationContext.crossChecks.length} 項提醒`
                      : null,
                  ].filter(Boolean).join('・'),
                  warn: medicationContext.crossChecks.length > 0 || medicationContext.adherence.missedDoses > 0,
                  onClick: onOpenMedications,
                }
        }
      />

      <section ref={timelineRef} className="card clinical-toolbar" aria-label="檢視期間與場次篩選">
        <div className="clinical-toolbar__group">
          <span className="clinical-toolbar__label">分析期間</span>
          <div className="clinical-toolbar__presets" role="group" aria-label="快速期間篩選">
            <button type="button" className={rangePreset === 'all' ? 'clinical-chip clinical-chip--active' : 'clinical-chip'} onClick={() => pickPreset('all')}>
              全部（{allOrdered.length} 場）
            </button>
            <button type="button" className={rangePreset === '7d' ? 'clinical-chip clinical-chip--active' : 'clinical-chip'} onClick={() => pickPreset('7d')}>
              近 7 天
            </button>
            <button type="button" className={rangePreset === '14d' ? 'clinical-chip clinical-chip--active' : 'clinical-chip'} onClick={() => pickPreset('14d')}>
              近 14 天
            </button>
          </div>
          <div className="clinical-toolbar__dates">
            <input
              type="date"
              aria-label="起始日期"
              aria-invalid={isInvalidRange}
              min={minDate}
              max={maxDate}
              value={effectiveFrom}
              onChange={(event) => { setRangePreset('custom'); setFromDate(event.target.value); }}
            />
            <span>至</span>
            <input
              type="date"
              aria-label="結束日期"
              aria-invalid={isInvalidRange}
              min={minDate}
              max={maxDate}
              value={effectiveTo}
              onChange={(event) => { setRangePreset('custom'); setToDate(event.target.value); }}
            />
          </div>
          {isInvalidRange && <small className="clinical-toolbar__hint clinical-toolbar__hint--error" role="alert">起始日期不可晚於結束日期</small>}
        </div>

        <div className="clinical-toolbar__group clinical-toolbar__session">
          <span className="clinical-toolbar__label">聚焦場次</span>
          <div className="clinical-toolbar__stepper">
            <button
              type="button"
              className="clinical-toggle"
              disabled={!selected || selectedIndex <= 0}
              aria-label="上一場次"
              onClick={() => { if (selectedIndex > 0) onSelect(ordered[selectedIndex - 1].id); }}
            >
              ◀ 上一場
            </button>
            <select
              className="compact-select"
              value={selected?.id ?? ''}
              disabled={!selected}
              onChange={(event) => onSelect(event.target.value)}
              aria-label="選擇聚焦場次"
            >
              {ordered.length > 0 ? [...ordered].reverse().map((item) => (
                <option key={item.id} value={item.id}>
                  {compactDate(item.date)}（{weekday(item.date)}）{equipmentInfo[item.equipment].label}・{item.id}
                </option>
              )) : <option value="">無符合區間場次</option>}
            </select>
            <button
              type="button"
              className="clinical-toggle"
              disabled={!selected || selectedIndex < 0 || selectedIndex >= ordered.length - 1}
              aria-label="下一場次"
              onClick={() => { if (selectedIndex >= 0 && selectedIndex < ordered.length - 1) onSelect(ordered[selectedIndex + 1].id); }}
            >
              下一場 ▶
            </button>
          </div>
        </div>
      </section>

      {isInvalidRange ? (
        <section className="card clinical-range-callout" role="alert">
          <h3>自訂日期區間有誤</h3>
          <p>起始日期（{fromDate}）不可晚於結束日期（{toDate}），請重新選擇或重設區間。</p>
          <button type="button" className="button button--outline" onClick={() => pickPreset('all')}>重設為全部</button>
        </section>
      ) : isEmptyFiltered || !selected ? (
        <section className="card clinical-range-callout" role="status">
          <h3>此區間無運動場次紀錄</h3>
          <p>{effectiveFrom} ～ {effectiveTo} 期間資料庫無運動場次紀錄（資料庫共有 {allOrdered.length} 場紀錄，不自動回退或補值）。</p>
          <button type="button" className="button button--outline" onClick={() => pickPreset('all')}>切回全部紀錄</button>
        </section>
      ) : (
        <>
          <section className="card plan-card">
            <div className="section-header">
              <CardTitle
                title="運動遵從與強度"
                detail={plan ? plan.note : undefined}
                icon="medical"
              />
              <div className="clinical-ind__head-badges">
                <Badge tone={rangePreset === 'all' ? 'teal' : 'amber'}>{scopeBadgeText}</Badge>
                <Badge tone="neutral">不開立或調整處方</Badge>
              </div>
            </div>
            {plan && fullPeriod.end ? <>
              <p className="muted">
                {rangePreset === 'all'
                  ? `本期 ${displayTime(plan.startDate)} – ${displayTime(fullPeriod.end)}（${fullPeriod.weeks} 週），每週 ${plan.weeklySessions} 場${scopeSelection.prePlanCount > 0 ? `；資料庫另含計畫前 ${scopeSelection.prePlanCount} 場歷史紀錄` : ''}。`
                  : `目前篩選區間 ${effectiveFrom} – ${effectiveTo}（共 ${stats.count} 場，累計 ${stats.totalMinutes} 分鐘）；本期計畫次數完成率另行獨立標示。`}
              </p>
              <dl className="stat-grid">
                <div className="stat"><dt>核定安排</dt><dd>{plan.weeklySessions}<small>次/週・{plan.minutesPerSession} 分</small></dd></div>
                <div className="stat"><dt>本期次數完成率</dt><dd>{fullPeriod.percent === null ? '—' : <><CountUp value={fullPeriod.percent} /><small>%（本期計畫 {fullPeriod.sessions.length}/{fullPeriod.targetSessions} 場）</small></>}</dd></div>
                <div className="stat"><dt>累計運動時間</dt><dd>{stats.totalMinutes}<small>分鐘</small></dd></div>
                <div className="stat"><dt><Term explain="依每分鐘 METs 計算，落在醫療團隊安排範圍內的時間比例。">目標強度比例</Term></dt><dd><CountUp value={stats.targetZonePercent} /><small>%</small></dd></div>
                <div className="stat"><dt><Term explain="區間內各場次平均運動強度估計值。">平均強度</Term></dt><dd>{avgMetsAll}<small>METs</small></dd></div>
                <div className="stat"><dt><Term explain="設備實際記錄的累積作功總量（千焦耳）。">累計作功</Term></dt><dd>{stats.totalWorkKj}<small>kJ</small></dd></div>
                <div className="stat stat--warn"><dt>超過心率上限</dt><dd>{stats.overReadings}<small>筆（{stats.overSessionCount} 場）</small></dd></div>
                <div className="stat"><dt>心率缺測場次</dt><dd>{stats.gapSessionCount}<small>場・{stats.totalGapMinutes} 分</small></dd></div>
              </dl>
              <div className="clinical-zone-wrap">
                <ZoneBar zones={stats.zones} low={plan.metsLow} high={plan.metsHigh} />
              </div>
            </> : <p className="muted">{plan ? '本期尚無運動紀錄。' : '尚未設定運動計畫。'}</p>}
          </section>

          {plan && ordered.length > fullPeriod.sessions.length && rangePreset === 'all' && (
            <p className="muted">以下趨勢與明細包含計畫前的 {ordered.length - fullPeriod.sessions.length} 場紀錄。</p>
          )}
          <div className="trend-grid">
            <ClinicalBpChart sessions={ordered} selectedId={selected.id} onSelect={onSelect} />
            <ClinicalHrChart sessions={ordered} ceiling={plan?.bpmCeiling} selectedId={selected.id} onSelect={onSelect} />
          </div>

          <div className="dashboard-grid dashboard-grid--medical">
            <section className="card">
              <div className="section-header">
                <CardTitle title="場次逐分鐘生理紀錄" detail={`${compactDate(selected.date)}（${weekday(selected.date)}）${selected.time}・${equipmentInfo[selected.equipment].label}・${selected.source || '來源未提供'}`} icon="pulse" />
                <div className="clinical-session-controls">
                  <button type="button" className="clinical-toggle" aria-pressed={showAllLanes} onClick={() => setShowAllLanes((prev) => !prev)}>
                    {showAllLanes ? '精簡 4 軌' : '踏頻／阻力'}
                  </button>
                </div>
              </div>
              <div className="clinical-session-meta">
                <Badge tone="neutral">{selected.durationMinutes} / {selected.targetMinutes} 分</Badge>
                <Badge tone="neutral">平均 {selected.avgMets} METs</Badge>
                <Badge tone="neutral">作功 {selected.workKj} kJ</Badge>
                <Badge tone={selected.rpe >= 7 ? 'amber' : 'neutral'}>RPE {selected.rpe}/10</Badge>
                <Badge tone={selected.gap ? 'amber' : 'teal'}>{heartRateCoverageLabel(selected)}</Badge>
                {selected.stoppedEarly && <Badge tone="red">提前中止</Badge>}
              </div>
              <MetricLanes session={selected} lanes={[...lanes]} ceiling={plan?.bpmCeiling} laneHeight={62} />
              {selected.strength.length > 0 && (
                <div className="clinical-strength">
                  <h3>數位重訓向心／離心紀錄</h3>
                  <div className="table-wrap">
                    <table className="sessions-table">
                      <thead><tr><th>動作</th><th>組×次</th><th>向心（推出）</th><th>離心（收回）</th><th>離心／向心比</th></tr></thead>
                      <tbody>
                        {selected.strength.map((item) => (
                          <tr key={item.exercise}>
                            <th scope="row">{item.exercise}</th>
                            <td>{item.sets} × {item.reps}</td>
                            <td><span className="kg-bar"><i style={{ width: `${item.concentricKg * 3}px` }} />{item.concentricKg} kg</span></td>
                            <td><span className="kg-bar kg-bar--ecc"><i style={{ width: `${item.eccentricKg * 3}px` }} />{item.eccentricKg} kg</span></td>
                            <td>{(item.eccentricKg / Math.max(0.1, item.concentricKg)).toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              <SessionSource session={selected} />
              <div className="section-actions">
                <button className="button button--outline" type="button" onClick={onOpenLedger}>來源與版本</button>
                <button className="button button--outline" type="button" onClick={onOpenReport}>回診報表</button>
              </div>
            </section>

            <div className="dashboard-column">
              <section className="card">
                <CardTitle title="安全事件" detail={snapshot.alerts.length ? `共 ${snapshot.alerts.length} 筆` : '無異常觸發'} icon="stop" />
                {snapshot.alerts.length ? (
                  <ul className="attention-list">
                    {snapshot.alerts.map((alert) => (
                      <li key={alert.id} className={`attention-list__item attention-list__item--${alert.level === 'stop' ? 'red' : 'amber'}`}>
                        <strong>{compactDate(alert.time.slice(0, 10))} {alert.title}</strong><p>{alert.detail}</p><small>{alert.resolution}</small>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">本個案目前無安全停止或異常警示紀錄。</p>
                )}
              </section>
              <section className="card">
                <CardTitle title="資料品質" detail="進件檢查結果" icon="shield" />
                {snapshot.intake.length ? (
                  <ul className="quality-list">
                    {snapshot.intake.map((item) => (
                      <li key={item.id}><Badge tone={item.check === 'complete' ? 'teal' : item.check === 'unknown-source' ? 'red' : 'amber'}>{qualityLabels[item.check]}</Badge><span>{item.sessionId ?? '未對應場次'}・{item.handling}</span></li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">本個案尚無進件品質稽核紀錄。</p>
                )}
              </section>
            </div>
          </div>
        </>
      )}

      <section className="card">
        <details className="clinical-baselines-disclosure">
          <summary className="clinical-baselines-disclosure__summary">
            <CardTitle
              title="前後測完整對照（7 項，含體重與次別切換）"
              detail={before && after ? `${before.source}・共 ${snapshot.baselines.length} 次實測（點擊展開詳細橫條圖）` : '需兩次同項目實測（不補值）'}
              icon="body"
            />
            <Badge tone={before && after ? 'teal' : 'neutral'}>
              {before && after ? `展開 ${snapshot.baselines.length} 筆明細` : '尚無完整前後測'}
            </Badge>
          </summary>
          <div className="clinical-baselines-disclosure__body">
            {before && after ? (
              <>
                <div className="clinical-baselines-disclosure__controls">
                  <BaselineRangeControls
                    baselines={sortedBaselines}
                    beforeIdx={safeBeforeIdx}
                    afterIdx={safeAfterIdx}
                    onChangeBefore={(nextBefore) => {
                      setBeforeIdx(nextBefore);
                      if (safeAfterIdx <= nextBefore) setAfterIdx(nextBefore + 1);
                    }}
                    onChangeAfter={setAfterIdx}
                  />
                </div>
                <div className="compare-grid">
                  <CompareBar label="握力（肌少指標）" before={before.gripKg} after={after.gripKg} unit="kg" max={35} />
                  <CompareBar label="最大攝氧量 VO2max" before={before.vo2max} after={after.vo2max} unit="ml/kg/min" max={30} />
                  <CompareBar label="30 秒坐站（下肢肌力）" before={before.sitToStand} after={after.sitToStand} unit="次" max={20} />
                  <CompareBar label="骨骼肌重" before={before.muscleKg} after={after.muscleKg} unit="kg" max={30} />
                  <CompareBar label="體脂率" before={before.bodyFatPct} after={after.bodyFatPct} unit="%" max={45} better="down" />
                  <CompareBar label="體重" before={before.weightKg} after={after.weightKg} unit="kg" max={80} better="down" />
                  <CompareBar label="安靜心率" before={before.restingBpm} after={after.restingBpm} unit="bpm" max={100} better="down" />
                </div>
              </>
            ) : (
              <p className="muted">尚無完整前後測紀錄（不補值）。</p>
            )}
          </div>
        </details>
      </section>

      {inspectedSession && (
        <SessionInspectModal
          session={inspectedSession}
          plan={plan}
          alerts={snapshot.alerts}
          crossChecks={medicationContext.crossChecks}
          onClose={() => setInspectSessionId(null)}
          onJumpToTimeline={jumpToTimeline}
        />
      )}
    </div>
  );
}

export function MedicalMedications({ snapshot, onJumpToClinical }: {
  snapshot: AuthorizedSnapshot;
  onJumpToClinical: (sessionId: string) => void;
}) {
  const [inspectSessionId, setInspectSessionId] = useState<string | null>(null);
  const medicationContext = buildMedicationContext(snapshot);
  const inspectedSession = inspectSessionId
    ? snapshot.sessions.find((item) => item.id === inspectSessionId) ?? null
    : null;

  return (
    <div className="dashboard-stack">
      <p className="case-banner">
        {snapshot.person.name}・{snapshot.person.id}・{snapshot.person.age} 歲・{snapshot.person.condition}
      </p>

      <MedicationPanel
        context={medicationContext}
        onSelectSession={(sid) => setInspectSessionId(sid)}
      />

      {inspectedSession && (
        <SessionInspectModal
          session={inspectedSession}
          plan={snapshot.plan}
          alerts={snapshot.alerts}
          crossChecks={medicationContext.crossChecks}
          onClose={() => setInspectSessionId(null)}
          onJumpToTimeline={onJumpToClinical}
        />
      )}
    </div>
  );
}

export const qualityLabels = {
  complete: '資料完整',
  gap: '缺漏或中斷',
  'time-mismatch': '時間不一致',
  duplicate: '重複上傳',
  'unknown-source': '來源不明',
} as const;

const verifyOptions: { mode: VerifyMode; label: string; explain: string }[] = [
  { mode: 'original', label: '查驗所選版本', explain: '重新計算雜湊，與保存值比對。' },
  { mode: 'source', label: '模擬：改動原始運動資料', explain: '把運動時間多加 1 分鐘，資料層應該比對失敗。' },
  { mode: 'care', label: '模擬：改寫處理人員', explain: '把登錄人員換成別人，版本層應該比對失敗。' },
];

const reviewTime = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei' });

export function MedicalLedger({ snapshot, session, verify, review, busy, onSelectSession, initialDraft = '', onConsumeDraft }: {
  snapshot: AuthorizedSnapshot;
  session: Session | null;
  verify: (versionId: string, mode: VerifyMode) => Promise<VerifyResult | undefined>;
  review?: (versionId: string, note: string) => Promise<boolean>;
  busy: boolean;
  onSelectSession: (id: string) => void;
  initialDraft?: string;
  onConsumeDraft?: () => void;
}) {
  const chain = [...snapshot.versions].reverse();
  const [versionId, setVersionId] = useState(chain.at(-1)?.id ?? '');
  const [result, setResult] = useState<VerifyResult>();
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [note, setNote] = useState(initialDraft);
  const [fromAgentDraft, setFromAgentDraft] = useState(Boolean(initialDraft));
  const version = snapshot.versions.find((item) => item.id === versionId) ?? chain.at(-1);
  const reviews = (snapshot.reviews ?? []).filter((item) => item.versionId === version?.id);
  const shown = result?.versionId === version?.id ? result : undefined;
  const checking = checkingId === version?.id;
  const versioned = snapshot.sessions.find((item) => item.id === snapshot.versionSessionId);

  async function compare(mode: VerifyMode) {
    if (!version) return;
    const id = version.id;
    setResult(undefined);
    setCheckingId(id);
    const [outcome] = await Promise.all([verify(id, mode), new Promise((resolve) => setTimeout(resolve, 650))]);
    setCheckingId((current) => current === id ? null : current);
    if (outcome?.versionId === id) setResult(outcome);
  }

  async function recordReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (review && version && note.trim() && await review(version.id, note.trim())) {
      setNote('');
      setFromAgentDraft(false);
      onConsumeDraft?.();
    }
  }

  const banner = session
    ? `${snapshot.person.name}・${snapshot.person.id}・${displayTime(session.date)} ${session.time}・${session.id}・${session.source || '來源未提供'}`
    : `${snapshot.person.name}・${snapshot.person.id}・版本與存證檢視（未授權運動場次摘要）`;
  if ((session !== null && session.id !== snapshot.versionSessionId) || !version) {
    return (
      <section className="card">
        <p className="case-banner">{banner}</p>
        <h2>此場運動目前沒有版本紀錄</h2>
        <p className="status-message">
          {session ? `${displayTime(session.date)} ${session.id} 沒有可查驗的版本。` : '目前尚無可查驗的版本紀錄或未授權版本查驗。'}
        </p>
        {versioned && session && session.id !== versioned.id && (
          <button className="button button--outline" type="button" onClick={() => onSelectSession(versioned.id)}>
            查看 {displayTime(versioned.date)} {versioned.id} 的版本紀錄
          </button>
        )}
      </section>
    );
  }

  const targetSessionLabel = snapshot.versionSessionId || version.id.toUpperCase();
  const newRecords = snapshot.newRecordsSinceReview;

  return (
    <div className="dashboard-stack">
      <p className="case-banner">{banner}</p>
      {session && (
        <section className="card">
          <CardTitle title="這場紀錄" detail={`${displayTime(session.date)} ${session.id}`} icon="file" />
          <dl className="fact-list">
            <div><dt>來源</dt><dd>{session.source || '來源未提供'}</dd></div>
            <div><dt>缺測</dt><dd>{gapPhrase(session) ? `${gapPhrase(session)}，原因待確認` : '這場沒有標成心跳缺測'}</dd></div>
            {stopPhrase(session) && <div><dt>中止</dt><dd>{stopPhrase(session)}{session.selfReport ? `；本人表示：「${session.selfReport}」` : ''}</dd></div>}
            <div><dt>更正</dt><dd>{snapshot.versions.length > 1 ? `初始版本之後還有 ${snapshot.versions.length - 1} 筆` : '目前只有初始版本'}</dd></div>
          </dl>
        </section>
      )}
      <section className="card">
        <CardTitle title="版本鏈" detail={`${targetSessionLabel}・每一版都指向前一版的驗證值`} icon="chain" />
        <ol className="chain">
          {chain.map((item, index) => (
            <li key={item.id} style={{ animationDelay: `${index * 90}ms` }}>
              <button type="button" className="chain__block" aria-pressed={item.id === version.id} onClick={() => { setVersionId(item.id); setResult(undefined); }}>
                <span className="chain__id">{item.id.toUpperCase()}</span>
                <strong>{item.description}</strong>
                <small>{item.actor}・{displayTime(item.time)}</small>
                <code>#{item.versionDigest.slice(0, 10)}</code>
              </button>
            </li>
          ))}
        </ol>
      </section>

      <details className="records-disclosure" open>
        <summary>{session ? '逐分鐘資料、查驗與專業覆核' : '雙層查驗、專業覆核與照護歷程'}</summary>
        {session && <SessionSource session={session} />}
      <div className="dashboard-grid dashboard-grid--medical">
        <section className={`card verification-card${checking ? ' verification-card--checking' : ''}`}>
          <CardTitle
            title={`雙層查驗・${version.id.toUpperCase()}`}
            detail={`SHA-256・本頁雙層雜湊查驗標的為焦點事件場次（${targetSessionLabel}）之資料層與版本鏈`}
            icon="shield"
          />
          <div className="layers">
            <div className={`layer${shown ? (shown.sourceValid ? ' layer--ok' : ' layer--fail') : ''}`}>
              <span className="layer__title">資料層</span>
              <small>原始運動紀錄是否被改動・版本 {version.id.toUpperCase()}</small>
              <code>{version.sourceDigest.slice(0, 24)}…</code>
              <strong>{checking ? '比對中…' : shown ? (shown.sourceValid ? '比對通過' : '比對失敗') : '待比對'}</strong>
            </div>
            <div className={`layer${shown ? (shown.versionValid ? ' layer--ok' : ' layer--fail') : ''}`}>
              <span className="layer__title">版本層</span>
              <small>接手、補登與確認歷程是否被改動・版本 {version.id.toUpperCase()}</small>
              <code>{version.versionDigest.slice(0, 24)}…</code>
              <strong>{checking ? '比對中…' : shown ? (shown.versionValid ? '比對通過' : '比對失敗') : '待比對'}</strong>
            </div>
          </div>
          <div className="verification-actions">
            {verifyOptions.map((option) => (
              <button key={option.mode} className={`button button--${option.mode === 'original' ? 'primary' : 'outline'}`} type="button" disabled={busy} onClick={() => void compare(option.mode)}>
                <span>{option.label}</span><small>{option.explain}</small>
              </button>
            ))}
          </div>
          <dl className="fact-list">
            <div><dt>前一版本</dt><dd>{version.previousId?.toUpperCase() ?? '初始版本'}</dd></div>
            <div><dt>記錄人員</dt><dd>{version.actor}</dd></div>
            <div><dt>建立時間</dt><dd>{displayTime(version.time)}</dd></div>
          </dl>
          <p className="muted verify-note">本頁雙層雜湊查驗標的為焦點事件場次（{targetSessionLabel}）之資料層與版本鏈；模擬改動使用獨立副本，不會更動已保存的紀錄。存證只能確認紀錄是否被更動，不能證明量測準確或服務確實發生。</p>
        </section>

        <div className="dashboard-column">
          <section className="card review-card">
            <CardTitle title="專業覆核紀錄" detail={`版本 ${version.id.toUpperCase()}`} icon="medical" />
            {newRecords && (
              <div className="callout callout--warn" role="status">
                <p>
                  前次具名覆核後，資料庫另有新進運動／服藥紀錄（運動 +{newRecords.sessions} 場、服藥 +{newRecords.medicationLogs} 筆，未納入前次版本鏈），建議回診前再次確認。
                </p>
              </div>
            )}
            {reviews.length > 0 ? <ul className="review-list">
              {reviews.map((item) => (
                <li key={item.id}>
                  <strong>{item.author.name}</strong>
                  {item.author.organization && <span>・{item.author.organization}</span>}
                  <time dateTime={item.recordedAt}>{reviewTime.format(new Date(item.recordedAt))}</time>
                  {item.versionDigest && (
                    <div><small className="muted">對應雜湊 <code>{item.versionDigest.slice(0, 12)}…</code></small></div>
                  )}
                  <p>{item.note}</p>
                </li>
              ))}
            </ul> : <p className="status-message">這個版本還沒有覆核紀錄。</p>}
            {review && (
              <form className="review-form" onSubmit={(event) => void recordReview(event)}>
                {fromAgentDraft && (
                  <p className="review-draft-banner">已帶入專業資料 Agent 預擬覆核草稿；請由醫療人員審閱修改後親自具名送出。</p>
                )}
                <label className="filter-control">新增具名覆核
                  <textarea rows={3} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} placeholder="例如：已查閱缺測區間與來源，運動時間可採用。" />
                </label>
                <button className="button button--primary" type="submit" disabled={busy || !note.trim()}>儲存具名紀錄</button>
              </form>
            )}
          </section>
          <section className="card timeline-card">
            <CardTitle title="照護歷程" detail="來源與處理人員" icon="clock" />
            {snapshot.timeline.length ? <Timeline items={snapshot.timeline} /> : <p className="status-message">目前沒有照護事件。</p>}
          </section>
        </div>
      </div>
      </details>
    </div>
  );
}
