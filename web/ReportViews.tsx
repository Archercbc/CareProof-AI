import { useEffect, useState, type FormEvent } from 'react';
import type { Baseline, CareTask, DemoSnapshot, Session } from '../shared/demo.js';
import { MetricLanes, WeekBars, ZoneBar } from './charts';
import { Icon, type IconName } from './icon';
import {
  compactDate, equipmentInfo, kcal, latestFirst, metsPlain, previousWeek, weekday, weeklyActivity, weekSummary, zoneMinutes,
} from './sessionAnalytics';
import { Badge, CardTitle, CountUp, displayTime, Ring, statusLabels, Term, type RunAction } from './ui';

const reportNote = '手環好像鬆了';

const familyStatus: Record<CareTask['status'], string> = {
  pending: '配戴情形已登記，正等照護人員接手。',
  accepted: '照護人員已接手，會協助確認手環配戴。',
  adjusted: '照護人員已協助重新配戴，下一場運動後會再確認。',
  followup: '照護人員已完成回訪，等候確認結案。',
  closed: '照護人員已完成配戴協助及回訪。',
};

const metsExplain = 'METs 是「運動強度的估計值」：1 代表坐著休息，3 大約是平地散步，4 大約是快走。';

// 只看到「今天」為止的紀錄，避免出現示範日之後的場次
function upTo(sessions: Session[], date: string) {
  return sessions.filter((item) => item.date <= date);
}

function SessionLine({ session }: { session: Session }) {
  const info = equipmentInfo[session.equipment];
  return (
    <li className="session-line">
      <span className="session-line__icon" style={{ color: info.color }}><Icon name={info.icon} size={20} /></span>
      <span className="session-line__main">
        <strong>{compactDate(session.date)}（{weekday(session.date)}）{info.label}</strong>
        <small>{session.durationMinutes} 分鐘・{metsPlain(session.avgMets)}{session.missingMinutes ? `・心跳空白 ${session.missingMinutes} 分` : ''}{session.stoppedEarly ? '・提早停止' : ''}</small>
      </span>
      <Badge tone={session.durationMinutes >= session.targetMinutes ? 'teal' : 'amber'}>{session.durationMinutes >= session.targetMinutes ? '達成' : `${session.durationMinutes}/${session.targetMinutes}`}</Badge>
    </li>
  );
}

type Slide = { icon: IconName; big: string; small: string; tone: string };

// 今日回顧：類似短影音的自動播放卡片，四張說完今天
function StoryReel({ slides }: { slides: Slide[] }) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => setIndex((value) => (value + 1) % slides.length), 4200);
    return () => window.clearTimeout(timer);
  }, [index, playing, slides.length]);
  const slide = slides[index];
  return (
    <section className="story card" aria-roledescription="輪播" aria-label="今日回顧">
      <div className="story__bars" aria-hidden="true">
        {slides.map((item, position) => (
          <span key={item.big} className="story__bar">
            <i key={`${index}-${playing}`} className={position < index ? 'story__fill story__fill--done' : position === index ? `story__fill${playing ? ' story__fill--run' : ' story__fill--hold'}` : 'story__fill'} />
          </span>
        ))}
      </div>
      <div key={index} className={`story__slide story__slide--${slide.tone}`} aria-live="polite">
        <span className="story__icon"><Icon name={slide.icon} size={34} /></span>
        <p className="story__big">{slide.big}</p>
        <p className="story__small">{slide.small}</p>
      </div>
      <div className="story__controls">
        <small>今日回顧・{index + 1} / {slides.length}</small>
        <button type="button" className="icon-button" aria-label="上一張" onClick={() => setIndex((index - 1 + slides.length) % slides.length)}><Icon name="chevron" size={18} /></button>
        <button type="button" className="icon-button" aria-label={playing ? '暫停' : '播放'} onClick={() => setPlaying(!playing)}><Icon name={playing ? 'clock' : 'play'} size={18} /></button>
        <button type="button" className="icon-button" aria-label="下一張" onClick={() => setIndex((index + 1) % slides.length)}><Icon name="chevron" size={18} /></button>
      </div>
    </section>
  );
}

export function ElderToday({ snapshot, session, runAction, busy }: {
  snapshot: DemoSnapshot;
  session: Session;
  runAction: RunAction;
  busy: boolean;
}) {
  const [confirmReport, setConfirmReport] = useState(false);
  const [note, setNote] = useState(reportNote);
  const { plan } = snapshot;
  const sessions = upTo(snapshot.sessions, session.date);
  const percent = Math.round(100 * session.durationMinutes / session.targetMinutes);
  const zones = zoneMinutes(session, plan);
  const week = weekSummary(sessions, plan, session.date);
  const calories = kcal(session, snapshot.baselines.at(-1)?.weightKg);
  const info = equipmentInfo[session.equipment];
  const ceiling = plan?.bpmCeiling;
  const safe = ceiling !== undefined && session.peakBpm !== null && session.peakBpm <= ceiling;
  const nextText = `明天 ${session.time} ${info.label} ${plan?.minutesPerSession ?? session.targetMinutes} 分鐘`;

  const slides: Slide[] = [
    { icon: info.icon, big: `今天${info.label === '騎乘訓練台' ? '騎' : '動'}了 ${session.durationMinutes} 分鐘`, small: `目標 ${session.targetMinutes} 分鐘，完成 ${percent}%`, tone: 'teal' },
    { icon: 'gauge', big: `強度${metsPlain(session.avgMets)}`, small: `${zones.target} 分鐘在剛剛好的範圍，約消耗 ${calories} 大卡`, tone: 'amber' },
    session.gap
      ? { icon: 'heart', big: `第 ${session.gap.fromMinute}–${session.gap.toMinute} 分鐘沒收到心跳`, small: '原因還不確定，可以告訴照護人員當時的情形', tone: 'paper' }
      : { icon: 'heart', big: '心跳都在安全範圍內', small: `最高 ${session.peakBpm ?? '—'}，上限 ${ceiling ?? '—'}`, tone: 'paper' },
    { icon: 'calendar', big: `這週完成 ${week.count} / ${week.targetSessions} 次`, small: `下一次：${nextText}`, tone: 'indigo' },
  ];

  function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (note.trim()) void runAction({ role: 'elder', action: 'report', note: note.trim() });
  }

  return (
    <div className="dashboard-stack">
      <section className="elder-hero">
        <div className="elder-hero__text">
          <span className="session-date"><Icon name="calendar" size={17} />{displayTime(session.date)}（{weekday(session.date)}）{session.time}</span>
          <h1>{snapshot.person.name}，<br />今天這場運動完成了</h1>
          <p className="elder-hero__sub"><Icon name={info.icon} size={18} />{info.label}・強度{metsPlain(session.avgMets)}</p>
          <dl className="big-facts">
            <div><dt>運動時間</dt><dd><CountUp value={session.durationMinutes} /><span>分鐘</span></dd></div>
            <div><dt>大約消耗</dt><dd><CountUp value={calories} /><span>大卡</span></dd></div>
            <div><dt><Term explain={metsExplain}>運動強度</Term></dt><dd><CountUp value={session.avgMets} decimals={1} /><span>METs</span></dd></div>
          </dl>
        </div>
        <div className="elder-hero__ring">
          <Ring percent={percent} size={176} stroke={14}>
            <strong><CountUp value={percent} />%</strong>
            <small>{session.durationMinutes} / {session.targetMinutes} 分鐘</small>
          </Ring>
          <img className="elder-hero__art" src="/care-home.webp" alt="" fetchPriority="high" />
        </div>
      </section>

      <div className="dashboard-grid dashboard-grid--elder">
        <StoryReel slides={slides} />

        <section className="card help-card">
          <CardTitle title="身體不舒服時" icon="help" />
          <p className="status-message">運動中如果胸悶、頭暈或很喘，<strong>請先停下來休息</strong>，再按下面的按鈕，照護人員會收到通知。</p>
          {snapshot.help ? (
            <div className="help-card__status" role="status">
              <Icon name={snapshot.help.status === 'accepted' ? 'check' : 'clock'} size={22} />
              <div><strong>{snapshot.help.status === 'accepted' ? '照護人員已接手' : '通知已送出，等待接手'}</strong><small>通知對象：{snapshot.help.recipient}</small></div>
            </div>
          ) : (
            <button className="button help-card__button" type="button" disabled={busy} onClick={() => void runAction({ role: 'elder', action: 'help' })}>
              <Icon name="help" size={22} />我需要幫忙
            </button>
          )}
          <small className="muted">緊急狀況請直接撥打 119。</small>
        </section>

        <section className="card">
          <CardTitle title="運動強度" detail="依醫療團隊安排的範圍分成三區" icon="gauge" />
          <ZoneBar zones={zones} low={plan?.metsLow ?? 2.5} high={plan?.metsHigh ?? 4} />
          <p className="status-message">今天有 <strong>{zones.target} 分鐘</strong>在剛剛好的強度，{zones.hard ? `有 ${zones.hard} 分鐘偏累，下次可以放慢一點。` : '沒有過度用力。'}</p>
        </section>

        <section className="card">
          <CardTitle title="心跳" detail={`醫療團隊設定的上限：${ceiling ?? '—'} 下／分鐘`} icon="heart" />
          <dl className="mini-facts">
            <div><dt>平均</dt><dd>{session.avgBpm ?? '—'}<small>下/分</small></dd></div>
            <div><dt>最高</dt><dd>{session.peakBpm ?? '—'}<small>下/分</small></dd></div>
            <div><dt>結果</dt><dd className={safe ? 'ok' : 'warn'}>{safe ? '在範圍內' : '請留意'}</dd></div>
          </dl>
          {session.gap && (
            <div className="callout callout--amber">
              <Icon name="info" size={18} />
              <div><strong>第 {session.gap.fromMinute}–{session.gap.toMinute} 分鐘手環沒收到心跳</strong><p>運動時間照算，空白的地方不會自己補上數字。原因還不確定。</p></div>
            </div>
          )}
        </section>

        <section className="card card--span">
          <CardTitle title="這場運動的過程" detail="手指滑過圖表，可以看每一分鐘的心跳與踩踏速度" icon="pulse" />
          <MetricLanes session={session} lanes={['bpm', 'rpm']} ceiling={ceiling} laneHeight={84} />
        </section>

        {session.before && session.after && (
          <section className="card">
            <CardTitle title="運動前後的血壓" detail="居家血壓計量測" icon="drop" />
            <div className="before-after">
              <div><small>運動前</small><strong>{session.before.systolic}/{session.before.diastolic}</strong><span>心跳 {session.before.bpm}</span></div>
              <Icon name="arrow" size={22} />
              <div><small>運動後</small><strong>{session.after.systolic}/{session.after.diastolic}</strong><span>心跳 {session.after.bpm}</span></div>
            </div>
            <p className="muted">運動後血壓稍微上升是常見的情形，數值仍由照護人員一起留意。</p>
          </section>
        )}

        <section className="card next-card">
          <CardTitle title="下一步" icon="arrow" />
          <p className="next-card__main">{nextText}</p>
          <div className="week-dots" aria-label={`本週完成 ${week.count} 次，安排 ${week.targetSessions} 次`}>
            {Array.from({ length: week.targetSessions }, (_, position) => (
              <span key={position} className={position < week.count ? 'week-dots__dot week-dots__dot--done' : 'week-dots__dot'}>{position < week.count ? <Icon name="check" size={14} /> : position + 1}</span>
            ))}
            <small>本週 {week.count} / {week.targetSessions} 次・{week.minutes} 分鐘</small>
          </div>
        </section>

        <section className="card daily-followup">
          <div className="section-header">
            <CardTitle title="手環配戴情形" icon="care" />
            {snapshot.task && <Badge tone={snapshot.task.status === 'pending' ? 'amber' : 'teal'}>{statusLabels[snapshot.task.status]}</Badge>}
          </div>
          {snapshot.task ? <p className="status-message" role="status">{familyStatus[snapshot.task.status]}</p> : <>
            <p className="status-message">{session.gap
              ? `運動第 ${session.gap.fromMinute} 到 ${session.gap.toMinute} 分鐘沒收到心跳紀錄。你可以把當時的情形告訴照護人員。`
              : '這場運動的心跳紀錄完整。需要時，可以回報手環配戴情形。'}</p>
            <div className="section-actions">
              <button className="button button--primary" type="button" aria-expanded={confirmReport} aria-controls="wear-report" onClick={() => setConfirmReport((value) => !value)}>
                <Icon name="chat" size={18} />回報配戴情形
              </button>
            </div>
            {confirmReport && (
              <form className="message-panel report-confirmation" id="wear-report" onSubmit={submitReport}>
                <label className="filter-control">當時的配戴情形
                  <textarea autoFocus rows={2} maxLength={120} value={note} onChange={(event) => setNote(event.target.value)} />
                </label>
                <button className="button button--primary" type="submit" disabled={busy || !note.trim()}>送出本人回報</button>
              </form>
            )}
          </>}
        </section>
      </div>
    </div>
  );
}

export function ElderHistory({ snapshot }: { snapshot: DemoSnapshot }) {
  const today = snapshot.sessions.find((item) => item.id === snapshot.scenarioSessionId)?.date ?? snapshot.sessions[0].date;
  const sessions = upTo(snapshot.sessions, today);
  const [selected, setSelected] = useState(today);
  const month = today.slice(0, 7);
  const first = new Date(`${month}-01T00:00:00Z`);
  const lead = (first.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells = [...Array.from({ length: lead }, () => null), ...Array.from({ length: daysInMonth }, (_, day) => `${month}-${String(day + 1).padStart(2, '0')}`)];
  const monthSessions = sessions.filter((item) => item.date.startsWith(month));
  const picked = sessions.filter((item) => item.date === selected);

  return (
    <div className="dashboard-grid dashboard-grid--history">
      <section className="card">
        <div className="section-header">
          <CardTitle title={`${first.getUTCFullYear()} 年 ${first.getUTCMonth() + 1} 月`} detail="點選日期看那天的運動" icon="calendar" />
          <div className="equipment-legend">
            {Object.values(equipmentInfo).map((item) => <span key={item.label}><i style={{ background: item.color }} />{item.label}</span>)}
          </div>
        </div>
        <div className="month-grid" role="grid" aria-label="運動日曆">
          {['一', '二', '三', '四', '五', '六', '日'].map((day) => <span key={day} className="month-grid__head">{day}</span>)}
          {cells.map((date, index) => {
            if (!date) return <span key={`blank-${index}`} />;
            const day = sessions.filter((item) => item.date === date);
            return (
              <button key={date} type="button" className="month-grid__day" aria-pressed={date === selected} disabled={date > today}
                data-today={date === today || undefined} data-active={day.length > 0 || undefined} onClick={() => setSelected(date)}>
                <span>{Number(date.slice(8))}</span>
                <span className="month-grid__marks">
                  {day.map((item) => <i key={item.id} style={{ background: equipmentInfo[item.equipment].color }}><Icon name={equipmentInfo[item.equipment].icon} size={13} /></i>)}
                </span>
              </button>
            );
          })}
        </div>
        <dl className="mini-facts mini-facts--row">
          <div><dt>本月運動</dt><dd><CountUp value={monthSessions.length} /><small>次</small></dd></div>
          <div><dt>累積時間</dt><dd><CountUp value={monthSessions.reduce((sum, item) => sum + item.durationMinutes, 0)} /><small>分鐘</small></dd></div>
          <div><dt>達成目標</dt><dd><CountUp value={monthSessions.filter((item) => item.durationMinutes >= item.targetMinutes).length} /><small>次</small></dd></div>
        </dl>
      </section>

      <section className="card">
        <CardTitle title={`${compactDate(selected)}（${weekday(selected)}）`} detail={picked.length ? `${picked.length} 場運動` : '這天沒有運動'} icon="clock" />
        {picked.length ? picked.map((item) => (
          <article key={item.id} className="day-detail">
            <ul className="session-list"><SessionLine session={item} /></ul>
            <dl className="mini-facts">
              <div><dt>時間</dt><dd>{item.durationMinutes}<small>分</small></dd></div>
              <div><dt>大約消耗</dt><dd>{kcal(item, snapshot.baselines.at(-1)?.weightKg)}<small>大卡</small></dd></div>
              <div><dt>自覺費力</dt><dd>{item.rpe}<small>/10</small></dd></div>
            </dl>
            {item.samples.length > 0 && <MetricLanes session={item} lanes={['bpm']} ceiling={snapshot.plan?.bpmCeiling} laneHeight={64} />}
            {item.stoppedEarly && <div className="callout callout--error"><Icon name="stop" size={18} /><p>這場在第 {item.durationMinutes} 分鐘依安全提示停下來，照護人員已關心過。</p></div>}
          </article>
        )) : <p className="status-message">休息也是運動計畫的一部分。</p>}
        <h3 className="list-title">最近的運動</h3>
        <ul className="session-list">{latestFirst(sessions).slice(0, 5).map((item) => <SessionLine key={item.id} session={item} />)}</ul>
      </section>
    </div>
  );
}

const bodyMeasures = [
  { key: 'gripKg', icon: 'grip', label: '手的握力', hint: '提菜籃、轉開瓶蓋時用到的力氣。', unit: '公斤', max: 30 },
  { key: 'sitToStand', icon: 'chairRise', label: '從椅子站起來', hint: '30 秒內能從椅子站起來幾次。', unit: '次', max: 20 },
  { key: 'vo2max', icon: 'lungs', label: '心肺耐力', hint: '看運動時，身體最多能用多少氧氣。', unit: 'mL/kg/min', max: 25 },
  { key: 'muscleKg', icon: 'muscle', label: '肌肉量', hint: '身體裡的肌肉有多重。', unit: '公斤', max: 25 },
  { key: 'bodyFatPct', icon: 'bodyFat', label: '體脂肪比例', hint: '體重裡有多少是脂肪。', unit: '%', max: 40 },
  { key: 'restingBpm', icon: 'heart', label: '休息時的心跳', hint: '安靜坐著時，一分鐘心跳幾下。', unit: '下／分', max: 90 },
] as const satisfies ReadonlyArray<{ key: keyof Baseline; icon: IconName; label: string; hint: string; unit: string; max: number }>;

const bodyNumber = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 1 });

function BodyMeasure({ measure, first, latest }: { measure: (typeof bodyMeasures)[number]; first: number; latest: number }) {
  const { label, icon, hint, unit, max } = measure;
  const change = Number.isFinite(first) && Number.isFinite(latest) ? Math.round((latest - first) * 10) / 10 : null;
  const scale = Math.max(max, Number.isFinite(first) ? first : 0, Number.isFinite(latest) ? latest : 0);
  const readings = [{ when: '第一次', value: first }, { when: '最近', value: latest }];

  return <article className="card body-measure">
    <header><span className="body-measure__icon"><Icon name={icon} size={38} /></span><h2>{label}</h2></header>
    <p className="body-measure__hint">{hint}</p>
    <p className="body-measure__change">
      {change === null ? '資料不足，暫時無法比較' : change === 0 ? '和第一次一樣' : <>
        <span aria-hidden="true">{change > 0 ? '↑' : '↓'}</span>
        {change > 0 ? '多了' : '少了'} {Math.abs(change)} <small>{unit === '%' ? '個百分點' : unit}</small>
      </>}
    </p>
    <dl className="body-measure__readings">
      {readings.map(({ when, value }) => <div key={when}>
        <dt>{when}</dt>
        <dd>
          <span className="body-measure__track" aria-hidden="true">{Number.isFinite(value) && <i style={{ width: `${100 * value / scale}%` }} />}</span>
          <span>{Number.isFinite(value) ? <>{bodyNumber.format(value)} <small>{unit}</small></> : '未量測'}</span>
        </dd>
      </div>)}
    </dl>
  </article>;
}

export function ElderBody({ snapshot }: { snapshot: DemoSnapshot }) {
  const readings = [...snapshot.baselines].sort((a, b) => a.date.localeCompare(b.date));
  if (readings.length < 2) return <section className="card"><p>
    {readings.length === 0 ? '目前還沒有身體量測紀錄。' : '目前只有第一次量測，等下次量測就能比較變化。'}
  </p></section>;
  const first = readings[0];
  const latest = readings[readings.length - 1];
  return (
    <div className="dashboard-stack">
      <div className="body-dates">
        <Icon name="calendar" size={24} />
        <span>{first.label} <time dateTime={first.date}>{displayTime(first.date)}</time></span>
        <span>{latest.label} <time dateTime={latest.date}>{displayTime(latest.date)}</time></span>
      </div>
      <div className="body-measures">
        {bodyMeasures.map((measure) => <BodyMeasure key={measure.key} measure={measure} first={first[measure.key]} latest={latest[measure.key]} />)}
      </div>
      <p className="body-source">量測來源為{latest.source}。想了解這些變化，可以問教練或醫療人員。</p>
    </div>
  );
}

export function FamilyOverview({ snapshot, session, notifications, onOpenTeam }: {
  snapshot: DemoSnapshot;
  session?: Session;
  notifications: boolean;
  onOpenTeam: () => void;
}) {
  if (!session) return (
    <section className="card"><CardTitle title="等待共享授權" icon="shield" /><p className="status-message">照護摘要會在長輩開放家屬查看後顯示。</p></section>
  );
  const sessions = upTo(snapshot.sessions, session.date);
  const week = weekSummary(sessions, snapshot.plan, session.date);
  const days = weeklyActivity(sessions, session.date);
  const latest = latestFirst(sessions)[0];
  const attention = [
    ...snapshot.alerts.map((alert) => ({ id: alert.id, tone: alert.level === 'stop' ? 'red' : 'amber', title: `${compactDate(alert.time.slice(0, 10))} ${alert.title}`, text: alert.resolution })),
    ...(session.gap ? [{ id: 'gap', tone: 'amber', title: `${compactDate(session.date)} 有一段心跳沒記到`, text: snapshot.task ? familyStatus[snapshot.task.status] : '這段沒有心率資料，原因尚未確認，已交由照護人員留意。' }] : []),
  ];

  return (
    <div className="dashboard-stack">
      <section className="family-hero">
        <div>
          <p className="eyebrow">{compactDate(week.start)} 起的這一週</p>
          <h1>{snapshot.person.name}這週<br />動了 <CountUp value={week.count} /> 次</h1>
          <p className="family-hero__sub">醫療團隊安排每週 {week.targetSessions} 次。最近一次是 {compactDate(latest.date)}（{weekday(latest.date)}）{equipmentInfo[latest.equipment].label} {latest.durationMinutes} 分鐘。</p>
          <dl className="big-facts big-facts--small">
            <div><dt>本週分鐘</dt><dd><CountUp value={week.minutes} /><span>/ {week.targetMinutes}</span></dd></div>
            <div><dt>平均強度</dt><dd>{metsPlain(week.sessions.reduce((sum, item) => sum + item.avgMets, 0) / Math.max(1, week.count)).replace('像', '')}</dd></div>
          </dl>
        </div>
        <Ring percent={week.percent} size={168} stroke={14} tone={week.percent >= 75 ? 'teal' : 'amber'}>
          <strong><CountUp value={week.percent} />%</strong><small>本週完成度</small>
        </Ring>
      </section>

      <div className="dashboard-grid dashboard-grid--daily">
        <section className="card">
          <CardTitle title="需要留意的事" detail="已由照護團隊處理或追蹤中" icon="alert" />
          {attention.length ? (
            <ul className="attention-list">
              {attention.map((item) => (
                <li key={item.id} className={`attention-list__item attention-list__item--${item.tone}`}>
                  <strong>{item.title}</strong><p>{item.text}</p>
                </li>
              ))}
            </ul>
          ) : <p className="status-message">目前沒有需要留意的事。</p>}
        </section>

        <section className="card">
          <div className="section-header">
            <CardTitle title="照護進度" icon="care" />
            {snapshot.task && <Badge tone={snapshot.task.status === 'pending' ? 'amber' : 'teal'}>{statusLabels[snapshot.task.status]}</Badge>}
          </div>
          <p className="status-message">{snapshot.task ? familyStatus[snapshot.task.status] : '目前沒有待處理的照護事項。'}</p>
          <div className="family-help">
            <Icon name="help" size={18} />
            <span>{!notifications ? '你目前未開啟求助通知。' : snapshot.help
              ? snapshot.help.status === 'accepted' ? '求助已有照護人員接手。' : '求助通知已送出，等待照護人員接手。'
              : '目前沒有求助。'}</span>
            {!notifications && <button type="button" className="text-button" onClick={onOpenTeam}>開啟通知<Icon name="arrow" size={16} /></button>}
          </div>
        </section>

        <section className="card">
          <div className="section-header">
            <CardTitle title="最近七天" detail="每天的運動分鐘，虛線為每次目標" icon="calendar" />
            <Badge tone="teal">{days.reduce((sum, day) => sum + day.count, 0)} 場</Badge>
          </div>
          <WeekBars days={days} targetMinutes={snapshot.plan?.minutesPerSession ?? 20} />
        </section>

        <section className="card">
          <CardTitle title="最近的運動" icon="clock" />
          <ul className="session-list">{latestFirst(sessions).slice(0, 5).map((item) => <SessionLine key={item.id} session={item} />)}</ul>
        </section>
      </div>
    </div>
  );
}

export function FamilyWeekly({ snapshot }: { snapshot: DemoSnapshot }) {
  const today = snapshot.sessions.find((item) => item.id === snapshot.scenarioSessionId)?.date ?? snapshot.sessions[0].date;
  const sessions = upTo(snapshot.sessions, today);
  const week = weekSummary(sessions, snapshot.plan, today);
  const last = previousWeek(sessions, snapshot.plan, today);
  const avgMets = week.sessions.reduce((sum, item) => sum + item.avgMets, 0) / Math.max(1, week.count);
  const gaps = week.sessions.filter((item) => item.missingMinutes > 0);
  const diff = week.minutes - last.minutes;
  const name = snapshot.person.name;

  return (
    <article className="letter card">
      <header className="letter__head">
        <div>
          <p className="eyebrow">運動週報・{compactDate(week.start)} – {compactDate(today)}</p>
          <h2>{name}這一週</h2>
        </div>
        <button type="button" className="button button--outline" onClick={() => window.print()}><Icon name="download" size={17} />列印 / 存成 PDF</button>
      </header>
      <div className="letter__body">
        <section>
          <h3>運動情形</h3>
          <p>這週{name}完成 <strong>{week.count} 次</strong>運動（安排 {week.targetSessions} 次），共 <strong>{week.minutes} 分鐘</strong>，
            {diff >= 0 ? `比上週多 ${diff} 分鐘` : `比上週少 ${-diff} 分鐘`}。強度大多{metsPlain(avgMets)}，在醫療團隊安排的範圍內。</p>
          <ul className="session-list">{week.sessions.map((item) => <SessionLine key={item.id} session={item} />)}</ul>
        </section>
        <section>
          <h3>資料說明</h3>
          <p>{gaps.length
            ? `${gaps.map((item) => compactDate(item.date)).join('、')} 有一段心跳沒有記到。運動時間照常計算，空白處不補數字；原因尚未確認，已交由照護人員確認。`
            : '這週的心跳紀錄完整。'}</p>
        </section>
        <section>
          <h3>照護進度</h3>
          <p>{snapshot.task ? familyStatus[snapshot.task.status] : '這週沒有需要照護人員處理的事項。'}</p>
          {snapshot.alerts.length > 0 && <p>近期提醒：{snapshot.alerts.map((alert) => `${alert.title}（${alert.resolution}）`).join('；')}</p>}
        </section>
        <section className="letter__tip">
          <h3>可以這樣陪伴</h3>
          <p>打電話時可以問問她「今天騎車會不會累？」，稱讚她這週持續運動。身體狀況或運動調整的問題，請交給醫療人員判斷。</p>
        </section>
      </div>
      <footer className="letter__foot">由 CareProof 家屬協作 Agent 依已確認紀錄整理・不含診斷或處方建議</footer>
    </article>
  );
}
