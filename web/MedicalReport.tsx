import { scopeLabels, type AuthorizedSnapshot, type Link } from '../shared/access.js';
import { buildClinicalIndicatorReport } from '../shared/clinicalIndicators.js';
import type { Equipment, Session } from '../shared/demo.js';
import { buildMedicationContext } from '../shared/medications.js';
import { ClinicalIndicatorsCard } from './ClinicalIndicatorsCard';
import { MedicationPanel } from './MedicationPanel';
import { ZoneBar } from './charts';
import { Icon } from './icon';
import {
  compactDate,
  equipmentInfo,
  latestFirst,
  planSummary,
  selectPlanScopeSessions,
  summarizeSessionStats,
} from './sessionAnalytics';
import { qualityLabels } from './WorkflowViews';
import { Badge, displayTime } from './ui';

const reviewTime = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei' });

const equipmentOrder: Equipment[] = ['cycle', 'arm', 'strength'];

function bpCell(session: Session) {
  if (!session.before && !session.after) return '未量測';
  const before = session.before ? `${session.before.systolic}/${session.before.diastolic}` : '—';
  const after = session.after ? `${session.after.systolic}/${session.after.diastolic}` : '—';
  const delta = session.before && session.after ? session.after.systolic - session.before.systolic : null;
  return `${before} → ${after}${delta !== null ? ` (${delta >= 0 ? `+${delta}` : delta})` : ''}`;
}

function spo2Cell(session: Session) {
  if (!session.before && !session.after) return '—';
  return `${session.before?.spo2 ?? '—'}% → ${session.after?.spo2 ?? '—'}%`;
}

function diffText(before: number, after: number, unit: string) {
  const diff = Math.round((after - before) * 10) / 10;
  return `${diff > 0 ? '+' : ''}${diff} ${unit}`;
}

export function MedicalReport({ snapshot, link, onOpenClinical, onOpenLedger }: {
  snapshot: AuthorizedSnapshot;
  link?: Link;
  onOpenClinical: () => void;
  onOpenLedger: () => void;
}) {
  const ordered = latestFirst(snapshot.sessions).reverse();
  const plan = snapshot.plan;
  const medicationContext = buildMedicationContext(snapshot);
  const indicatorReport = buildClinicalIndicatorReport(snapshot, { medicationContext });
  const period = planSummary(ordered, plan);
  const scope = selectPlanScopeSessions(ordered, plan);
  const stats = summarizeSessionStats(scope.sessions, plan);
  const scopeRangeLabel = scope.sessions.length
    ? `${compactDate(scope.sessions[0].date)}–${compactDate(scope.sessions.at(-1)!.date)}`
    : '';
  const statsScopeText = scope.scope === 'plan'
    ? `統計範圍：本期計畫（${scopeRangeLabel}，共 ${stats.count} 場）${scope.prePlanCount > 0 ? `・下方明細另含計畫前 ${scope.prePlanCount} 場歷史紀錄` : ''}`
    : `統計範圍：全紀錄（尚無本期計畫場次，共 ${stats.count} 場）`;
  const [beforeBase, afterBase] = snapshot.baselines;
  const strengthSessions = ordered.filter((item) => item.strength.length > 0);
  const reviews = snapshot.reviews ?? [];
  const latestVersion = snapshot.versions[0];
  const dateRange = ordered.length
    ? `${displayTime(ordered[0].date)} – ${displayTime(ordered.at(-1)!.date)}`
    : '尚無運動紀錄';

  return (
    <article className="medical-report card">
      <header className="medical-report__head">
        <div>
          <p className="eyebrow">CareProof AI 醫療回診專業報表・涵蓋期間 {dateRange}</p>
          <h2>{snapshot.person.name}（{snapshot.person.id}）居家數位運動臨床彙整報告</h2>
          <p className="medical-report__sub">
            {snapshot.person.age} 歲・身高 {snapshot.person.heightCm} cm・臨床背景：{snapshot.person.condition}
          </p>
        </div>
        <div className="medical-report__actions">
          <button type="button" className="button button--primary" onClick={() => window.print()}>
            <Icon name="download" size={16} />列印 / 存成 PDF
          </button>
          <button type="button" className="button button--outline" onClick={onOpenClinical}>返回臨床摘要</button>
          <button type="button" className="button button--outline" onClick={onOpenLedger}>來源與版本查驗</button>
        </div>
      </header>

      <div className="medical-report__notice">
        <strong>資料原則與臨床邊界：</strong>
        本報告由專業資料 Agent 依個案有效授權自動彙整，嚴守<strong>「缺測不補值、不同器材不混比、原文與補登分版本保存」</strong>；內容僅供醫療專業人員回診評估參考，<strong>不取代臨床診斷、不開立亦不調整運動處方</strong>。
      </div>

      {/* 區塊一：現行核定處方與授權 */}
      <section className="medical-report__section">
        <h3>一、現行核定運動安排與授權範圍</h3>
        <div className="medical-report__meta-grid">
          <dl className="medical-kv">
            <div><dt>核定單位／醫師</dt><dd>{plan?.confirmedBy ?? '尚未登錄'}</dd></div>
            <div><dt>安排頻率與時長</dt><dd>{plan ? `每週 ${plan.weeklySessions} 次・每次 ${plan.minutesPerSession} 分鐘` : '—'}</dd></div>
            <div><dt>目標強度與心率上限</dt><dd>{plan ? `${plan.metsLow}–${plan.metsHigh} METs・心率上限 ${plan.bpmCeiling} bpm` : '—'}</dd></div>
            <div><dt>臨床備註</dt><dd>{plan?.note ?? '—'}</dd></div>
          </dl>
          <dl className="medical-kv">
            <div><dt>資料授權狀態</dt><dd>{link ? `${link.status === 'active' ? '有效授權' : link.status}（到期：${displayTime(link.expiresAt.slice(0, 10))}）` : '醫療授權查閱中'}</dd></div>
            <div><dt>授權範圍</dt><dd>{link ? link.scopes.map((scope) => scopeLabels[scope]).join('、') : '依現行醫療授權範圍'}</dd></div>
            <div><dt>最新紀錄版本</dt><dd>{latestVersion ? `${latestVersion.id}（${latestVersion.time}）` : '尚無版本鏈'}</dd></div>
            <div><dt>已留存具名覆核</dt><dd>{reviews.length} 筆</dd></div>
          </dl>
        </div>
      </section>

      {/* 區塊二：遵從度、強度分佈與依器材分群之全場次明細 */}
      <section className="medical-report__section">
        <h3>二、運動遵從度、強度分佈與全場次生理明細（依器材分群）</h3>
        <p className="muted">{statsScopeText}</p>
        <dl className="stat-grid">
          <div className="stat"><dt>本期次數完成率</dt><dd>{period.percent ?? '—'}<small>{period.percent === null ? '' : `%（${period.sessions.length} 場 / ${period.targetSessions} 場）`}</small></dd></div>
          <div className="stat"><dt>累計運動時間</dt><dd>{stats.totalMinutes}<small>分鐘</small></dd></div>
          <div className="stat"><dt>目標強度時間比</dt><dd>{stats.targetZonePercent}<small>%</small></dd></div>
          <div className="stat"><dt>累計作功</dt><dd>{stats.totalWorkKj}<small>kJ</small></dd></div>
          <div className="stat stat--warn"><dt>超心率上限</dt><dd>{stats.overReadings}<small>筆（{stats.overSessionCount} 場）</small></dd></div>
          <div className="stat"><dt>心率缺測</dt><dd>{stats.gapSessionCount}<small>場・{stats.totalGapMinutes} 分</small></dd></div>
        </dl>
        {plan && <div className="clinical-zone-wrap"><ZoneBar zones={stats.zones} low={plan.metsLow} high={plan.metsHigh} /></div>}

        {equipmentOrder.map((eq) => {
          const group = ordered.filter((item) => item.equipment === eq);
          if (!group.length) return null;
          return (
            <div key={eq} className="medical-report__group">
              <h4>{equipmentInfo[eq].label}（共 {group.length} 場・不與其他器材混比）</h4>
              <div className="table-wrap">
                <table className="sessions-table medical-table">
                  <thead>
                    <tr>
                      <th>日期 / 場次</th>
                      <th>時間（分）</th>
                      <th>心率（均/高）</th>
                      <th>METs / 作功</th>
                      <th>RPE</th>
                      <th>運動前→後血壓（ΔSBP）</th>
                      <th>血氧 SpO2</th>
                      <th>缺測 / 狀態</th>
                      <th>來源與條件</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.map((item) => (
                      <tr key={item.id}>
                        <th scope="row">
                          {compactDate(item.date)} {item.time}
                          {plan && item.date < plan.startDate && <> <Badge tone="neutral">計畫前</Badge></>}
                          <br /><small>{item.id}</small>
                        </th>
                        <td>{item.durationMinutes} / {item.targetMinutes}</td>
                        <td>{item.avgBpm ?? '—'} / <strong>{item.peakBpm ?? '—'}</strong></td>
                        <td>{item.avgMets} METs<br /><small>{item.workKj} kJ</small></td>
                        <td>{item.rpe}/10</td>
                        <td>{bpCell(item)}</td>
                        <td>{spo2Cell(item)}</td>
                        <td>
                          {item.stoppedEarly && <Badge tone="red">提前中止</Badge>}
                          {item.missingMinutes > 0 ? <Badge tone="amber">缺 {item.missingMinutes} 分</Badge> : !item.stoppedEarly ? <Badge tone="teal">完整</Badge> : null}
                        </td>
                        <td><small>{item.source || '未提供'}<br />{item.conditions || '—'}</small></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}

        {strengthSessions.length > 0 && (
          <div className="medical-report__group">
            <h4>數位重訓向心／離心負荷明細</h4>
            <div className="table-wrap">
              <table className="sessions-table medical-table">
                <thead><tr><th>日期 / 場次</th><th>動作</th><th>組×次</th><th>向心（推出）</th><th>離心（收回）</th><th>離心／向心比</th></tr></thead>
                <tbody>
                  {strengthSessions.flatMap((session) => session.strength.map((set) => (
                    <tr key={`${session.id}-${set.exercise}`}>
                      <th scope="row">{compactDate(session.date)}・{session.id}</th>
                      <td>{set.exercise}</td>
                      <td>{set.sets} × {set.reps}</td>
                      <td>{set.concentricKg} kg</td>
                      <td>{set.eccentricKg} kg</td>
                      <td>{(set.eccentricKg / Math.max(0.1, set.concentricKg)).toFixed(2)}</td>
                    </tr>
                  )))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* 區塊三：體適能與身體組成前後測 */}
      <section className="medical-report__section">
        <h3>三、體適能與身體組成前後測客觀對照</h3>
        {beforeBase && afterBase ? (
          <div className="table-wrap">
            <table className="sessions-table medical-table">
              <thead>
                <tr>
                  <th>評估項目</th>
                  <th>前測（{beforeBase.date}）</th>
                  <th>後測（{afterBase.date}）</th>
                  <th>變化量</th>
                  <th>量測來源</th>
                </tr>
              </thead>
              <tbody>
                <tr><th scope="row">握力（肌少症參考）</th><td>{beforeBase.gripKg} kg</td><td>{afterBase.gripKg} kg</td><td><strong>{diffText(beforeBase.gripKg, afterBase.gripKg, 'kg')}</strong></td><td>{afterBase.source}</td></tr>
                <tr><th scope="row">最大攝氧量 VO2max</th><td>{beforeBase.vo2max} ml/kg/min</td><td>{afterBase.vo2max} ml/kg/min</td><td><strong>{diffText(beforeBase.vo2max, afterBase.vo2max, '')}</strong></td><td>{afterBase.source}</td></tr>
                <tr><th scope="row">30 秒坐站（下肢肌力）</th><td>{beforeBase.sitToStand} 次</td><td>{afterBase.sitToStand} 次</td><td><strong>{diffText(beforeBase.sitToStand, afterBase.sitToStand, '次')}</strong></td><td>{afterBase.source}</td></tr>
                <tr><th scope="row">骨骼肌重</th><td>{beforeBase.muscleKg} kg</td><td>{afterBase.muscleKg} kg</td><td><strong>{diffText(beforeBase.muscleKg, afterBase.muscleKg, 'kg')}</strong></td><td>{afterBase.source}</td></tr>
                <tr><th scope="row">體脂率</th><td>{beforeBase.bodyFatPct}%</td><td>{afterBase.bodyFatPct}%</td><td><strong>{diffText(beforeBase.bodyFatPct, afterBase.bodyFatPct, '%')}</strong></td><td>{afterBase.source}</td></tr>
                <tr><th scope="row">體重</th><td>{beforeBase.weightKg} kg</td><td>{afterBase.weightKg} kg</td><td><strong>{diffText(beforeBase.weightKg, afterBase.weightKg, 'kg')}</strong></td><td>{afterBase.source}</td></tr>
                <tr><th scope="row">安靜心率</th><td>{beforeBase.restingBpm} bpm</td><td>{afterBase.restingBpm} bpm</td><td><strong>{diffText(beforeBase.restingBpm, afterBase.restingBpm, 'bpm')}</strong></td><td>{afterBase.source}</td></tr>
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">本個案尚無完整前後測評估紀錄（系統不自動推估補值）。</p>
        )}
      </section>

      {/* 區塊四：跨專業交班、安全事件與資料品質稽核 */}
      <section className="medical-report__section">
        <h3>四、安全事件、跨專業照護時間軸與進件資料品質</h3>
        <div className="medical-report__two-col">
          <div>
            <h4>安全警示與處置清冊（{snapshot.alerts.length} 筆）</h4>
            {snapshot.alerts.length ? (
              <ul className="attention-list">
                {snapshot.alerts.map((alert) => (
                  <li key={alert.id} className={`attention-list__item attention-list__item--${alert.level === 'stop' ? 'red' : 'amber'}`}>
                    <strong>{compactDate(alert.time.slice(0, 10))}・{alert.title}（{alert.sessionId}）</strong>
                    <p>{alert.detail}</p>
                    <small>規則：{alert.rule || '—'}｜通知：{alert.notified}｜處置：{alert.resolution}</small>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">無觸發之停止或異常警示。</p>}
          </div>
          <div>
            <h4>跨角色照護歷程（{snapshot.timeline.length} 筆）</h4>
            {snapshot.timeline.length ? (
              <ol className="medical-timeline">
                {snapshot.timeline.map((item) => (
                  <li key={item.id}>
                    <time>{item.time}</time>
                    <strong>{item.actor}・{item.title}</strong>
                    <p>{item.detail}</p>
                  </li>
                ))}
              </ol>
            ) : <p className="muted">尚無跨角色交班時間軸紀錄。</p>}
          </div>
        </div>

        <div className="medical-report__group">
          <h4>資料進件品質檢核（{snapshot.intake.length} 筆）與選配感測器揭露</h4>
          {snapshot.intake.length ? (
            <div className="table-wrap">
              <table className="sessions-table medical-table">
                <thead><tr><th>接收時間</th><th>設備</th><th>場次</th><th>品質狀態</th><th>系統處理方式</th><th>呈現規則</th></tr></thead>
                <tbody>
                  {snapshot.intake.map((item) => (
                    <tr key={item.id}>
                      <td>{item.receivedAt}</td>
                      <td>{item.device}</td>
                      <td>{item.sessionId ?? '未對應'}</td>
                      <td><Badge tone={item.check === 'complete' ? 'teal' : item.check === 'unknown-source' ? 'red' : 'amber'}>{qualityLabels[item.check]}</Badge></td>
                      <td>{item.handling}</td>
                      <td>{item.display}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="muted">尚無進件品質稽核明細。</p>}
          <p className="medical-report__sensor-note">
            <strong>選配醫療等級感測器（BST 雙導心電圖 ECG ／ PhysioFlow 心輸出量）：</strong>本個案目前未連結相關選配感測設備，報告不呈現推估值。
          </p>
        </div>
      </section>

      {/* 區塊五：版本鏈、雙層存證憑證與醫療具名覆核 */}
      <section className="medical-report__section">
        <h3>五、版本演進、雙層雜湊存證憑證與醫療具名覆核</h3>
        {snapshot.versions.length ? (
          <div className="table-wrap">
            <table className="sessions-table medical-table">
              <thead><tr><th>版本</th><th>前版</th><th>時間</th><th>登錄角色</th><th>更動說明</th><th>資料層 / 版本層雜湊</th></tr></thead>
              <tbody>
                {snapshot.versions.map((ver) => (
                  <tr key={ver.id}>
                    <th scope="row">{ver.id}</th>
                    <td>{ver.previousId ?? '初版'}</td>
                    <td>{ver.time}</td>
                    <td>{ver.actor}</td>
                    <td>{ver.description}</td>
                    <td><code>資料 {ver.sourceDigest.slice(0, 14)}…</code><br /><code>版本 {ver.versionDigest.slice(0, 14)}…</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">本個案尚無版本鏈紀錄或未包含 version-verify 授權。</p>}

        <div className="medical-report__proof">
          <div>
            <strong>雙層存證與查驗機制（對應 CareProofAnchor 規格）</strong>
            <p>健康原文保存於鏈下，資料層雜湊驗證原始運動取樣是否遭改動，版本層雜湊鎖定前後版本與補登處理者。可於「來源與版本」執行即時雙層防竄改查驗。</p>
          </div>
          <Badge tone={latestVersion ? 'teal' : 'neutral'}>{latestVersion ? `最新版本 ${latestVersion.id} 可查驗` : '待建立版本'}</Badge>
        </div>

        <div className="medical-report__group">
          <h4>醫療人員具名覆核紀錄（{reviews.length} 筆）</h4>
          {reviews.length ? (
            <ul className="review-list">
              {reviews.map((item) => (
                <li key={item.id}>
                  <p>{item.note}</p>
                  <small>{item.author.name}{item.author.organization ? `・${item.author.organization}` : ''}・版本 {item.versionId}・{reviewTime.format(new Date(item.recordedAt))}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">尚無醫療人員具名覆核意見；可至「來源與版本」頁選擇版本並送出具名確認。</p>
          )}
        </div>

        <div className="medical-report__signoff">
          <div><span>審閱醫師／治療師簽章：</span><i /></div>
          <div><span>回診日期：</span><i /></div>
        </div>
      </section>

      {/* 區塊六：臨床指標對照與生活功能幫助 */}
      <section className="medical-report__section">
        <h3>六、臨床指標對照與生活功能幫助（篩檢參考，非診斷）</h3>
        <ClinicalIndicatorsCard report={indicatorReport} audience="medical" />
      </section>

      {/* 區塊七：現行用藥與近 7 日服藥紀錄對照 */}
      <section className="medical-report__section">
        <h3>七、現行用藥、近 7 日服藥紀錄與運動生理交叉對照</h3>
        {medicationContext.logsAuthorized && (
          <p className="muted">
            統計基準：依資料庫已登錄之 {medicationContext.adherence.expectedDoses} 筆紀錄計算（未登錄劑次不自動補值）。
          </p>
        )}
        <MedicationPanel context={medicationContext} printable />
      </section>

      <footer className="medical-report__foot">
        由 CareProof AI 專業資料 Agent 依個案有效授權自動彙整・所有數值皆可追溯至原始設備場次與版本雜湊・本報告不構成醫療診斷或運動處方
      </footer>
    </article>
  );
}
