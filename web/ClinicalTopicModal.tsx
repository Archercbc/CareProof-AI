import { useMemo, useState } from 'react';
import type { AuthorizedSnapshot } from '../shared/access.js';
import type { MedicationCrossCheck } from '../shared/clinical.js';
import type { ExercisePlan, Session } from '../shared/demo.js';
import { MetricLanes } from './charts';
import { Icon } from './icon';
import { compactDate, equipmentInfo, heartRateCoverageLabel, latestFirst, weekday } from './sessionAnalytics';
import { Badge } from './ui';

export type ClinicalTopicKind = 'alerts' | 'vitals' | 'strength';

export type ClinicalTopicModalProps = {
  topic: ClinicalTopicKind;
  snapshot: AuthorizedSnapshot;
  crossChecks: MedicationCrossCheck[];
  initialSessionId?: string;
  onClose: () => void;
  onJumpToTimeline: (sessionId: string) => void;
};

function overCeilingReadings(session: Session, plan: ExercisePlan | null) {
  if (!plan) return 0;
  return session.samples.filter((sample) => sample.bpm !== null && sample.bpm > plan.bpmCeiling).length;
}

function isHeartRateStop(session: Session, plan: ExercisePlan | null) {
  if (!session.stoppedEarly) return false;
  if (session.stopReason) return session.stopReason === 'heart-rate';
  return Boolean(plan && ((session.peakBpm ?? 0) > plan.bpmCeiling || overCeilingReadings(session, plan) > 0));
}

function formatSigned(value: number, suffix = '') {
  return `${value > 0 ? '+' : ''}${value}${suffix}`;
}

const topicMeta: Record<ClinicalTopicKind, { title: string; emptyText: string }> = {
  alerts: {
    title: '超上限與缺測場次',
    emptyText: '目前無心率超上限、缺測或提前中止場次。',
  },
  vitals: {
    title: '血壓與血氧反應',
    emptyText: '目前無完整運動前後血壓與血氧配對紀錄（不補值）。',
  },
  strength: {
    title: '數位重訓向心／離心',
    emptyText: '目前無數位重訓紀錄。',
  },
};

export function ClinicalTopicModal({
  topic,
  snapshot,
  crossChecks,
  initialSessionId,
  onClose,
  onJumpToTimeline,
}: ClinicalTopicModalProps) {
  const plan = snapshot.plan;
  const ordered = useMemo(() => latestFirst(snapshot.sessions), [snapshot.sessions]);
  const alertSessionIds = useMemo(
    () => new Set(snapshot.alerts.map((alert) => alert.sessionId).filter(Boolean)),
    [snapshot.alerts],
  );

  const relevantSessions = useMemo(() => {
    if (topic === 'alerts') {
      return ordered.filter((session) => (
        overCeilingReadings(session, plan) > 0
        || Boolean(plan && (session.peakBpm ?? 0) > plan.bpmCeiling)
        || session.missingMinutes > 0
        || session.stoppedEarly
        || alertSessionIds.has(session.id)
      ));
    }
    if (topic === 'vitals') {
      return ordered.filter((session) => Boolean(session.before && session.after)).slice(0, 10);
    }
    return ordered.filter((session) => session.strength.length > 0).slice(0, 8);
  }, [topic, ordered, plan, alertSessionIds]);

  const defaultSelectedId = useMemo(() => {
    if (initialSessionId && relevantSessions.some((item) => item.id === initialSessionId)) {
      return initialSessionId;
    }
    return relevantSessions[0]?.id ?? null;
  }, [initialSessionId, relevantSessions]);

  const [selectedId, setSelectedId] = useState<string | null>(defaultSelectedId);
  const [showAllLanes, setShowAllLanes] = useState(false);

  const selected = relevantSessions.find((item) => item.id === selectedId) ?? relevantSessions[0] ?? null;
  const meta = topicMeta[topic];

  const totalPairedVitals = useMemo(
    () => ordered.filter((session) => Boolean(session.before && session.after)).length,
    [ordered],
  );

  const relatedAlerts = selected ? snapshot.alerts.filter((item) => item.sessionId === selected.id) : [];
  const relatedCrossChecks = selected ? crossChecks.filter((item) => item.sessionIds.includes(selected.id)) : [];
  const lanes = showAllLanes
    ? (['bpm', 'spo2', 'watts', 'mets', 'rpm', 'resistance'] as const)
    : (['bpm', 'spo2', 'watts', 'mets'] as const);

  const dSbp = selected?.before && selected.after ? selected.after.systolic - selected.before.systolic : null;
  const dDbp = selected?.before && selected.after ? selected.after.diastolic - selected.before.diastolic : null;
  const dSpo2 = selected?.before && selected.after ? selected.after.spo2 - selected.before.spo2 : null;

  const countText = topic === 'vitals' && totalPairedVitals > relevantSessions.length
    ? `近 ${relevantSessions.length} / ${totalPairedVitals} 場`
    : `共 ${relevantSessions.length} 場`;

  return (
    <div
      className="session-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="session-modal session-modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="clinical-topic-modal-title"
      >
        <header className="session-modal__head">
          <div>
            <h3 id="clinical-topic-modal-title">{meta.title}</h3>
            <p className="muted">
              {snapshot.person.name}（{snapshot.person.id}）・{countText}
            </p>
          </div>
          <button type="button" className="clinical-toggle" onClick={onClose} aria-label="關閉">
            <Icon name="close" size={16} />關閉
          </button>
        </header>

        <div className="session-modal__body">
          {relevantSessions.length === 0 ? (
            <div className="session-modal__callout">
              <p style={{ margin: 0 }}>{meta.emptyText}</p>
            </div>
          ) : (
            <>
              {topic === 'alerts' && (
                <div className="topic-card-list" role="listbox" aria-label="異常與缺測場次清單">
                  {relevantSessions.map((session) => {
                    const overMin = overCeilingReadings(session, plan);
                    const isOver = overMin > 0 || Boolean(plan && (session.peakBpm ?? 0) > plan.bpmCeiling);
                    const hrStop = isHeartRateStop(session, plan);
                    const active = selected?.id === session.id;
                    const severityClass = hrStop || isOver ? 'topic-card--red' : 'topic-card--amber';
                    return (
                      <button
                        key={session.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`topic-card ${severityClass}${active ? ' topic-card--selected' : ''}`}
                        onClick={() => setSelectedId(session.id)}
                      >
                        <div className="topic-card__head">
                          <div className="topic-card__title">
                            <span className={active ? 'topic-card__dot topic-card__dot--active' : 'topic-card__dot'} aria-hidden="true" />
                            <strong>{compactDate(session.date)}（{weekday(session.date)}）</strong>
                            <span className="topic-card__id">{session.id}</span>
                            <span className="topic-card__equip">{equipmentInfo[session.equipment].label}</span>
                          </div>
                          <div className="topic-card__right">
                            {hrStop && <Badge tone="red">心率超限中止</Badge>}
                            {session.stoppedEarly && !hrStop && (
                              <Badge tone="amber">{session.stopReason === 'fatigue' ? '疲累中止' : '提前中止'}</Badge>
                            )}
                            {session.missingMinutes > 0 && <Badge tone="amber">缺測 {session.missingMinutes} 分</Badge>}
                            {!session.stoppedEarly && isOver && <Badge tone="red">超上限 {overMin} 分</Badge>}
                            {alertSessionIds.has(session.id) && !session.stoppedEarly && !isOver && session.missingMinutes === 0 && (
                              <Badge tone="amber">安全留意</Badge>
                            )}
                            {active && <Badge tone="teal">檢視中</Badge>}
                          </div>
                        </div>
                        <div className="topic-alert-metrics">
                          <span>
                            <small>最高心率</small>
                            <strong className={isOver ? 'topic-val--red' : undefined}>
                              {session.peakBpm !== null ? `${session.peakBpm} bpm` : '缺測'}
                            </strong>
                            {plan && <small>（上限 {plan.bpmCeiling}）</small>}
                          </span>
                          <span>
                            <small>超上限</small>
                            <strong className={overMin > 0 ? 'topic-val--red' : undefined}>{overMin} 分</strong>
                          </span>
                          <span>
                            <small>缺測</small>
                            <strong className={session.missingMinutes > 0 ? 'topic-val--amber' : undefined}>
                              {session.missingMinutes} 分
                            </strong>
                          </span>
                          <span>
                            <small>自覺費力</small>
                            <strong>RPE {session.rpe}/10</strong>
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {topic === 'vitals' && (
                <div className="topic-vitals-wrap">
                  <table className="topic-vitals-table">
                    <thead>
                      <tr>
                        <th>場次</th>
                        <th>器材</th>
                        <th>運動前</th>
                        <th>運動後</th>
                        <th>收縮壓／血氧變化</th>
                        <th aria-label="檢視狀態" />
                      </tr>
                    </thead>
                    <tbody>
                      {relevantSessions.map((session) => {
                        const before = session.before!;
                        const after = session.after!;
                        const deltaSbp = after.systolic - before.systolic;
                        const deltaDbp = after.diastolic - before.diastolic;
                        const deltaSpo2 = after.spo2 - before.spo2;
                        const active = selected?.id === session.id;
                        const sbpTone = after.systolic >= 140 ? 'red' : deltaSbp <= -10 ? 'amber' : 'neutral';
                        return (
                          <tr
                            key={session.id}
                            className={active ? 'topic-row topic-row--selected' : 'topic-row'}
                            aria-selected={active}
                            onClick={() => setSelectedId(session.id)}
                          >
                            <td>
                              <button
                                type="button"
                                className="topic-row__trigger"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSelectedId(session.id);
                                }}
                              >
                                <span className={active ? 'topic-card__dot topic-card__dot--active' : 'topic-card__dot'} aria-hidden="true" />
                                <span>
                                  <strong>{compactDate(session.date)}（{weekday(session.date)}）</strong>
                                  <small>{session.id}</small>
                                </span>
                              </button>
                            </td>
                            <td>{equipmentInfo[session.equipment].label}</td>
                            <td>
                              <div className="topic-vital-cell">
                                <strong>{before.systolic}/{before.diastolic}</strong>
                                <small>SpO₂ {before.spo2}%</small>
                              </div>
                            </td>
                            <td>
                              <div className="topic-vital-cell">
                                <strong>{after.systolic}/{after.diastolic}</strong>
                                <small>SpO₂ {after.spo2}%</small>
                              </div>
                            </td>
                            <td>
                              <div className="topic-vital-delta">
                                <Badge tone={sbpTone}>
                                  {formatSigned(deltaSbp)}/{formatSigned(deltaDbp)} mmHg
                                </Badge>
                                <small>SpO₂ {formatSigned(deltaSpo2, '%')}</small>
                              </div>
                            </td>
                            <td className="topic-vitals-table__state">
                              {active ? <Badge tone="teal">檢視中</Badge> : <span className="topic-pick-hint">檢視</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {topic === 'strength' && (
                <div className="topic-card-list" role="listbox" aria-label="數位重訓場次清單">
                  {relevantSessions.map((session) => {
                    const active = selected?.id === session.id;
                    return (
                      <button
                        key={session.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={active ? 'topic-card topic-card--selected' : 'topic-card'}
                        onClick={() => setSelectedId(session.id)}
                      >
                        <div className="topic-card__head">
                          <div className="topic-card__title">
                            <span className={active ? 'topic-card__dot topic-card__dot--active' : 'topic-card__dot'} aria-hidden="true" />
                            <strong>{compactDate(session.date)}（{weekday(session.date)}）</strong>
                            <span className="topic-card__id">{session.id}</span>
                          </div>
                          <div className="topic-card__right">
                            <span className="topic-card__meta">RPE {session.rpe}・{session.workKj} kJ</span>
                            {active && <Badge tone="teal">檢視中</Badge>}
                          </div>
                        </div>
                        <div className="topic-strength-grid">
                          {session.strength.map((set, idx) => {
                            const ratio = (set.eccentricKg / Math.max(0.1, set.concentricKg)).toFixed(2);
                            return (
                              <div key={`${session.id}-${set.exercise}-${idx}`} className="topic-strength-cell">
                                <div className="topic-strength-cell__top">
                                  <strong>{set.exercise}</strong>
                                  <span>{set.sets}×{set.reps}</span>
                                </div>
                                <div className="topic-strength-cell__bot">
                                  <span>向心 {set.concentricKg} ／ 離心 {set.eccentricKg} kg</span>
                                  <Badge tone="teal">比 {ratio}</Badge>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {selected && (
                <section className="topic-modal__detail" aria-label="選定場次明細">
                  <div className="session-modal__subhead">
                    <h4>
                      {compactDate(selected.date)}（{weekday(selected.date)}）{selected.time}・{equipmentInfo[selected.equipment].label}（{selected.id}）
                    </h4>
                    {selected.samples.length > 0 && (
                      <button
                        type="button"
                        className="clinical-toggle"
                        aria-expanded={showAllLanes}
                        onClick={() => setShowAllLanes((prev) => !prev)}
                      >
                        {showAllLanes ? '精簡 4 軌' : '踏頻／阻力'}
                      </button>
                    )}
                  </div>

                  <div className="clinical-session-meta">
                    <Badge tone="neutral">{selected.durationMinutes}/{selected.targetMinutes} 分</Badge>
                    <Badge tone="neutral">{selected.avgMets} METs</Badge>
                    <Badge tone="neutral">{selected.workKj} kJ</Badge>
                    <Badge tone={selected.rpe >= 7 ? 'amber' : 'neutral'}>RPE {selected.rpe}/10</Badge>
                    <Badge tone={selected.gap ? 'amber' : 'teal'}>{heartRateCoverageLabel(selected)}</Badge>
                    {selected.peakBpm !== null && (
                      <Badge tone={plan && selected.peakBpm > plan.bpmCeiling ? 'red' : 'neutral'}>
                        最高 {selected.peakBpm} bpm{plan ? `（上限 ${plan.bpmCeiling}）` : ''}
                      </Badge>
                    )}
                    {selected.stoppedEarly && (
                      <Badge tone="red">
                        {isHeartRateStop(selected, plan) ? '心率超限中止' : selected.stopReason === 'fatigue' ? '疲累中止' : '提前中止'}
                      </Badge>
                    )}
                  </div>

                  {selected.selfReport && (
                    <div className="session-modal__callout session-modal__callout--warn">
                      <strong>自述：</strong>「{selected.selfReport}」
                    </div>
                  )}

                  {selected.gap && (
                    <div className="session-modal__callout">
                      <strong>缺測（未補值）：</strong>第 {selected.gap.fromMinute}–{selected.gap.toMinute} 分（共 {selected.missingMinutes} 分）。
                    </div>
                  )}

                  {relatedAlerts.length > 0 && (
                    <ul className="attention-list">
                      {relatedAlerts.map((alert) => (
                        <li key={alert.id} className={`attention-list__item attention-list__item--${alert.level === 'stop' ? 'red' : 'amber'}`}>
                          <strong>{alert.title}</strong>
                          <p>{alert.detail}</p>
                          <small>{alert.resolution}</small>
                        </li>
                      ))}
                    </ul>
                  )}

                  {relatedCrossChecks.length > 0 && (
                    <div className="session-modal__group">
                      <h4>用藥交叉提醒（{relatedCrossChecks.length}）</h4>
                      {relatedCrossChecks.map((check) => (
                        <div key={check.ruleCode} className={`medication-check medication-check--${check.severity}`}>
                          <strong>{check.title}</strong>
                          <p>{check.detail}</p>
                        </div>
                      ))}
                    </div>
                  )}

                  {selected.before && selected.after && (
                    <div className="session-modal__vitals">
                      <div>
                        <small>運動前</small>
                        <strong>{selected.before.systolic}/{selected.before.diastolic} mmHg</strong>
                        <span>SpO₂ {selected.before.spo2}%</span>
                      </div>
                      <div>
                        <small>運動後</small>
                        <strong>{selected.after.systolic}/{selected.after.diastolic} mmHg</strong>
                        <span>SpO₂ {selected.after.spo2}%</span>
                      </div>
                      <div>
                        <small>變化</small>
                        <strong>Δ {formatSigned(dSbp ?? 0)}/{formatSigned(dDbp ?? 0)} mmHg</strong>
                        <span>SpO₂ {formatSigned(dSpo2 ?? 0, '%')}</span>
                      </div>
                    </div>
                  )}

                  {selected.samples.length > 0 && (
                    <MetricLanes session={selected} ceiling={plan?.bpmCeiling} lanes={[...lanes]} laneHeight={58} />
                  )}
                </section>
              )}
            </>
          )}
        </div>

        <footer className="session-modal__foot">
          {selected && (
            <button
              type="button"
              className="button button--outline"
              onClick={() => onJumpToTimeline(selected.id)}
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
