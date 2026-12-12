import { useState, type FormEvent } from 'react';
import {
  INDICATOR_STATUS_LABELS,
  type MedicationContext,
  type MedicationLogDraft,
  type MedicationLogStatus,
} from '../shared/clinical.js';
import { Badge, CardTitle } from './ui';

export type MedicationPanelProps = {
  context: MedicationContext;
  canLog?: boolean;
  onSubmitLog?: (draft: MedicationLogDraft) => Promise<void>;
  onSelectSession?: (sessionId: string) => void;
  busy?: boolean;
  printable?: boolean;
};

const logStatusLabel: Record<MedicationLogStatus, string> = {
  taken: '按時服用',
  missed: '漏服',
  delayed: '延遲服用',
  unknown: '未確認',
};

function logStatusTone(status: MedicationLogStatus): 'teal' | 'red' | 'amber' | 'neutral' {
  if (status === 'taken') return 'teal';
  if (status === 'missed') return 'red';
  if (status === 'delayed') return 'amber';
  return 'neutral';
}

export function MedicationPanel({
  context,
  canLog = false,
  onSubmitLog,
  onSelectSession,
  busy = false,
  printable = false,
}: MedicationPanelProps) {
  const defaultMedId = context.activeMedications[0]?.id ?? '';
  const defaultDate = context.adherence.windowEnd ?? '2026-11-20';
  const [medicationId, setMedicationId] = useState(defaultMedId);
  const [date, setDate] = useState(defaultDate);
  const [scheduledTime, setScheduledTime] = useState('08:00');
  const [status, setStatus] = useState<MedicationLogDraft['status']>('taken');
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');

  const effectiveMedId = context.activeMedications.some((m) => m.id === medicationId)
    ? medicationId
    : defaultMedId;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onSubmitLog || !effectiveMedId) return;
    setFormError('');
    try {
      await onSubmitLog({
        medicationId: effectiveMedId,
        date,
        scheduledTime,
        status,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setNote('');
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '登錄服藥紀錄失敗。');
    }
  }

  const adherenceSummary = !context.logsAuthorized
    ? '未授權服藥明細（未計算）'
    : context.adherence.adherenceRatePct === null
      ? '尚無近 7 日服藥紀錄'
      : `近 ${context.adherence.windowDays} 日遵從率 ${context.adherence.adherenceRatePct}%`;

  const adherenceTone = !context.logsAuthorized || context.adherence.adherenceRatePct === null
    ? 'neutral'
    : context.adherence.status === 'attention'
      ? 'amber'
      : 'teal';

  return (
    <section className={`card medication-panel ${printable ? 'medication-panel--printable' : ''}`} aria-label="現行用藥與服藥關聯">
      <div className="section-header">
        <CardTitle
          title="現行用藥與交叉關聯"
          detail={
            !context.medicationsAuthorized
              ? '未授權用藥資料'
              : context.activeMedications.length === 0
                ? '無長期用藥登錄'
                : `${context.activeMedications.length} 項用藥・${context.crossChecks.length} 項交叉提醒`
          }
          icon="pill"
        />
        <Badge tone={adherenceTone}>{adherenceSummary}</Badge>
      </div>

      {!context.medicationsAuthorized ? (
        <p className="muted">目前帳號權限未涵蓋個人用藥清冊與服藥紀錄。</p>
      ) : (
        <>
          <div className="medication-panel__block">
            <h4>現行醫囑清冊</h4>
            {context.activeMedications.length === 0 ? (
              <p className="muted">本個案目前無登錄長期慢性病用藥。</p>
            ) : (
              <div className="table-wrap">
                <table className="sessions-table medication-panel__table">
                  <thead>
                    <tr>
                      <th>藥品／風險類別</th>
                      <th>劑量與頻率</th>
                      <th>用途與來源</th>
                      <th>運動安全注意事項</th>
                    </tr>
                  </thead>
                  <tbody>
                    {context.activeMedications.map((item) => (
                      <tr key={item.id}>
                        <th scope="row">
                          <strong>{item.name}</strong>
                          <br />
                          <small className="muted">
                            {item.masked ? '摘要遮罩視圖' : `${item.categoryLabel}${item.genericName ? `・${item.genericName}` : ''}`}
                          </small>
                        </th>
                        <td>
                          {item.masked ? (
                            <span className="muted">未授權處方明細</span>
                          ) : (
                            <>
                              {item.dose ?? '—'}／{item.frequency ?? '—'}
                              {item.scheduledTimes.length > 0 && (
                                <><br /><small className="muted">時段 {item.scheduledTimes.join('、')}</small></>
                              )}
                            </>
                          )}
                        </td>
                        <td>
                          {item.indication ?? <span className="muted">—</span>}
                          {item.prescribedBy && <><br /><small className="muted">{item.prescribedBy}</small></>}
                        </td>
                        <td>{item.exerciseGuidance}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="medication-panel__block">
            <div className="medication-panel__subhead">
              <h4>
                近 {context.adherence.windowDays} 日服藥遵從
                {context.adherence.windowStart && context.adherence.windowEnd
                  ? `（${context.adherence.windowStart}–${context.adherence.windowEnd}）`
                  : ''}
              </h4>
              <Badge tone={adherenceTone}>{INDICATOR_STATUS_LABELS[context.adherence.status]}</Badge>
            </div>

            {!context.logsAuthorized ? (
              <p className="muted">目前僅授權用藥風險摘要，未含逐日服藥明細（遵從率標示為資料不足，不計算為 0%）。</p>
            ) : context.adherence.expectedDoses === 0 ? (
              <p className="muted">近期尚無已登錄服藥劑次紀錄。</p>
            ) : (
              <>
                <p className="medication-panel__stats">
                  已登錄 <strong>{context.adherence.expectedDoses}</strong> 劑：
                  按時 <strong>{context.adherence.takenDoses}</strong>、
                  延遲 <strong>{context.adherence.delayedDoses}</strong>、
                  漏服 <strong>{context.adherence.missedDoses}</strong>
                  （遵從率 <strong>{context.adherence.adherenceRatePct}%</strong>）。
                </p>
                <p className="muted">
                  <small>統計基準：依資料庫已登錄之 {context.adherence.expectedDoses} 筆紀錄計算（未登錄劑次不自動補值）。</small>
                </p>
                {context.adherence.missedEvents.length > 0 && (
                  <ul className="medication-panel__missed">
                    {context.adherence.missedEvents.map((event) => (
                      <li key={event.logId}>
                        <Badge tone="red">漏服</Badge>
                        <span>
                          {event.date} {event.scheduledTime}・<strong>{event.medicationName}</strong>
                          {event.note ? `（備註：${event.note}）` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {!printable && context.recentLogs.length > 0 && (
                  <details className="medication-panel__details">
                    <summary>逐筆服藥明細（{context.recentLogs.length} 筆）</summary>
                    <div className="table-wrap">
                      <table className="sessions-table">
                        <thead>
                          <tr><th>日期</th><th>時段</th><th>藥品編號</th><th>狀態</th><th>登錄者</th><th>備註</th></tr>
                        </thead>
                        <tbody>
                          {context.recentLogs.map((log) => (
                            <tr key={log.id}>
                              <td>{log.date}</td>
                              <td>{log.scheduledTime}</td>
                              <td>{log.medicationId}</td>
                              <td><Badge tone={logStatusTone(log.status)}>{logStatusLabel[log.status]}</Badge></td>
                              <td>{log.recordedBy}</td>
                              <td>{log.note ?? '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}
              </>
            )}
          </div>

          <div className="medication-panel__block">
            <h4>藥物 × 運動交叉提醒（近 14 日）</h4>
            {context.crossChecks.length === 0 ? (
              <p className="muted">近 14 日運動生理紀錄未觸發藥物交互警示。</p>
            ) : (
              <ul className="medication-panel__checks">
                {context.crossChecks.map((check) => (
                  <li key={check.id} className={`medication-check medication-check--${check.severity}`}>
                    <div>
                      <strong>{check.title}</strong>
                      <p>{check.detail}</p>
                      <small className="muted">居服觀察提醒：{check.caregiverNote}</small>
                    </div>
                    {!printable && onSelectSession && check.sessionIds[0] && (
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => onSelectSession(check.sessionIds[0])}
                      >
                        查看 {check.sessionIds[0]}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {canLog && !printable && onSubmitLog && context.activeMedications.length > 0 && (
            <form className="medication-panel__form" onSubmit={(event) => void handleSubmit(event)}>
              <h4>補登服藥狀態</h4>
              <div className="medication-panel__form-row">
                <label>
                  藥品
                  <select value={effectiveMedId} onChange={(e) => setMedicationId(e.target.value)} disabled={busy}>
                    {context.activeMedications.map((med) => (
                      <option key={med.id} value={med.id}>{med.name} {med.dose ?? ''}</option>
                    ))}
                  </select>
                </label>
                <label>
                  日期
                  <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required disabled={busy} />
                </label>
                <label>
                  時段
                  <input type="time" value={scheduledTime} onChange={(e) => setScheduledTime(e.target.value)} required disabled={busy} />
                </label>
                <label>
                  狀態
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as MedicationLogDraft['status'])}
                    disabled={busy}
                  >
                    <option value="taken">按時服用</option>
                    <option value="delayed">延遲服用</option>
                    <option value="missed">漏服</option>
                  </select>
                </label>
                <label className="medication-panel__note-field">
                  備註（選填）
                  <input
                    type="text"
                    maxLength={120}
                    placeholder="例：出門忘記帶藥或延後進食"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    disabled={busy}
                  />
                </label>
                <button type="submit" className="button button--primary" disabled={busy || !effectiveMedId}>
                  {busy ? '登錄中…' : '新增服藥紀錄'}
                </button>
              </div>
              {formError && <p className="form-error" role="alert">{formError}</p>}
            </form>
          )}
        </>
      )}

      <p className="medication-panel__disclaimer"><small>{context.disclaimer}</small></p>
    </section>
  );
}
