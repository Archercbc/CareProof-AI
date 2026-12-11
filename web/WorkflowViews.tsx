import { useEffect, useState, type FormEvent } from 'react';
import type { AuthorizedSnapshot, ClinicalAgentAction, ClinicalAgentResult, ClinicalBrief } from '../shared/access.js';
import type { CareStatus, DemoSnapshot, Equipment, SafetyAlert, Session, SessionDraft, VerifyMode, VerifyResult } from '../shared/demo.js';
import { ClinicalBpChart, ClinicalHrChart, CompareBar, MetricLanes, ZoneBar } from './charts';
import { casePath, post, problemText, request } from './client';
import { Icon } from './icon';
import { compactDate, equipmentInfo, latestFirst, planSummary, recordedPercent, weekday, weekSummary, zoneMinutes } from './sessionAnalytics';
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

// 交班摘要：由服務紀錄 Agent 依已確認資料整理，只陳述事實與待辦
function handoffLines(snapshot: DemoSnapshot) {
  const date = today(snapshot);
  const week = weekSummary(snapshot.sessions.filter((item) => item.date <= date), snapshot.plan, date);
  const scenario = scenarioOf(snapshot);
  const fatigue = scenario?.stopReason === 'fatigue';
  const lines = [`本週完成 ${week.count} / ${week.targetSessions} 次運動，共 ${week.minutes} 分鐘。`];
  if (scenario?.gap) lines.push(`${compactDate(scenario.date)} ${scenario.id} 第 ${scenario.gap.fromMinute}–${scenario.gap.toMinute} 分鐘心率缺測，原因未確認。`);
  if (fatigue || scenario?.stopReason === 'heart-rate') lines.push(`${compactDate(scenario.date)} ${scenario.id} ${stopPhrase(scenario)}，完成 ${scenario.durationMinutes}／${scenario.targetMinutes} 分鐘、自評費力 ${scenario.rpe} 分。`);
  if (snapshot.task) lines.push(`${fatigue ? '回訪確認' : '配戴確認'}待辦：${statusLabels[snapshot.task.status]}${snapshot.task.status === 'adjusted' ? `，下一場 ${snapshot.followUpSessionId} 後回訪` : ''}。`);
  else if (fatigue) lines.push('尚未建立待辦；下次回訪請依「下次回訪注意事項」確認呼吸與疲累狀況。');
  else if (scenario?.gap) lines.push('尚無本人回報；訪視時可詢問當時配戴情形。');
  if (snapshot.help) lines.push(`本人求助：${snapshot.help.status === 'accepted' ? '已接手' : '等待接手'}。`);
  const stop = snapshot.alerts.find((alert) => alert.level === 'stop');
  if (stop) lines.push(`${compactDate(stop.time.slice(0, 10))} 曾因心率超過上限停止運動，已電話關懷。`);
  lines.push('下次訪視請量測運動前後血壓並登錄。');
  return lines;
}

export function CareQueue({ snapshot, runAction, busy }: { snapshot: DemoSnapshot; runAction: RunAction; busy: boolean }) {
  const { task, help } = snapshot;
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
              <CardTitle title="交班摘要" detail="服務紀錄 Agent 依已確認紀錄整理" icon="agent" />
              <Badge tone="teal">自動產生</Badge>
            </div>
            <ul className="handoff__list">{handoffLines(snapshot).map((line) => <li key={line}>{line}</li>)}</ul>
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
        <div><dt>心率覆蓋</dt><dd>{recordedPercent(session)}%</dd></div>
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
  { action: 'alerts', label: '超上限與缺測場次' },
  { action: 'vitals', label: '血壓與血氧反應' },
  { action: 'strength', label: '重訓向心／離心' },
  { action: 'baselines', label: '前後測變化' },
  { action: 'versions', label: '版本與存證核對' },
  { action: 'prescription', label: '（邊界示範）調整處方', tone: 'guard' },
];

function ClinicalAgentWorkflow({ caseId, snapshotKey, onAccessLost, onSelectSession, onOpenLedger, onOpenReport, onHandoffReview, onRefreshWorkspace }: {
  caseId?: string;
  snapshotKey: string;
  onAccessLost: (error: unknown) => boolean;
  onSelectSession: (id: string) => void;
  onOpenLedger: () => void;
  onOpenReport: () => void;
  onHandoffReview: (sessionId: string, draft: string) => void;
  onRefreshWorkspace: () => void;
}) {
  const [brief, setBrief] = useState<ClinicalBrief | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [visibleSteps, setVisibleSteps] = useState(4);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ClinicalAgentResult | null>(null);

  useEffect(() => {
    let active = true;
    void request<ClinicalBrief>(casePath('/api/clinical-brief', caseId))
      .then((data) => {
        if (!active) return;
        setBrief(data);
        setVisibleSteps(data.steps.length);
      })
      .catch((problem) => {
        if (active && !onAccessLost(problem)) setError(problemText(problem));
      });
    return () => { active = false; };
  }, [caseId, snapshotKey, onAccessLost]);

  async function replayPreReview() {
    if (replaying) return;
    setReplaying(true);
    setError('');
    setVisibleSteps(0);
    try {
      const next = await post<ClinicalBrief>(casePath('/api/clinical-brief/run', caseId), {});
      setBrief(next);
      for (let step = 1; step <= next.steps.length; step++) {
        await new Promise((resolve) => setTimeout(resolve, 210));
        setVisibleSteps(step);
      }
      onRefreshWorkspace();
    } catch (problem) {
      if (!onAccessLost(problem)) setError(problemText(problem));
      setVisibleSteps(4);
    } finally {
      setReplaying(false);
    }
  }

  async function runQuery(payload: { action?: ClinicalAgentAction; message?: string }) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const reply = await post<ClinicalAgentResult>(casePath('/api/clinical-agent', caseId), payload);
      setResult(reply);
      onRefreshWorkspace();
    } catch (problem) {
      if (!onAccessLost(problem)) setError(problemText(problem));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = query.trim();
    if (!cleaned) return;
    void runQuery({ message: cleaned });
    setQuery('');
  }

  function follow() {
    if (!result?.follow) return;
    if (result.follow.target === 'report') onOpenReport();
    else if (result.follow.target === 'ledger') onOpenLedger();
    else if (result.follow.target === 'session' && result.follow.sessionId) onSelectSession(result.follow.sessionId);
  }

  return (
    <section className="card clinical-agent" aria-label="專業資料 Agent 主動預審工作流">
      <div className="section-header">
        <CardTitle
          title="專業資料 Agent｜回診預審已自動備妥"
          detail={brief ? brief.trigger : '正在依授權範圍執行 4 項受控工具檢核…'}
          icon="agent"
        />
        <div className="clinical-agent__head-actions">
          <button type="button" className="clinical-toggle" disabled={replaying} onClick={() => void replayPreReview()}>
            <Icon name="reset" size={14} />{replaying ? '工具檢核執行中…' : '重新執行預審'}
          </button>
          <button type="button" className="button button--outline" onClick={onOpenReport}>
            <Icon name="file" size={16} />開啟回診報表
          </button>
        </div>
      </div>

      {brief && (
        <>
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

          <div className="agent-handoff-grid">
            <div className="agent-box">
              <div className="agent-box__head">
                <strong>Agent 規則內主動完成：回診必看焦點</strong>
                <Badge tone="neutral">不補值・僅依實測</Badge>
              </div>
              <ul className="agent-highlights">
                {brief.highlights.map((item) => (
                  <li key={item.id} className={`agent-highlight agent-highlight--${item.tone}`}>
                    <div>
                      <strong>{item.title}</strong>
                      <p>{item.detail}</p>
                    </div>
                    {item.sessionId && (
                      <button type="button" className="text-button" onClick={() => onSelectSession(item.sessionId!)}>
                        定位場次
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>

            <div className="agent-box agent-box--handoff">
              <div className="agent-box__head">
                <strong>規則外交給醫師：具名覆核交棒</strong>
                <Badge tone={brief.handoff.pendingReview ? 'amber' : 'teal'}>
                  {brief.handoff.pendingReview ? '待醫師具名覆核' : '已有具名覆核'}
                </Badge>
              </div>
              <p className="agent-handoff__summary">{brief.handoff.summary}</p>
              <blockquote className="agent-draft-box">
                <small>Agent 預擬客觀覆核草稿（不含診斷／處方，須由真人確認修改）：</small>
                <p>{brief.handoff.draftNote}</p>
              </blockquote>
              <div className="agent-handoff__actions">
                {brief.handoff.versionId ? (
                  <button
                    type="button"
                    className="button button--primary"
                    onClick={() => onHandoffReview(brief.handoff.versionSessionId, brief.handoff.draftNote)}
                  >
                    帶入草稿並前往具名覆核<Icon name="arrow" size={16} />
                  </button>
                ) : (
                  <button type="button" className="button button--outline" onClick={onOpenLedger}>
                    查看來源與版本<Icon name="arrow" size={16} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      <div className="clinical-agent__ask">
        <div className="clinical-agent__ask-head">
          <strong>即時臨床追問與快捷指令</strong>
          <small>臨場查細項免翻表・免 API Key・同步寫入 Agent 活動紀錄</small>
        </div>
        <div className="clinical-agent__ask-body">
          <div className="clinical-agent__chips">
            {clinicalShortcuts.map((item) => (
              <button
                key={item.action}
                type="button"
                disabled={busy}
                className={item.tone === 'guard'
                  ? 'clinical-chip clinical-chip--guard'
                  : result?.action === item.action ? 'clinical-chip clinical-chip--active' : 'clinical-chip'}
                onClick={() => void runQuery({ action: item.action })}
              >
                {item.label}
              </button>
            ))}
          </div>
          <form className="clinical-agent__form" onSubmit={submit}>
            <input
              aria-label="輸入臨床查詢內容"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={240}
              placeholder="或輸入想查的細項（例：運動前後血壓與血氧、重訓向心離心負荷、幫我調整處方）"
            />
            <button type="submit" className="button button--primary" disabled={busy || !query.trim()}>
              {busy ? '彙整中…' : '送出'}
            </button>
          </form>
          {result && (
            <div className={result.blocked ? 'clinical-agent__result clinical-agent__result--blocked' : 'clinical-agent__result'} role="region" aria-live="polite">
              <div className="clinical-agent__result-head">
                <strong>{result.title}</strong>
                <button type="button" className="text-button" onClick={() => setResult(null)}>收合</button>
              </div>
              <p className="clinical-agent__trace">{result.trace.join(' → ')}</p>
              <p className="clinical-agent__summary">{result.summary}</p>
              <ul className="clinical-agent__list">
                {result.bullets.map((line, index) => <li key={index}>{line}</li>)}
              </ul>
              <div className="clinical-agent__foot">
                <small>{result.disclaimer}</small>
                {result.follow && (
                  <button type="button" className="button button--outline" onClick={follow}>
                    {result.follow.label}<Icon name="arrow" size={15} />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  );
}

type DateRangePreset = 'all' | '7d' | '14d' | 'custom';

function shiftIsoDate(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function MedicalClinical({ snapshot, caseId, sessionId, onSelect, onOpenLedger, onOpenReport, onHandoffReview, onRefreshWorkspace, onAccessLost }: {
  snapshot: AuthorizedSnapshot;
  caseId?: string;
  sessionId: string;
  onSelect: (id: string) => void;
  onOpenLedger: () => void;
  onOpenReport: () => void;
  onHandoffReview: (sessionId: string, draft: string) => void;
  onRefreshWorkspace: () => void;
  onAccessLost: (error: unknown) => boolean;
}) {
  const [showAllLanes, setShowAllLanes] = useState(false);
  const allOrdered = latestFirst(snapshot.sessions).reverse();
  const minDate = allOrdered[0]?.date ?? '';
  const maxDate = allOrdered.at(-1)?.date ?? '';
  const [rangePreset, setRangePreset] = useState<DateRangePreset>('all');
  const [fromDate, setFromDate] = useState(minDate);
  const [toDate, setToDate] = useState(maxDate);
  const [beforeIdx, setBeforeIdx] = useState(0);
  const [afterIdx, setAfterIdx] = useState(Math.max(0, snapshot.baselines.length - 1));

  const effectiveFrom = rangePreset === 'all'
    ? minDate
    : rangePreset === '7d'
      ? shiftIsoDate(maxDate, -6)
      : rangePreset === '14d'
        ? shiftIsoDate(maxDate, -13)
        : fromDate || minDate;
  const effectiveTo = rangePreset === 'custom' ? (toDate || maxDate) : maxDate;

  const filtered = allOrdered.filter((item) => (!effectiveFrom || item.date >= effectiveFrom) && (!effectiveTo || item.date <= effectiveTo));
  const ordered = filtered.length ? filtered : allOrdered;
  const plan = snapshot.plan;
  const selected = ordered.find((item) => item.id === sessionId) ?? ordered.at(-1);
  if (!selected) return <section className="card empty-state" role="status">目前沒有運動紀錄。</section>;
  const selectedIndex = ordered.findIndex((item) => item.id === selected.id);
  const period = planSummary(ordered, plan);
  const statSessions = rangePreset === 'all' && plan && period.sessions.length ? period.sessions : ordered;
  const zones = statSessions.reduce((sum, item) => {
    const zone = zoneMinutes(item, plan);
    return { easy: sum.easy + zone.easy, target: sum.target + zone.target, hard: sum.hard + zone.hard };
  }, { easy: 0, target: 0, hard: 0 });
  const totalZone = Math.max(1, zones.easy + zones.target + zones.hard);
  const totalWork = Math.round(statSessions.reduce((sum, item) => sum + item.workKj, 0) * 10) / 10;
  const avgMetsAll = statSessions.length
    ? (statSessions.reduce((sum, item) => sum + item.avgMets, 0) / statSessions.length).toFixed(1)
    : '—';
  const overReadings = plan
    ? statSessions.reduce((sum, item) => sum + item.samples.filter(({ bpm }) => bpm !== null && bpm > plan.bpmCeiling).length, 0)
    : 0;
  const overSessionCount = plan
    ? statSessions.filter((item) => item.samples.some(({ bpm }) => bpm !== null && bpm > plan.bpmCeiling)).length
    : 0;
  const gapSessions = statSessions.filter((item) => item.missingMinutes > 0);
  const safeBeforeIdx = Math.min(beforeIdx, Math.max(0, snapshot.baselines.length - 1));
  const safeAfterIdx = Math.min(afterIdx, Math.max(0, snapshot.baselines.length - 1));
  const before = snapshot.baselines[safeBeforeIdx];
  const after = snapshot.baselines.length >= 2 ? snapshot.baselines[safeAfterIdx] : undefined;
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

  return (
    <div className="dashboard-stack">
      <p className="case-banner">{snapshot.person.name}・{snapshot.person.id}・{snapshot.person.age} 歲・{snapshot.person.heightCm} cm・{snapshot.person.condition}・檢視場次 {displayTime(selected.date)} {selected.time}（{selected.id}）</p>

      <ClinicalAgentWorkflow
        caseId={caseId}
        snapshotKey={`${snapshot.person.id}-${snapshot.sessions.length}-${snapshot.versions.length}-${snapshot.reviews?.length ?? 0}`}
        onAccessLost={onAccessLost}
        onSelectSession={onSelect}
        onOpenLedger={onOpenLedger}
        onOpenReport={onOpenReport}
        onHandoffReview={onHandoffReview}
        onRefreshWorkspace={onRefreshWorkspace}
      />

      <section className="card clinical-toolbar" aria-label="檢視期間與場次篩選">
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
              min={minDate}
              max={maxDate}
              value={effectiveFrom}
              onChange={(event) => { setRangePreset('custom'); setFromDate(event.target.value); }}
            />
            <span>至</span>
            <input
              type="date"
              aria-label="結束日期"
              min={minDate}
              max={maxDate}
              value={effectiveTo}
              onChange={(event) => { setRangePreset('custom'); setToDate(event.target.value); }}
            />
          </div>
          {!filtered.length && <small className="clinical-toolbar__hint">此區間無紀錄，暫顯示全部場次</small>}
        </div>

        <div className="clinical-toolbar__group clinical-toolbar__session">
          <span className="clinical-toolbar__label">聚焦場次（同步圖表與明細）</span>
          <div className="clinical-toolbar__stepper">
            <button
              type="button"
              className="clinical-toggle"
              disabled={selectedIndex <= 0}
              aria-label="上一場次"
              onClick={() => { if (selectedIndex > 0) onSelect(ordered[selectedIndex - 1].id); }}
            >
              ◀ 上一場
            </button>
            <select
              className="compact-select"
              value={selected.id}
              onChange={(event) => onSelect(event.target.value)}
              aria-label="選擇聚焦場次"
            >
              {[...ordered].reverse().map((item) => (
                <option key={item.id} value={item.id}>
                  {compactDate(item.date)}（{weekday(item.date)}）{equipmentInfo[item.equipment].label}・{item.id}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="clinical-toggle"
              disabled={selectedIndex < 0 || selectedIndex >= ordered.length - 1}
              aria-label="下一場次"
              onClick={() => { if (selectedIndex >= 0 && selectedIndex < ordered.length - 1) onSelect(ordered[selectedIndex + 1].id); }}
            >
              下一場 ▶
            </button>
          </div>
        </div>
      </section>

      <section className="card plan-card">
        <div className="section-header">
          <CardTitle title="運動安排、遵從度與強度分佈" detail={plan ? `${plan.note}・${plan.confirmedBy}（期間 ${compactDate(ordered[0].date)}–${compactDate(ordered.at(-1)!.date)}）` : undefined} icon="medical" />
          <Badge tone="neutral">平台不開立或調整處方</Badge>
        </div>
        {plan && period.end ? <>
          <p className="muted">本期統計從 {displayTime(plan.startDate)} 至 {displayTime(period.end)}，共 {period.weeks} 週。每週安排 {plan.weeklySessions} 場，沒有紀錄或未滿一週也算一週，完成率可超過 100%。</p>
          <dl className="stat-grid">
            <div className="stat"><dt>核定安排</dt><dd>{plan.weeklySessions}<small>次/週・{plan.minutesPerSession} 分</small></dd></div>
            <div className="stat"><dt>本期次數完成率</dt><dd>{period.percent === null ? '—' : <><CountUp value={period.percent} /><small>%（{period.sessions.length} 場 / {period.targetSessions} 場）</small></>}</dd></div>
            <div className="stat"><dt><Term explain="依每分鐘 METs 計算，落在醫療團隊安排範圍內的時間比例。">目標強度比例</Term></dt><dd><CountUp value={Math.round(100 * zones.target / totalZone)} /><small>%</small></dd></div>
            <div className="stat"><dt><Term explain="區間內各場次平均運動強度估計值。">平均強度</Term></dt><dd>{avgMetsAll}<small>METs</small></dd></div>
            <div className="stat"><dt><Term explain="設備實際記錄的累積作功總量（千焦耳）。">累計作功</Term></dt><dd>{totalWork}<small>kJ</small></dd></div>
            <div className="stat stat--warn"><dt>超過心率上限</dt><dd>{overReadings}<small>筆（{overSessionCount} 場）</small></dd></div>
            <div className="stat"><dt>心率缺測場次</dt><dd>{gapSessions.length}<small>場・{gapSessions.reduce((sum, item) => sum + item.missingMinutes, 0)} 分</small></dd></div>
            <div className="stat"><dt>安靜心率</dt><dd>{before && after ? <>{before.restingBpm}→{after.restingBpm}<small>bpm</small></> : <small>尚無前後測</small>}</dd></div>
          </dl>
          <div className="clinical-zone-wrap">
            <ZoneBar zones={zones} low={plan.metsLow} high={plan.metsHigh} />
          </div>
        </> : <p className="muted">{plan ? '本期尚無運動紀錄。' : '尚未設定運動計畫。'}</p>}
      </section>

      {plan && ordered.length > period.sessions.length && <p className="muted">以下趨勢與明細包含計畫前的 {ordered.length - period.sessions.length} 場紀錄。</p>}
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
                {showAllLanes ? '精簡 4 軌' : '展開踏頻／阻力'}
              </button>
              <select className="compact-select" value={selected.id} onChange={(event) => onSelect(event.target.value)} aria-label="選擇場次">
                {[...ordered].reverse().map((item) => <option key={item.id} value={item.id}>{compactDate(item.date)}（{weekday(item.date)}）{equipmentInfo[item.equipment].label}・{item.id}{plan && item.date < plan.startDate && '（計畫前）'}</option>)}
              </select>
            </div>
          </div>
          <div className="clinical-session-meta">
            <Badge tone="neutral">{selected.durationMinutes} / {selected.targetMinutes} 分</Badge>
            <Badge tone="neutral">平均 {selected.avgMets} METs</Badge>
            <Badge tone="neutral">作功 {selected.workKj} kJ</Badge>
            <Badge tone={selected.rpe >= 7 ? 'amber' : 'neutral'}>RPE {selected.rpe}/10</Badge>
            <Badge tone={selected.gap ? 'amber' : 'teal'}>心率覆蓋 {recordedPercent(selected)}%</Badge>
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
            <button className="button button--outline" type="button" onClick={onOpenLedger}>查看這場的來源與版本</button>
            <button className="button button--outline" type="button" onClick={onOpenReport}>開啟回診專業報表</button>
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

      <section className="card">
        <div className="section-header">
          <CardTitle
            title="體適能與身體組成前後測對照（7 項）"
            detail={before && after ? `${before.source}（目前共 ${snapshot.baselines.length} 筆實測紀錄）` : '需具兩次同項目實測始可比較，系統不補值'}
            icon="body"
          />
          {snapshot.baselines.length >= 2 ? (
            <div className="clinical-baseline-pickers">
              <label>
                <span>基準</span>
                <select className="compact-select" aria-label="選擇前測日期" value={safeBeforeIdx} onChange={(event) => setBeforeIdx(Number(event.target.value))}>
                  {snapshot.baselines.map((item, idx) => <option key={item.date + idx} value={idx}>{item.date}・{item.label}</option>)}
                </select>
              </label>
              <span>→</span>
              <label>
                <span>追蹤</span>
                <select className="compact-select" aria-label="選擇後測日期" value={safeAfterIdx} onChange={(event) => setAfterIdx(Number(event.target.value))}>
                  {snapshot.baselines.map((item, idx) => <option key={item.date + idx} value={idx}>{item.date}・{item.label}</option>)}
                </select>
              </label>
            </div>
          ) : null}
        </div>
        {before && after ? (
          <div className="compare-grid">
            <CompareBar label="握力（肌少指標）" before={before.gripKg} after={after.gripKg} unit="kg" max={35} />
            <CompareBar label="最大攝氧量 VO2max" before={before.vo2max} after={after.vo2max} unit="ml/kg/min" max={30} />
            <CompareBar label="30 秒坐站（下肢肌力）" before={before.sitToStand} after={after.sitToStand} unit="次" max={20} />
            <CompareBar label="骨骼肌重" before={before.muscleKg} after={after.muscleKg} unit="kg" max={30} />
            <CompareBar label="體脂率" before={before.bodyFatPct} after={after.bodyFatPct} unit="%" max={45} better="down" />
            <CompareBar label="體重" before={before.weightKg} after={after.weightKg} unit="kg" max={80} better="down" />
            <CompareBar label="安靜心率" before={before.restingBpm} after={after.restingBpm} unit="bpm" max={100} better="down" />
          </div>
        ) : (
          <p className="muted">本個案目前尚無完整前後測評估紀錄（系統嚴守不補值原則，待前／後測上傳後自動呈現 7 項對照）。</p>
        )}
      </section>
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
  session: Session;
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

  const banner = `${snapshot.person.name}・${snapshot.person.id}・${displayTime(session.date)} ${session.time}・${session.id}・${session.source || '來源未提供'}`;
  if (session.id !== snapshot.versionSessionId || !version) {
    return (
      <section className="card">
        <p className="case-banner">{banner}</p>
        <h2>此場運動目前沒有版本紀錄</h2>
        <p className="status-message">{displayTime(session.date)} {session.id} 沒有可查驗的版本。</p>
        {versioned && session.id !== versioned.id && (
          <button className="button button--outline" type="button" onClick={() => onSelectSession(versioned.id)}>
            查看 {displayTime(versioned.date)} {versioned.id} 的版本紀錄
          </button>
        )}
      </section>
    );
  }

  return (
    <div className="dashboard-stack">
      <p className="case-banner">{banner}</p>
      <section className="card">
        <CardTitle title="這場紀錄" detail={`${displayTime(session.date)} ${session.id}`} icon="file" />
        <dl className="fact-list">
          <div><dt>來源</dt><dd>{session.source || '來源未提供'}</dd></div>
          <div><dt>缺測</dt><dd>{gapPhrase(session) ? `${gapPhrase(session)}，原因待確認` : '這場沒有標成心跳缺測'}</dd></div>
          {stopPhrase(session) && <div><dt>中止</dt><dd>{stopPhrase(session)}{session.selfReport ? `；本人表示：「${session.selfReport}」` : ''}</dd></div>}
          <div><dt>更正</dt><dd>{snapshot.versions.length > 1 ? `初始版本之後還有 ${snapshot.versions.length - 1} 筆` : '目前只有初始版本'}</dd></div>
        </dl>
      </section>
      <section className="card">
        <CardTitle title="版本鏈" detail={`${session.id}・每一版都指向前一版的驗證值`} icon="chain" />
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
        <summary>逐分鐘資料、查驗與專業覆核</summary>
        <SessionSource session={session} />
      <div className="dashboard-grid dashboard-grid--medical">
        <section className={`card verification-card${checking ? ' verification-card--checking' : ''}`}>
          <CardTitle title={`雙層查驗・${version.id.toUpperCase()}`} detail="SHA-256・健康原文留在鏈下，只比對驗證值" icon="shield" />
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
          <p className="muted verify-note">模擬改動使用獨立副本，不會更動已保存的紀錄。存證只能確認紀錄是否被更動，不能證明量測準確或服務確實發生。</p>
        </section>

        <div className="dashboard-column">
          <section className="card review-card">
            <CardTitle title="專業覆核紀錄" detail={`版本 ${version.id.toUpperCase()}`} icon="medical" />
            {reviews.length > 0 ? <ul className="review-list">
              {reviews.map((item) => (
                <li key={item.id}>
                  <strong>{item.author.name}</strong>
                  {item.author.organization && <span>・{item.author.organization}</span>}
                  <time dateTime={item.recordedAt}>{reviewTime.format(new Date(item.recordedAt))}</time>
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
