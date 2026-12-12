import { useEffect, useState, type FormEvent } from 'react';
import type { Baseline, DemoSnapshot, Session } from '../shared/demo.js';
import { familyWeeks } from '../shared/familyAgent.js';
import { MetricLanes, WeekBars, ZoneBar } from './charts';
import { familyReports } from './familyReports';
import './family-reports.css';
import { Icon, type IconName } from './icon';
import {
  compactDate, equipmentInfo, kcal, latestFirst, metsPlain, weekday, weeklyActivity, weekSummary, zoneMinutes,
} from './sessionAnalytics';
import { Badge, CardTitle, CountUp, displayTime, gapPhrase, heartLimitPhrase, progressSentence, Ring, statusLabels, stopPhrase, type RunAction } from './ui';

// 只看到「今天」為止的紀錄，避免出現示範日之後的場次
function upTo(sessions: Session[], date: string) {
  return sessions.filter((item) => item.date <= date);
}

// 還沒有待辦時，自述疲累中止的場次仍由居服員下次回訪確認，不說成「沒有待處理」
function careProgress(task: DemoSnapshot['task'], session: Session) {
  if (!task && session.stopReason === 'fatigue') return '居服員下次回訪會確認當時喘、累的情形。';
  return progressSentence(task, Boolean(session.gap));
}

function SessionLine({ session }: { session: Session }) {
  const info = equipmentInfo[session.equipment];
  return (
    <li className="session-line">
      <span className="session-line__icon" style={{ color: info.color }}><Icon name={info.icon} size={20} /></span>
      <span className="session-line__main">
        <strong>{compactDate(session.date)}（{weekday(session.date)}）{info.label}</strong>
        <small>{session.durationMinutes} 分鐘・{metsPlain(session.avgMets)}{session.missingMinutes ? `・心跳空白 ${session.missingMinutes} 分` : ''}{session.stoppedEarly ? (session.stopReason === 'fatigue' ? '・中止（自述疲累）' : '・提早停止') : ''}</small>
      </span>
      <Badge tone={session.durationMinutes >= session.targetMinutes ? 'teal' : 'amber'}>{session.durationMinutes >= session.targetMinutes ? '達成' : `${session.durationMinutes}/${session.targetMinutes}`}</Badge>
    </li>
  );
}

export function ElderToday({ snapshot, session, runAction, busy, openReport, onOpenBasis, onOpened }: {
  snapshot: DemoSnapshot;
  session: Session;
  runAction: RunAction;
  busy: boolean;
  openReport?: boolean;
  onOpenBasis?: () => void;
  onOpened?: () => void;
}) {
  const [showReport, setShowReport] = useState(false);
  const [note, setNote] = useState('');
  const [phase, setPhase] = useState<'idle' | 'sending' | 'failed'>('idle');
  const { plan } = snapshot;
  const sessions = upTo(snapshot.sessions, session.date);
  const percent = Math.round(100 * session.durationMinutes / session.targetMinutes);
  const zones = zoneMinutes(session, plan);
  const week = weekSummary(sessions, plan, session.date);
  const calories = kcal(session, snapshot.baselines.at(-1)?.weightKg);
  const info = equipmentInfo[session.equipment];
  const ceiling = plan?.bpmCeiling;
  const verb = session.equipment === 'cycle' ? '騎' : session.equipment === 'arm' ? '搖' : '練';
  const gapText = gapPhrase(session);
  // 自述疲累中止：先肯定停下來休息，再交給居服員回訪
  const fatigueText = session.stopReason === 'fatigue' ? `${stopPhrase(session)}。先停下來休息是對的，居服員下次來會再關心。` : null;
  const fastHeartText = session.stopReason === 'heart-rate'
    ? `騎到第 ${session.durationMinutes} 分鐘心跳變得很快、覺得很喘，所以停下來。${session.selfReport ? `當時說：「${session.selfReport}」` : ''}`
    : null;
  const heartText = heartLimitPhrase(session, ceiling);
  const nextMinutes = plan?.minutesPerSession ?? session.targetMinutes;
  const over = ceiling !== undefined && session.peakBpm !== null && session.peakBpm > ceiling;

  useEffect(() => {
    if (!openReport) return;
    setShowReport(true);
    onOpened?.();
  }, [openReport, onOpened]);

  async function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = note.trim();
    if (!text || phase === 'sending') return;
    setPhase('sending');
    const ok = await runAction({ role: 'elder', action: 'report', note: text });
    setPhase(ok ? 'idle' : 'failed');
  }

  return (
    <div className="dashboard-stack">
      <section className="elder-focus">
        <div className="elder-focus__main">
          <span className="session-date"><Icon name="calendar" size={17} />{displayTime(session.date)}（{weekday(session.date)}）{session.time}・{session.id}</span>
          <h1>這場{verb}了 {session.durationMinutes} 分鐘</h1>
          <p className={gapText || fatigueText || fastHeartText ? 'elder-focus__gap' : 'elder-focus__heart'}>{gapText ? `${gapText}，原因待確認。` : fastHeartText ?? fatigueText ?? heartText}</p>
          {(gapText || fatigueText || fastHeartText) && <p className="elder-focus__heart">{heartText}</p>}
          {snapshot.task ? (
            <div className="elder-focus__progress" role="status">
              <span className="stamp">本人已回報</span>
              {snapshot.task.status !== 'pending' && <span className="stamp stamp--teal">居服已接手</span>}
              <Badge tone={snapshot.task.status === 'pending' ? 'amber' : 'teal'}>{statusLabels[snapshot.task.status]}</Badge>
              <p>{careProgress(snapshot.task, session)}</p>
              {snapshot.task.report && <p className="elder-focus__quote">「{snapshot.task.report}」</p>}
              {snapshot.task.owner && <small>負責人 {snapshot.task.owner}{snapshot.task.due ? `・期限 ${displayTime(snapshot.task.due)}` : ''}</small>}
            </div>
          ) : (
            <>
              <div className="elder-focus__actions">
                <button className="button button--primary" type="button" aria-expanded={showReport} aria-controls="wear-report" onClick={() => setShowReport(true)}>
                  <Icon name="chat" size={18} />補充當時情形
                </button>
                {onOpenBasis && gapText && <button type="button" className="text-button" onClick={onOpenBasis}>查看處理依據</button>}
              </div>
              {showReport && (
                <form className="message-panel report-confirmation" id="wear-report" onSubmit={(event) => void submitReport(event)}>
                  <label className="filter-control">當時的情形
                    <textarea rows={2} maxLength={120} value={note} placeholder={fatigueText ? '騎到後面覺得很喘、很累' : '手環好像鬆了'} onChange={(event) => setNote(event.target.value)} />
                  </label>
                  {phase === 'sending' && <p role="status">正在送出，請稍候。</p>}
                  {phase === 'failed' && <p className="form-error" role="alert">沒有送出。剛才寫的內容還在，可以再試一次。</p>}
                  <button className="button button--primary" type="submit" disabled={busy || phase === 'sending' || !note.trim()}>
                    {phase === 'sending' ? '送出中' : '送出本人回報'}
                  </button>
                </form>
              )}
            </>
          )}
        </div>
        <div className="elder-focus__aside">
          <Ring percent={percent} size={116} stroke={8}>
            <strong>{percent > 100 ? '100%+' : `${percent}%`}</strong>
            <small>{session.durationMinutes}／{session.targetMinutes} 分鐘</small>
          </Ring>
          <img className="elder-focus__art" src="/care-home.webp" alt="" />
        </div>
      </section>

      <div className="dashboard-grid dashboard-grid--elder">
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
          <p className="status-message">今天有 <strong>{zones.target} 分鐘</strong>在剛剛好的強度，約消耗 {calories} 大卡。{zones.hard ? `有 ${zones.hard} 分鐘偏累，下次可以放慢一點。` : '沒有過度用力。'}</p>
        </section>

        <section className="card">
          <CardTitle title="心跳" detail={`醫療團隊設定的上限：${ceiling ?? '—'} 下／分鐘`} icon="heart" />
          <dl className="mini-facts">
            <div><dt>平均</dt><dd>{session.avgBpm ?? '—'}<small>下/分</small></dd></div>
            <div><dt>最高</dt><dd>{session.peakBpm ?? '—'}<small>下/分</small></dd></div>
            <div><dt>結果</dt><dd className={over ? 'warn' : 'ok'}>{heartText}</dd></div>
          </dl>
          {session.gap && (
            <div className="callout callout--amber">
              <Icon name="info" size={18} />
              <div><strong>第 {session.gap.fromMinute}–{session.gap.toMinute} 分鐘手環沒收到心跳</strong><p>運動時間照算，空白的地方不會自己補上數字。原因還不確定。</p></div>
            </div>
          )}
          {fatigueText && (
            <div className="callout callout--amber">
              <Icon name="info" size={18} />
              <div><strong>第 {session.durationMinutes} 分鐘覺得很累、很喘，先停下來</strong><p>{session.selfReport ? `你說：「${session.selfReport}」` : ''}先停下來休息是對的，居服員下次來會再關心。</p></div>
            </div>
          )}
        </section>

        <section className="card next-card">
          <CardTitle title="下次運動" detail="沿用目前的運動安排" icon="calendar" />
          <p className="next-card__main">{info.label} {nextMinutes} 分鐘</p>
          <div className="week-dots" aria-label={`本週完成 ${week.count} 次，安排 ${week.targetSessions} 次`}>
            {Array.from({ length: week.targetSessions }, (_, position) => (
              <span key={position} aria-hidden="true" className={position < week.count ? 'week-dots__dot week-dots__dot--done' : 'week-dots__dot'}>{position < week.count ? <Icon name="check" size={14} /> : position + 1}</span>
            ))}
            <small>本週 {week.count} / {week.targetSessions} 次・{week.minutes} 分鐘</small>
          </div>
        </section>

        <section className="card card--span">
          <CardTitle title="這場運動的過程" detail="手指滑過圖表，可以看每一分鐘的心跳與踩踏速度" icon="pulse" />
          <MetricLanes session={session} lanes={['bpm', 'rpm']} ceiling={ceiling} laneHeight={84} />
        </section>

        {session.before && session.after && (
          <section className="card card--span">
            <CardTitle title="運動前後的血壓" detail="居家血壓計量測" icon="drop" />
            <div className="before-after">
              <div><small>運動前</small><strong>{session.before.systolic}/{session.before.diastolic}</strong><span>心跳 {session.before.bpm}</span></div>
              <Icon name="arrow" size={22} />
              <div><small>運動後</small><strong>{session.after.systolic}/{session.after.diastolic}</strong><span>心跳 {session.after.bpm}</span></div>
            </div>
            <p className="muted">運動後血壓稍微上升是常見的情形，數值仍由照護人員一起留意。</p>
          </section>
        )}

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
            {item.id === snapshot.scenarioSessionId && (item.gap || item.stopReason === 'fatigue' || snapshot.task) && (
              <p className="status-message">{gapPhrase(item) ? `${gapPhrase(item)}，原因待確認。` : ''}{careProgress(snapshot.task, item)}</p>
            )}
            {item.stoppedEarly && (item.stopReason === 'fatigue'
              ? <div className="callout callout--amber"><Icon name="info" size={18} /><p>這場在第 {item.durationMinutes} 分鐘{item.selfReport ? `說「${item.selfReport}」` : '覺得很累、很喘'}。先停下來休息是對的，居服員下次來會再關心。</p></div>
              : <div className="callout callout--error"><Icon name="stop" size={18} /><p>這場在第 {item.durationMinutes} 分鐘依安全提示停下來，照護人員已關心過。</p></div>)}
          </article>
        )) : <p className="status-message">休息也是運動計畫的一部分。</p>}
        <h3 className="list-title">最近的運動</h3>
        <ul className="session-list">{latestFirst(sessions).slice(0, 5).map((item) => <SessionLine key={item.id} session={item} />)}</ul>
      </section>
    </div>
  );
}

function bodyDelta(first: number, latest: number) {
  return Number.isFinite(first) && Number.isFinite(latest) ? Math.round((latest - first) * 10) / 10 : null;
}

function compareStrength(first: Baseline, latest: Baseline) {
  const grip = bodyDelta(first.gripKg, latest.gripKg);
  const stands = bodyDelta(first.sitToStand, latest.sitToStand);
  const changes: string[] = [];
  if (grip !== null) {
    changes.push(grip === 0 ? '握力和第一次一樣' : `握力${grip > 0 ? '多' : '少'}了 ${Math.abs(grip)} 公斤`);
  }
  if (stands !== null) {
    changes.push(stands === 0 ? '30 秒內站起來的次數和第一次一樣' : `30 秒內${stands > 0 ? '多' : '少'}站起 ${Math.abs(stands)} 次`);
  }
  const summary = changes.length ? changes.join('，') + '。' : '握力和坐站資料不足，暫時無法比較。';
  const daily = grip !== null && grip > 0 && stands !== null && stands > 0
    ? '提菜籃、從餐椅起身，可能比以前省力。'
    : '下次提菜籃或從椅子起身時，留意哪個動作比較費力。';
  return { summary, daily };
}

function compareEndurance(first: Baseline, latest: Baseline) {
  const change = bodyDelta(first.vo2max, latest.vo2max);
  if (change === null) return { summary: '心肺耐力資料不足，暫時無法比較。', daily: '下次量測前，可以記下走到哪裡會想休息。' };
  if (change === 0) return { summary: '心肺耐力和第一次一樣。', daily: '走同一段路去市場時，留意中途需要休息幾次。' };
  return {
    summary: `這次測到的心肺耐力比第一次${change > 0 ? '高' : '低'}。`,
    daily: change > 0 ? '走同一段路去市場，可能比較不容易累。' : '如果走到市場比平常更容易累，可以告訴照護團隊。',
  };
}

function compareRestingPulse(first: Baseline, latest: Baseline) {
  const change = bodyDelta(first.restingBpm, latest.restingBpm);
  let summary = '休息心跳資料不足，暫時無法比較。';
  if (change !== null) {
    summary = change === 0 ? '休息心跳和第一次一樣。' : `休息心跳每分鐘${change > 0 ? '多' : '少'}了 ${Math.abs(change)} 下。`;
  }
  return { summary, daily: '也留意走路時會不會比平常喘、腳有沒有更腫。若有這些變化，請告訴照護團隊。' };
}

const bodyTopics = {
  strength: {
    title: '肌肉力量與肌少症', link: '看肌力與肌少症報告', icon: 'muscle',
    image: 'chair-rise.webp', alt: '奶奶從椅子上站起來。',
    clinical: '握力看手部力量，30 秒坐站看雙腿反覆起身的能力。評估肌少症時，醫療人員會把肌力、肌肉量和活動表現一起看。',
    analyze: compareStrength,
    source: '歐洲肌少症工作小組共識', url: 'https://pmc.ncbi.nlm.nih.gov/articles/mid/EMS80409/',
  },
  metabolism: {
    title: '心肺耐力與代謝', link: '看心肺與代謝報告', icon: 'lungs',
    image: 'market-walk.webp', alt: '奶奶走在市場的菜攤旁。',
    clinical: '心肺耐力看活動時身體利用氧氣的能力。走路時，肌肉也會利用血液中的糖。規律活動有助血糖管理，實際變化要看血糖或糖化血色素檢驗。',
    analyze: compareEndurance,
    source: '美國疾病管制與預防中心《身體活動與血糖》', url: 'https://www.cdc.gov/diabetes/living-with/physical-activity.html',
  },
  heart: {
    title: '休息心跳與心臟衰竭追蹤', link: '看休息心跳報告', icon: 'heart',
    image: 'resting-pulse.webp', alt: '奶奶坐著量休息時的心跳。',
    clinical: '若已確診心臟衰竭，回診時可把休息心跳、體重和腳腫情形一起給醫療團隊看。單看心跳升降，無法判定有沒有心臟衰竭或病情是否改善。',
    analyze: compareRestingPulse,
    source: '美國心臟協會《心臟衰竭的症狀與觀察》', url: 'https://www.heart.org/en/health-topics/heart-failure/warning-signs-of-heart-failure',
  },
} as const;

const bodyMeasures = [
  { key: 'gripKg', topic: 'strength', icon: 'grip', label: '手的握力', hint: '提菜籃、轉開瓶蓋時用到的力氣。', unit: '公斤', max: 30 },
  { key: 'sitToStand', topic: 'strength', icon: 'chairRise', label: '從椅子站起來', hint: '30 秒內能從椅子站起來幾次。', unit: '次', max: 20 },
  { key: 'vo2max', topic: 'metabolism', icon: 'lungs', label: '心肺耐力', hint: '看運動時，身體最多能用多少氧氣。', unit: 'mL/kg/min', max: 25 },
  { key: 'muscleKg', topic: 'strength', icon: 'muscle', label: '肌肉量', hint: '身體裡的肌肉有多重。', unit: '公斤', max: 25 },
  { key: 'bodyFatPct', topic: 'metabolism', icon: 'bodyFat', label: '體脂肪比例', hint: '體重裡有多少是脂肪。', unit: '%', max: 40 },
  { key: 'restingBpm', topic: 'heart', icon: 'heart', label: '休息時的心跳', hint: '安靜坐著時，一分鐘心跳幾下。', unit: '下／分', max: 90 },
] as const satisfies ReadonlyArray<{ key: keyof Baseline; topic: keyof typeof bodyTopics; icon: IconName; label: string; hint: string; unit: string; max: number }>;

const bodyNumber = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 1 });

function BodyMeasure({ measure, first, latest }: { measure: (typeof bodyMeasures)[number]; first: number; latest: number }) {
  const { label, icon, hint, unit, max } = measure;
  const change = bodyDelta(first, latest);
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
    <a className="body-report-link" href={`#body-${measure.topic}`}>
      {bodyTopics[measure.topic].link}<Icon name="chevron" size={18} />
    </a>
  </article>;
}

function ClinicalBodyReport({ first, latest }: { first: Baseline; latest: Baseline }) {
  const readingText = (value: number, unit: string) => Number.isFinite(value) ? `${bodyNumber.format(value)} ${unit}` : '未量測';
  return <section className="body-report" aria-labelledby="body-report-title">
    <h2 id="body-report-title" tabIndex={-1}>臨床指標報告</h2>
    {Object.entries(bodyTopics).map(([id, topic]) => {
      const { summary, daily } = topic.analyze(first, latest);
      return <section key={id} className="card body-report__topic" id={`body-${id}`} tabIndex={-1} aria-labelledby={`body-${id}-title`}>
        <div className="body-report__intro">
          <div className="body-report__copy">
            <h3 id={`body-${id}-title`}><Icon name={topic.icon} size={26} />{topic.title}</h3>
            <p className="body-report__summary">{summary}</p>
            <p className="body-report__daily">{daily}</p>
          </div>
          <img className="body-report__scene" src={`/body-report/${topic.image}`} alt={topic.alt}
            width={600} height={400} loading="lazy" decoding="async" />
        </div>
        <details className="body-report__details">
          <summary>量測數字與說明</summary>
          <div className="body-report__content">
            <p>{topic.clinical}</p>
            <table>
              <caption>我的量測紀錄</caption>
              <thead><tr><th scope="col">項目</th><th scope="col">第一次</th><th scope="col">最近</th></tr></thead>
              <tbody>{bodyMeasures.filter((metric) => metric.topic === id).map(({ key, label, unit }) => <tr key={key}>
                <th scope="row">{label}</th><td>{readingText(first[key], unit)}</td><td>{readingText(latest[key], unit)}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <a className="body-report__source" href={topic.url}>{topic.source}</a>
        </details>
      </section>;
    })}
    <a className="body-report-link" href="#body-measurements">回到量測卡片</a>
  </section>;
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
      <div className="body-dates" id="body-measurements" tabIndex={-1}>
        <Icon name="calendar" size={24} />
        <span>{first.label} <time dateTime={first.date}>{displayTime(first.date)}</time></span>
        <span>{latest.label} <time dateTime={latest.date}>{displayTime(latest.date)}</time></span>
        <a className="body-report-link" href="#body-report-title"><Icon name="file" size={19} />看臨床指標報告</a>
      </div>
      <div className="body-measures">
        {bodyMeasures.map((measure) => <BodyMeasure key={measure.key} measure={measure} first={first[measure.key]} latest={latest[measure.key]} />)}
      </div>
      <p className="body-source">{first.source === latest.source ? `量測來源為${latest.source}。` : `第一次量測來源為${first.source}。最近量測來源為${latest.source}。`}</p>
      <ClinicalBodyReport first={first} latest={latest} />
    </div>
  );
}

export function FamilyOverview({ snapshot, notifications, onOpenTeam }: {
  snapshot: DemoSnapshot;
  notifications?: boolean;
  onOpenTeam: () => void;
}) {
  const { current: week, latest } = familyWeeks(snapshot);
  const { familyCanViewCareStatus, task, help } = snapshot;
  const careCard = (
    <section className="card">
      <div className="section-header">
        <CardTitle title={familyCanViewCareStatus ? '照護進度' : '求助通知'} icon="care" />
        {familyCanViewCareStatus && task && <Badge tone={task.status === 'pending' ? 'amber' : 'teal'}>{statusLabels[task.status]}</Badge>}
      </div>
      {familyCanViewCareStatus && <p className="status-message">{task || latest?.gap
        ? progressSentence(task, Boolean(latest?.gap)) : '目前沒有待確認的配戴回報。'}</p>}
      <div className="family-help">
        <Icon name="help" size={18} />
        <span>{help ? help.status === 'accepted' ? '求助已有照護人員接手。' : '求助通知已送出，等待照護人員接手。'
          : notifications === undefined ? '暫時無法確認求助通知設定。'
          : notifications ? '目前沒有求助。' : '你目前未開啟求助通知。'}</span>
        {!help && notifications === false && <button type="button" className="text-button" onClick={onOpenTeam}>開啟通知<Icon name="arrow" size={16} /></button>}
      </div>
    </section>
  );
  if (!week || !latest) return (
    <div className="dashboard-stack">
      <header className="suite-heading"><h1>{snapshot.person.name}的近況</h1></header>
      {careCard}
    </div>
  );
  const sessions = latestFirst(upTo(snapshot.sessions, week.through));
  const days = weeklyActivity(sessions, week.through);
  const percent = week.planned ? Math.min(100, Math.round(100 * week.completed / week.planned)) : null;
  const ids = new Set(sessions.map(({ id }) => id));
  const alerts = snapshot.alerts.filter(({ time, sessionId }) => ids.has(sessionId) && time.slice(0, 10) <= week.through);
  const focus = sessions.find(({ id }) => id === snapshot.versionSessionId);
  const attention = [
    ...alerts.map((alert) => ({ id: alert.id, tone: alert.level === 'stop' ? 'red' : 'amber', title: `${compactDate(alert.time.slice(0, 10))} ${alert.title}`, text: alert.resolution })),
    ...(latest.gap ? [{ id: 'gap', tone: 'amber', title: `${compactDate(latest.date)} ${latest.id} ${gapPhrase(latest)}`, text: '缺測的原因仍待確認。' }] : []),
    ...(focus?.stopReason === 'fatigue' && !alerts.some(({ sessionId }) => sessionId === focus.id)
      ? [{ id: 'fatigue', tone: 'amber', title: `${compactDate(focus.date)} ${stopPhrase(focus)}`, text: '長輩自述疲累，已停下來休息。' }] : []),
  ];

  return (
    <div className="dashboard-stack">
      <section className="family-hero">
        <div>
          <p className="eyebrow">{week.label}・截至最新紀錄</p>
          <h1>{snapshot.person.name}這週<br />動了 <CountUp value={week.sessions} /> 次</h1>
          <p className="family-hero__sub">最近一次是 {compactDate(latest.date)}（{weekday(latest.date)}）{equipmentInfo[latest.equipment].label} {latest.durationMinutes} 分鐘。</p>
          <dl className="big-facts big-facts--small">
            <div><dt>本週運動分鐘</dt><dd><CountUp value={week.minutes} />{week.plannedMinutes !== null && <span>/ {week.plannedMinutes}</span>}</dd></div>
            <div><dt>達到場次目標</dt><dd>{week.completed}<span>次</span></dd></div>
            <div><dt>提早停止</dt><dd>{week.stopped}<span>次</span></dd></div>
          </dl>
        </div>
        {percent !== null && <Ring percent={percent} size={168} stroke={14} tone={percent >= 75 ? 'teal' : 'amber'}>
          <strong>{week.completed}/{week.planned}</strong><small>達成／安排場次</small>
        </Ring>}
      </section>

      <div className="dashboard-grid dashboard-grid--daily">
        <section className="card">
          <CardTitle title="需要留意的事" detail={familyCanViewCareStatus ? '缺測和照護進度分開看' : undefined} icon="alert" />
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

        {careCard}

        <section className="card">
          <div className="section-header">
            <CardTitle title="最近七天" detail="每天的運動分鐘，虛線為每次目標" icon="calendar" />
            <Badge tone="teal">{days.reduce((sum, day) => sum + day.count, 0)} 場</Badge>
          </div>
          <WeekBars days={days} targetMinutes={snapshot.plan?.minutesPerSession ?? 20} />
        </section>

        <section className="card">
          <CardTitle title="最近的運動" icon="clock" />
          <ul className="session-list">{sessions.slice(0, 5).map((item) => <SessionLine key={item.id} session={item} />)}</ul>
        </section>
      </div>
    </div>
  );
}

export function FamilyWeekly({ snapshot }: { snapshot: DemoSnapshot }) {
  const [selected, setSelected] = useState('');
  const reports = familyReports(snapshot);
  const current = reports[0];
  if (!current) return <section className="card empty-state" role="status">目前沒有可整理成週報的運動紀錄。</section>;

  const week = reports.find((item) => item.start === selected && item.count) ?? current;
  const trend = reports.slice(0, 6).reverse();
  const maximum = Math.max(...trend.map(({ minutes }) => minutes), 1);
  const range = ({ start, end }: typeof week) =>
    `${displayTime(start)} – ${start.slice(0, 4) === end.slice(0, 4) ? compactDate(end) : displayTime(end)}`;
  const selectWeek = (start: string) => setSelected(start === current.start ? '' : start);
  const plan = snapshot.plan;
  const includesHistory = plan && week.sessions.some(({ date }) => date < plan.startDate);
  const stopped = week.sessions.find(({ stoppedEarly }) => stoppedEarly);
  const topic = stopped ?? week.sessions.find(({ missingMinutes }) => missingMinutes) ?? week.sessions[0];
  const question = stopped ? '那天提早結束，後來休息得怎麼樣？'
    : topic.missingMinutes ? '那天運動時，手環戴起來舒服嗎？'
    : '那天練完感覺怎麼樣？有沒有特別喜歡的地方？';

  return (
    <article className="family-report">
      <header className="family-report__tools">
        <label><Icon name="calendar" size={18} />選擇週報
          <select value={week.start} onChange={(event) => selectWeek(event.target.value)}>
            {reports.filter(({ count }) => count).map((item) => (
              <option key={item.start} value={item.start}>{range(item)}{item === current ? '（本週）' : ''}</option>
            ))}
          </select>
        </label>
        <button type="button" className="button button--outline" disabled={week === current} onClick={() => setSelected('')}>
          <Icon name="reset" size={16} />回到本週
        </button>
        <button type="button" className="button button--outline" onClick={() => window.print()}><Icon name="download" size={17} />列印 / 存成 PDF</button>
      </header>

      <div className="family-report__overview card">
        <section className="family-report__summary" aria-live="polite" aria-atomic="true">
          <p className="eyebrow">{week === current ? '本週' : '歷史'}運動週報</p>
          <h2>{snapshot.person.name}這一週</h2>
          <p className="family-report__dates">{range(week)}{week.partial && `（統計至週${weekday(week.end)}）`}</p>
          <dl className="family-report__facts">
            <div><dt>運動次數</dt><dd>{week.count} <small>次</small></dd></div>
            <div><dt>累積時間</dt><dd>{week.minutes} <small>分鐘</small></dd></div>
            <div><dt>運動次數進度</dt><dd>{week.percent === null ? '—' : `${week.percent}%`}</dd></div>
          </dl>
          <p className="family-report__change">
            {!plan?.weeklySessions ? '未設定每週次數。' : includesHistory
              ? `這週含本期計畫開始前的紀錄。運動次數進度按目前每週 ${plan.weeklySessions} 次回算，僅供比較。`
              : `每週安排 ${plan.weeklySessions} 次。`}
            {week.change === null ? '前一週同期沒有紀錄可比較。' : week.change === 0 ? '運動時間與前一週同期相同。'
              : `比前一週同期${week.change > 0 ? '多' : '少'} ${Math.abs(week.change)} 分鐘。`}
          </p>
        </section>

        <section className="family-trend" aria-labelledby="family-trend-title">
          <h2 id="family-trend-title">近 6 週運動趨勢 <small>分鐘</small></h2>
          <div className="family-trend__bars">
            {trend.map((item) => (
              <button key={item.start} type="button" aria-pressed={item === week} disabled={!item.count}
                aria-label={`查看 ${range(item)} 週報，${item.count ? `${item.minutes} 分鐘` : '無紀錄'}`}
                data-partial={item.partial || undefined} onClick={() => selectWeek(item.start)}>
                <strong>{item.count ? item.minutes : '—'}</strong>
                <span className="family-trend__bar" style={{ height: Math.round(100 * item.minutes / maximum) }} />
                <span className="family-trend__date">{compactDate(item.start)}</span>
              </button>
            ))}
          </div>
          <p>點選長條查看該週報告。{current.partial && `斜紋為本週累計至 ${compactDate(current.end)} 的時間。`}{trend.some((item) => !item.count) && '「—」代表沒有紀錄。'}</p>
        </section>
      </div>

      <div className="family-report__body">
        <section className="card family-report__agent">
          <CardTitle title="家屬協作 Agent" icon="spark" />
          <p className="family-report__lead">達到場次目標 {week.completed} 次，提早停止 {week.stopped} 次。</p>
          {week.agent && <div className="family-report__note">
            <h3>{compactDate(week.agent.date)}・{week.agent.title}</h3>
            <p>{week.agent.detail}</p>
          </div>}
          {(week.alerts.length > 0 || week.taskStatus) && <div className="family-report__note">
            <h3>照護進度</h3>
            {week.alerts.map((alert) => <p key={alert.id}>{compactDate(alert.date)}・{alert.title}。{alert.resolution}</p>)}
            {week.taskStatus && <p>目前的配戴回報進度為「{statusLabels[week.taskStatus]}」。</p>}
          </div>}
          <div className="letter__tip">
            <h3>可以這樣陪伴</h3>
            <p>聊到 {compactDate(topic.date)} 的{equipmentInfo[topic.equipment].label}時，可以問問「{question}」</p>
          </div>
        </section>

        <section className="card family-report__activity">
          <CardTitle title="當週運動明細" icon="calendar" />
          <ul>
            {week.sessions.map((item) => {
              const info = equipmentInfo[item.equipment];
              return (
                <li key={item.id}>
                  <span className="session-line__icon" style={{ color: info.color }}><Icon name={info.icon} size={21} /></span>
                  <div>
                    <strong>{info.label}</strong>
                    <small>{compactDate(item.date)}（{weekday(item.date)}）{item.time}</small>
                  </div>
                  <div className="family-report__duration">
                    <strong>{item.durationMinutes} 分鐘</strong>
                    {item.targetMinutes > 0 && <small>該場目標 {item.targetMinutes} 分鐘</small>}
                  </div>
                  {item.stoppedEarly && <p>提早結束</p>}
                  {item.missingMinutes > 0 && <p>{gapPhrase(item) ?? `心跳缺測 ${item.missingMinutes} 分鐘`}</p>}
                </li>
              );
            })}
          </ul>
          <p className="family-report__quality"><Icon name="info" size={17} />
            {week.missingMinutes
              ? `心跳共缺測 ${week.missingMinutes} 分鐘。運動時間照常計算，缺測處保留空白，不補數值。`
              : '當週沒有標記心跳缺測的場次。'}
          </p>
        </section>
      </div>

      <details className="family-report__method">
        <summary>資料說明與計算方式</summary>
        <p>每週從週一算到週日，已分享的運動紀錄截至 {displayTime(current.end)}。時間比較只看前一週相同的星期範圍，沒有可比紀錄時不計算增減。</p>
        <p>每筆運動紀錄算一次，提早結束也計入，分鐘數依實際運動時間加總。運動次數進度以當週次數除以目前每週安排的次數，四捨五入至整數，最高顯示 100%。沒有安排時顯示「—」。達到場次目標需完成該場目標分鐘數，且無提早停止。</p>
        <p>家屬協作 Agent 依已分享的運動摘要整理，另列出當週最近一筆家屬 Agent 紀錄與相關照護提醒。週報不提供診斷或處方建議。</p>
      </details>
    </article>
  );
}
