import { useState } from 'react';
import type { Baseline, DemoSnapshot, Equipment, Session } from '../shared/demo.js';
import { CompareBar, laneInfo, MetricLanes, Sparkline, TrendChart, ZoneBar } from './charts';
import { Icon } from './icon';
import { compactDate, equipmentInfo, heartRateCoverageLabel, latestFirst, weekday, weekStart, weekSummary, zoneMinutes } from './sessionAnalytics';
import { Badge, CardTitle, CountUp, displayTime, Term } from './ui';

type EquipmentFilter = 'all' | Equipment;

const statTerms = {
  mets: 'METs：運動強度的估計值，1 代表坐著休息。由功率與體重依 ACSM 公式推算。',
  work: '運動作功：設備實際記錄的出力總量（千焦耳），可用來比較每場運動量。',
  rpe: '自覺費力：長輩自評的辛苦程度，0 是完全不累，10 是非常累。',
  coverage: '心率覆蓋：這場運動有收到心率資料的時間比例。',
  ratio: '離心／向心比：收回時承受的重量與推出時的比值，離心訓練有助於肌力與控制能力。',
};

function Stat({ label, value, unit, explain, tone }: { label: string; value: string | number; unit?: string; explain?: string; tone?: 'warn' }) {
  return (
    <div className={`stat${tone ? ' stat--warn' : ''}`}>
      <dt>{explain ? <Term explain={explain}>{label}</Term> : label}</dt>
      <dd>{value}{unit && <small>{unit}</small>}</dd>
    </div>
  );
}

function StrengthTable({ session }: { session: Session }) {
  return (
    <div className="table-wrap">
      <table className="sessions-table">
        <thead><tr><th>動作</th><th>組數×次數</th><th>向心（推出）</th><th>離心（收回）</th><th><Term explain={statTerms.ratio}>離心／向心</Term></th></tr></thead>
        <tbody>
          {session.strength.map((item) => {
            const ratio = item.eccentricKg / item.concentricKg;
            return (
              <tr key={item.exercise}>
                <th scope="row">{item.exercise}</th>
                <td>{item.sets} × {item.reps}</td>
                <td><span className="kg-bar"><i style={{ width: `${item.concentricKg * 3}px` }} />{item.concentricKg} kg</span></td>
                <td><span className="kg-bar kg-bar--ecc"><i style={{ width: `${item.eccentricKg * 3}px` }} />{item.eccentricKg} kg</span></td>
                <td>{ratio.toFixed(2)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function CoachSessions({ snapshot }: { snapshot: DemoSnapshot }) {
  const [filter, setFilter] = useState<EquipmentFilter>('all');
  const [selectedId, setSelectedId] = useState(snapshot.scenarioSessionId);
  const list = latestFirst(snapshot.sessions).filter((item) => filter === 'all' || item.equipment === filter);
  const selected = list.find((item) => item.id === selectedId) ?? list[0];
  const plan = snapshot.plan;
  const mismatch = snapshot.intake.find((item) => item.sessionId === selected?.id && item.check === 'time-mismatch');
  const alert = snapshot.alerts.find((item) => item.sessionId === selected?.id);

  return (
    <div className="dashboard-grid dashboard-grid--coach">
      <section className="card session-picker">
        <div className="segmented" role="group" aria-label="器材">
          {(['all', 'cycle', 'arm', 'strength'] as const).map((key) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {key === 'all' ? '全部' : equipmentInfo[key].label}
            </button>
          ))}
        </div>
        <ul className="picker-list">
          {list.map((item) => {
            const info = equipmentInfo[item.equipment];
            return (
              <li key={item.id}>
                <button type="button" className="picker-item" aria-pressed={item.id === selected?.id} onClick={() => setSelectedId(item.id)}>
                  <span className="picker-item__icon" style={{ color: info.color }}><Icon name={info.icon} size={19} /></span>
                  <span className="picker-item__main">
                    <strong>{compactDate(item.date)}（{weekday(item.date)}）</strong>
                    <small>{item.durationMinutes} 分・{item.avgWatts ?? '—'} W・{item.avgMets} METs</small>
                  </span>
                  <Sparkline values={item.samples.map((sample) => sample.bpm)} color="#a4462f" width={64} height={26} />
                  {item.stoppedEarly ? (item.stopReason === 'fatigue' ? <Badge tone="amber">中止（疲累）</Badge> : <Badge tone="red">停止</Badge>) : item.gap ? <Badge tone="amber">缺測</Badge> : null}
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {selected && (
        <div className="dashboard-column">
          <section className="card session-detail">
            <div className="section-header">
              <CardTitle title={`${displayTime(selected.date)} ${selected.time}・${equipmentInfo[selected.equipment].label}`} detail={`${selected.id}・${selected.source}・${selected.conditions}`} icon={equipmentInfo[selected.equipment].icon} />
              <Badge tone={selected.gap ? 'amber' : 'teal'}>{heartRateCoverageLabel(selected)}</Badge>
            </div>
            <dl className="stat-grid">
              <Stat label="運動時間" value={selected.durationMinutes} unit={`/ ${selected.targetMinutes} 分`} tone={selected.durationMinutes < selected.targetMinutes ? 'warn' : undefined} />
              <Stat label="平均心率" value={selected.avgBpm ?? '—'} unit="bpm" />
              <Stat label="最高心率" value={selected.peakBpm ?? '—'} unit="bpm" tone={plan && (selected.peakBpm ?? 0) > plan.bpmCeiling ? 'warn' : undefined} />
              <Stat label="平均踏頻" value={selected.avgRpm ?? '—'} unit={selected.avgRpm ? 'rpm' : ''} />
              <Stat label="平均功率" value={selected.avgWatts ?? '—'} unit="W" />
              <Stat label="運動作功" value={selected.workKj} unit="kJ" explain={statTerms.work} />
              <Stat label="平均強度" value={selected.avgMets} unit="METs" explain={statTerms.mets} />
              <Stat label="自覺費力" value={selected.rpe} unit="/ 10" explain={statTerms.rpe} tone={selected.rpe >= 7 ? 'warn' : undefined} />
            </dl>
            {(selected.gap || selected.stopReason === 'fatigue' || mismatch || alert) && (
              <div className="flag-row">
                {selected.gap && <span className="flag flag--amber"><Icon name="info" size={15} />第 {selected.gap.fromMinute}–{selected.gap.toMinute} 分鐘心率缺測，不納入心率趨勢</span>}
                {selected.stopReason === 'fatigue' && <span className="flag flag--amber"><Icon name="info" size={15} />第 {selected.durationMinutes} 分鐘中止，長輩自述{selected.selfReport ? `「${selected.selfReport}」` : '疲累'}</span>}
                {mismatch && <span className="flag flag--amber"><Icon name="clock" size={15} />{mismatch.handling}</span>}
                {alert && <span className={`flag flag--${alert.level === 'stop' ? 'red' : 'amber'}`}><Icon name="stop" size={15} />{alert.title}</span>}
              </div>
            )}
          </section>

          <section className="card">
            <CardTitle title="逐分鐘紀錄" detail="多項指標共用同一條時間軸，滑過可同步比對" icon="pulse" />
            <MetricLanes session={selected} lanes={['bpm', 'rpm', 'watts', 'resistance', 'mets', 'spo2']} ceiling={plan?.bpmCeiling} laneHeight={62} />
          </section>

          <div className="dashboard-grid dashboard-grid--two">
            <section className="card">
              <CardTitle title="強度分布" detail={`安排範圍 ${plan?.metsLow ?? 2.5}–${plan?.metsHigh ?? 4} METs`} icon="gauge" />
              <ZoneBar zones={zoneMinutes(selected, plan)} low={plan?.metsLow ?? 2.5} high={plan?.metsHigh ?? 4} />
            </section>
            <section className="card">
              <CardTitle title="運動前後" detail="血壓／心率／血氧" icon="drop" />
              {selected.before && selected.after ? (
                <table className="sessions-table">
                  <thead><tr><th /><th>血壓</th><th>心率</th><th>血氧</th></tr></thead>
                  <tbody>
                    <tr><th>前</th><td>{selected.before.systolic}/{selected.before.diastolic}</td><td>{selected.before.bpm}</td><td>{selected.before.spo2}%</td></tr>
                    <tr><th>後</th><td>{selected.after.systolic}/{selected.after.diastolic}</td><td>{selected.after.bpm}</td><td>{selected.after.spo2}%</td></tr>
                  </tbody>
                </table>
              ) : <p className="muted">沒有運動前後量測。</p>}
            </section>
          </div>

          {selected.strength.length > 0 && (
            <section className="card">
              <CardTitle title="向心與離心訓練" detail="數位重訓機分開記錄推出與收回的重量" icon="dumbbell" />
              <StrengthTable session={selected} />
            </section>
          )}
        </div>
      )}
    </div>
  );
}

export function CoachTrends({ snapshot }: { snapshot: DemoSnapshot }) {
  const ordered = latestFirst(snapshot.sessions).reverse();
  const [equipment, setEquipment] = useState<Equipment | 'all'>('cycle');
  const resistances = [...new Set(ordered.filter((item) => equipment === 'all' || item.equipment === equipment).flatMap((item) => item.samples.map((sample) => sample.resistance).filter((value): value is number => value !== null)))].sort((a, b) => a - b);
  const [resistance, setResistance] = useState<number | 'all'>('all');
  const pool = ordered.filter((item) => (equipment === 'all' || item.equipment === equipment) && (resistance === 'all' || item.samples.some((sample) => sample.resistance === resistance)));
  const comparable = equipment !== 'all';
  const gapCount = pool.filter((item) => item.missingMinutes > 0).length;
  const weeks = [...new Set(ordered.map((item) => weekStart(item.date)))];
  const planStart = snapshot.plan?.startDate;
  const weekly = weeks.map((start) => {
    const end = ordered.filter((item) => weekStart(item.date) === start).at(-1)!.date;
    const summary = weekSummary(ordered, snapshot.plan, end);
    const dose = summary.sessions.reduce((sum, item) => sum + item.avgMets * item.durationMinutes, 0);
    const beforePlan = planStart && summary.sessions.some((item) => item.date < planStart);
    return { ...summary, beforePlan, dose: Math.round(dose) };
  });
  const targetDose = (snapshot.plan?.weeklySessions ?? 4) * (snapshot.plan?.minutesPerSession ?? 20) * (snapshot.plan?.metsLow ?? 2.5);
  const maxDose = Math.max(targetDose, ...weekly.map((week) => week.dose));
  const strength = ordered.filter((item) => item.equipment === 'strength');

  return (
    <div className="dashboard-stack">
      <section className="card">
        <CardTitle title="先看能不能比較" detail="同一器材、同一阻力才放在一起。心率缺測不拿掉其他數列。" icon="coach" />
        <div className="section-actions">
          <label className="filter-control">器材
            <select value={equipment} onChange={(event) => { setEquipment(event.target.value as Equipment | 'all'); setResistance('all'); }}>
              <option value="all">全部器材</option>
              <option value="cycle">坐姿騎乘</option>
              <option value="arm">手搖機</option>
              <option value="strength">數位重訓</option>
            </select>
          </label>
          <label className="filter-control">阻力
            <select value={String(resistance)} onChange={(event) => setResistance(event.target.value === 'all' ? 'all' : Number(event.target.value))}>
              <option value="all">全部阻力</option>
              {resistances.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
        </div>
        <p className="status-message">{comparable
          ? `目前 ${pool.length} 場可以放在一起看。其中 ${gapCount} 場心率缺測，那些場次的心率不畫進比較，功率與其他仍有的數字保留。`
          : '選了全部器材。不同器材不適合直接比較，請先選一種器材再看下面的圖。'}</p>
      </section>
      <section className="card">
        <CardTitle title="每週運動劑量" detail="強度 × 時間（METs·分鐘），虛線為安排的最低劑量" icon="flame" />
        <div className="dose-chart">
          {weekly.map((week) => (
            <div key={week.start} className="dose-chart__col">
              <span className="dose-chart__value"><CountUp value={week.dose} /></span>
              <span className="dose-chart__track">
                {snapshot.plan && !week.beforePlan && <span className="dose-chart__target" style={{ bottom: `${100 * targetDose / maxDose}%` }} />}
                <i style={{ height: `${100 * week.dose / maxDose}%` }} />
              </span>
              <strong>{compactDate(week.start)} 週</strong>
              <small>{week.beforePlan && '含計畫前紀錄・'}{week.count}{snapshot.plan && !week.beforePlan && ` / ${week.targetSessions}`} 次・{week.minutes} 分</small>
            </div>
          ))}
        </div>
      </section>

      {comparable && <div className="trend-grid trend-grid--three">
        <TrendChart title="同條件平均功率" unit="W" color="#b07a3e"
          points={pool.map((item) => ({ label: compactDate(item.date), value: item.avgWatts }))}
          note="功率仍使用有資料的場次，不因心率缺測整場拿掉。" />
        <TrendChart title="同條件平均心率" unit="bpm" color="#a4462f"
          points={pool.map((item) => ({ label: compactDate(item.date), value: item.avgBpm, excluded: item.missingMinutes > 0 }))}
          note="空心點是心率缺測，不納入心率比較。" />
        <TrendChart title="腿部推蹬（離心）" unit="kg" color="#5b6f8f"
          points={strength.map((item) => ({ label: compactDate(item.date), value: item.strength.find((set) => set.exercise === '腿部推蹬')?.eccentricKg ?? null }))}
          note="數位重訓機記錄的收回重量。" />
      </div>}

      <section className="card">
        <CardTitle title="場次總表" detail="依日期排列，可比較頻率、強度與資料完整度" icon="calendar" />
        <div className="table-wrap">
          <table className="sessions-table">
            <thead><tr><th>日期</th><th>器材</th><th>時間</th><th>{laneInfo.watts.label}</th><th>平均心率</th><th>METs</th><th>作功</th><th>RPE</th><th>資料</th></tr></thead>
            <tbody>
              {latestFirst(snapshot.sessions).map((item) => (
                <tr key={item.id}>
                  <th scope="row">{compactDate(item.date)}</th>
                  <td>{equipmentInfo[item.equipment].label}</td>
                  <td>{item.durationMinutes}/{item.targetMinutes}</td>
                  <td>{item.avgWatts ?? '—'} W</td>
                  <td>{item.avgBpm ?? '—'}</td>
                  <td>{item.avgMets}</td>
                  <td>{item.workKj} kJ</td>
                  <td>{item.rpe}</td>
                  <td>{item.stoppedEarly ? (item.stopReason === 'fatigue' ? <Badge tone="amber">中止（疲累）</Badge> : <Badge tone="red">提早停止</Badge>) : item.gap ? <Badge tone="amber">缺測 {item.missingMinutes} 分</Badge> : <Badge tone="teal">完整</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {snapshot.alerts.length > 0 && (
        <section className="card">
          <CardTitle title="教練需要知道的提醒" icon="alert" />
          <ul className="attention-list">
            {snapshot.alerts.map((alert) => (
              <li key={alert.id} className={`attention-list__item attention-list__item--${alert.level === 'stop' ? 'red' : 'amber'}`}>
                <strong>{compactDate(alert.time.slice(0, 10))} {alert.title}</strong><p>{alert.detail}</p><small>{alert.resolution}</small>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function CoachBaseline({ snapshot }: { snapshot: DemoSnapshot }) {
  const [before, after] = snapshot.baselines;
  if (!before || !after) return <section className="card"><p className="status-message">目前沒有前後測資料。</p></section>;
  const rows: { label: string; key: keyof Baseline; unit: string; better: 'up' | 'down'; explain: string }[] = [
    { label: '體重', key: 'weightKg', unit: 'kg', better: 'up', explain: 'InBody 量測' },
    { label: '骨骼肌重', key: 'muscleKg', unit: 'kg', better: 'up', explain: 'InBody 量測' },
    { label: '體脂率', key: 'bodyFatPct', unit: '%', better: 'down', explain: 'InBody 量測' },
    { label: '握力', key: 'gripKg', unit: 'kg', better: 'up', explain: '金上達握力計，慣用手' },
    { label: 'VO₂max', key: 'vo2max', unit: 'ml/kg/min', better: 'up', explain: '最大攝氧量，心肺耐力指標' },
    { label: '30 秒坐站', key: 'sitToStand', unit: '次', better: 'up', explain: '宇康銀髮體適能，下肢肌力' },
    { label: '安靜心率', key: 'restingBpm', unit: 'bpm', better: 'down', explain: '坐姿休息 5 分鐘後量測' },
  ];
  return (
    <div className="dashboard-stack">
      <section className="card">
        <CardTitle title="前後測對照" detail={`${before.label}（${displayTime(before.date)}）→ ${after.label}（${displayTime(after.date)}）・${after.source}`} icon="body" />
        <div className="table-wrap">
          <table className="sessions-table">
            <thead><tr><th>項目</th><th>前測</th><th>追蹤</th><th>變化</th></tr></thead>
            <tbody>
              {rows.map((row) => {
                const from = before[row.key] as number;
                const to = after[row.key] as number;
                const diff = Math.round((to - from) * 10) / 10;
                const good = row.better === 'up' ? diff > 0 : diff < 0;
                return (
                  <tr key={row.key}>
                    <th scope="row"><Term explain={row.explain}>{row.label}</Term></th>
                    <td>{from} {row.unit}</td>
                    <td>{to} {row.unit}</td>
                    <td><Badge tone={good ? 'teal' : 'neutral'}>{diff > 0 ? '+' : ''}{diff}</Badge></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <div className="compare-grid">
        <CompareBar label="握力" unit="kg" before={before.gripKg} after={after.gripKg} max={30} />
        <CompareBar label="30 秒坐站" unit="次" before={before.sitToStand} after={after.sitToStand} max={20} />
        <CompareBar label="VO₂max" unit="" before={before.vo2max} after={after.vo2max} max={25} />
      </div>
      <p className="muted">前後測變化供教練與醫療人員判讀，平台不據此調整運動安排。</p>
    </div>
  );
}
