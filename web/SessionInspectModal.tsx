import { useEffect, useState } from 'react';
import type { MedicationCrossCheck } from '../shared/clinical.js';
import type { ExercisePlan, SafetyAlert, Session } from '../shared/demo.js';
import { MetricLanes } from './charts';
import { Icon } from './icon';
import { compactDate, equipmentInfo, heartRateCoverageLabel, weekday } from './sessionAnalytics';
import { Badge } from './ui';

export type SessionInspectModalProps = {
  session: Session;
  plan: ExercisePlan | null;
  alerts: SafetyAlert[];
  crossChecks: MedicationCrossCheck[];
  onClose: () => void;
  onJumpToTimeline?: (sessionId: string) => void;
};

export function SessionInspectModal({
  session,
  plan,
  alerts,
  crossChecks,
  onClose,
  onJumpToTimeline,
}: SessionInspectModalProps) {
  const [showAllLanes, setShowAllLanes] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const relatedAlerts = alerts.filter((item) => item.sessionId === session.id);
  const relatedCrossChecks = crossChecks.filter((item) => item.sessionIds.includes(session.id));
  const lanes = showAllLanes
    ? (['bpm', 'spo2', 'watts', 'mets', 'rpm', 'resistance'] as const)
    : (['bpm', 'spo2', 'watts', 'mets'] as const);

  const dSbp = session.before && session.after ? session.after.systolic - session.before.systolic : null;
  const dDbp = session.before && session.after ? session.after.diastolic - session.before.diastolic : null;
  const dSpo2 = session.before && session.after ? session.after.spo2 - session.before.spo2 : null;

  return (
    <div
      className="session-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="session-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-modal-title"
      >
        <header className="session-modal__head">
          <div>
            <h3 id="session-modal-title">
              {compactDate(session.date)}（{weekday(session.date)}）{session.time}・{equipmentInfo[session.equipment].label}（{session.id}）
            </h3>
            <p className="muted">
              {session.source || '來源未提供'}・{session.conditions || '標準模式'}
            </p>
          </div>
          <button type="button" className="clinical-toggle" onClick={onClose} aria-label="關閉場次檢視">
            <Icon name="close" size={16} />關閉
          </button>
        </header>

        <div className="session-modal__body">
          <div className="clinical-session-meta">
            <Badge tone="neutral">{session.durationMinutes} / {session.targetMinutes} 分</Badge>
            <Badge tone="neutral">平均 {session.avgMets} METs</Badge>
            <Badge tone="neutral">作功 {session.workKj} kJ</Badge>
            <Badge tone={session.rpe >= 7 ? 'amber' : 'neutral'}>RPE {session.rpe}/10</Badge>
            <Badge tone={session.gap ? 'amber' : 'teal'}>{heartRateCoverageLabel(session)}</Badge>
            {session.peakBpm !== null && (
              <Badge tone={plan && session.peakBpm > plan.bpmCeiling ? 'red' : 'neutral'}>
                最高心率 {session.peakBpm} bpm{plan ? `（上限 ${plan.bpmCeiling}）` : ''}
              </Badge>
            )}
            {session.stoppedEarly && (
              <Badge tone="red">
                {session.stopReason === 'heart-rate' ? '心率超限提前中止' : session.stopReason === 'fatigue' ? '自述疲累中止' : '提前中止'}
              </Badge>
            )}
          </div>

          {session.selfReport && (
            <div className="session-modal__callout session-modal__callout--warn">
              <strong>自述：</strong>「{session.selfReport}」
            </div>
          )}

          {session.gap && (
            <div className="session-modal__callout">
              <strong>缺測（未補值）：</strong>第 {session.gap.fromMinute}–{session.gap.toMinute} 分（共 {session.missingMinutes} 分）。
            </div>
          )}

          {relatedAlerts.length > 0 && (
            <div className="session-modal__group">
              <h4>本場安全事件（{relatedAlerts.length}）</h4>
              <ul className="attention-list">
                {relatedAlerts.map((alert) => (
                  <li key={alert.id} className={`attention-list__item attention-list__item--${alert.level === 'stop' ? 'red' : 'amber'}`}>
                    <strong>{alert.title}</strong>
                    <p>{alert.detail}</p>
                    <small>{alert.resolution}</small>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {relatedCrossChecks.length > 0 && (
            <div className="session-modal__group">
              <h4>用藥交叉提醒（{relatedCrossChecks.length}）</h4>
              <ul className="medication-panel__checks">
                {relatedCrossChecks.map((check) => (
                  <li key={check.id} className={`medication-check medication-check--${check.severity}`}>
                    <div>
                      <strong>{check.title}</strong>
                      <p>{check.detail}</p>
                      <small className="muted">居服觀察提醒：{check.caregiverNote}</small>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="session-modal__group">
            <div className="session-modal__subhead">
              <h4>逐分鐘生理紀錄</h4>
              <button
                type="button"
                className="clinical-toggle"
                aria-pressed={showAllLanes}
                onClick={() => setShowAllLanes((prev) => !prev)}
              >
                {showAllLanes ? '精簡 4 軌' : '踏頻／阻力'}
              </button>
            </div>
            {session.samples.length > 0 ? (
              <MetricLanes session={session} lanes={[...lanes]} ceiling={plan?.bpmCeiling} laneHeight={58} />
            ) : (
              <p className="muted">本場無逐分鐘設備資料（不補值）。</p>
            )}
          </div>

          {(session.before || session.after) && (
            <div className="session-modal__group">
              <h4>運動前後血壓與血氧</h4>
              <div className="session-modal__vitals">
                <div>
                  <small>運動前</small>
                  <strong>
                    {session.before ? `${session.before.systolic}/${session.before.diastolic} mmHg` : '未量測'}
                  </strong>
                  <span>{session.before ? `心跳 ${session.before.bpm} bpm・血氧 ${session.before.spo2}%` : '—'}</span>
                </div>
                <div>
                  <small>運動後</small>
                  <strong>
                    {session.after ? `${session.after.systolic}/${session.after.diastolic} mmHg` : '未量測'}
                  </strong>
                  <span>{session.after ? `心跳 ${session.after.bpm} bpm・血氧 ${session.after.spo2}%` : '—'}</span>
                </div>
                <div>
                  <small>前後變化</small>
                  <strong>
                    {dSbp !== null && dDbp !== null
                      ? `Δ ${dSbp >= 0 ? '+' : ''}${dSbp}/${dDbp >= 0 ? '+' : ''}${dDbp} mmHg`
                      : '—'}
                  </strong>
                  <span>{dSpo2 !== null ? `血氧 ${dSpo2 >= 0 ? '+' : ''}${dSpo2}%` : '—'}</span>
                </div>
              </div>
            </div>
          )}

          {session.strength.length > 0 && (
            <div className="session-modal__group">
              <h4>重訓向心／離心</h4>
              <div className="table-wrap">
                <table className="sessions-table">
                  <thead>
                    <tr><th>動作</th><th>組×次</th><th>向心（推出）</th><th>離心（收回）</th><th>離心／向心比</th></tr>
                  </thead>
                  <tbody>
                    {session.strength.map((item) => (
                      <tr key={item.exercise}>
                        <th scope="row">{item.exercise}</th>
                        <td>{item.sets} × {item.reps}</td>
                        <td>{item.concentricKg} kg</td>
                        <td>{item.eccentricKg} kg</td>
                        <td>{(item.eccentricKg / Math.max(0.1, item.concentricKg)).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <footer className="session-modal__foot">
          {onJumpToTimeline && (
            <button
              type="button"
              className="button button--outline"
              onClick={() => {
                onJumpToTimeline(session.id);
                onClose();
              }}
            >
              前往主頁時間軸
            </button>
          )}
          <button type="button" className="button button--primary" onClick={onClose}>
            關閉
          </button>
        </footer>
      </div>
    </div>
  );
}
