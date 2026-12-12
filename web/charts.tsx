import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Sample, Session } from '../shared/demo.js';
import { compactDate, equipmentInfo, weekday, type Zones } from './sessionAnalytics';

export type LaneKey = Exclude<keyof Sample, 'minute'>;

export const laneInfo: Record<LaneKey, { label: string; unit: string; color: string; plain: string; origin: string }> = {
  bpm: { label: '心率', unit: 'bpm', color: '#a4462f', plain: '每分鐘心跳次數', origin: '手環' },
  rpm: { label: '踏頻', unit: 'rpm', color: '#496e60', plain: '每分鐘踩踏或搖動的圈數', origin: '設備' },
  watts: { label: '功率', unit: 'W', color: '#b07a3e', plain: '出力大小，數字越大代表越用力', origin: '設備' },
  resistance: { label: '阻力', unit: '', color: '#5b6f8f', plain: '設備阻力段數；重訓為公斤', origin: '設備' },
  mets: { label: '強度', unit: 'METs', color: '#7a5a8c', plain: '運動強度估計值，1 代表靜坐休息', origin: '設備' },
  spo2: { label: '血氧', unit: '%', color: '#3f7f95', plain: '血液含氧比例，由手環量測', origin: '手環' },
};

function useWidth(fallback = 640) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const node = container.current;
    if (!node) return;
    const resize = () => setWidth(Math.max(240, node.clientWidth));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [container, width] as const;
}

// 把逐分鐘數值切成連續片段，遇到 null 就斷線，不補值
function segments(samples: Sample[], key: LaneKey) {
  const result: { minute: number; value: number }[][] = [];
  let current: { minute: number; value: number }[] = [];
  for (const sample of samples) {
    const value = sample[key];
    if (value === null) {
      if (current.length) result.push(current);
      current = [];
    } else current.push({ minute: sample.minute, value });
  }
  if (current.length) result.push(current);
  return result;
}

// 多條指標共用同一條時間軸，滑過時同步顯示同一分鐘的所有數值
export function MetricLanes({ session, lanes, ceiling, laneHeight = 74 }: {
  session: Pick<Session, 'samples' | 'durationMinutes' | 'gap'>;
  lanes: LaneKey[];
  ceiling?: number;
  laneHeight?: number;
}) {
  const id = useId();
  const [container, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const { samples, durationMinutes, gap } = session;
  const visible = lanes.filter((key) => samples.some((sample) => sample[key] !== null));
  const left = 58;
  const right = width - 12;
  const gapBetween = 16;
  const height = visible.length * (laneHeight + gapBetween) + 22;
  const x = (minute: number) => left + (minute / Math.max(1, durationMinutes)) * (right - left);
  const focus = hover === null ? null : samples.find((sample) => sample.minute === hover) ?? null;

  function move(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const px = (event.clientX - box.left) * (width / box.width);
    const minute = Math.round(((px - left) / (right - left)) * durationMinutes);
    setHover(Math.max(0, Math.min(durationMinutes, minute)));
  }

  if (!visible.length) return <p className="muted">這一場沒有逐分鐘紀錄可以顯示。</p>;

  return (
    <div className="lanes" ref={container}>
      <div className="lanes__readout" aria-live="off">
        <span className="lanes__minute">{focus ? `第 ${focus.minute} 分鐘` : '滑過圖表查看每分鐘數值'}</span>
        {visible.map((key) => (
          <span key={key} style={{ '--lane': laneInfo[key].color } as CSSProperties}>
            <i />{laneInfo[key].label}
            <strong>{focus ? focus[key] ?? '缺測' : '—'}</strong>
            {focus && focus[key] !== null && <small>{laneInfo[key].unit}</small>}
          </span>
        ))}
      </div>
      <svg role="img" aria-label={`運動過程 ${durationMinutes} 分鐘：${visible.map((key) => laneInfo[key].label).join('、')}${gap ? `；第 ${gap.fromMinute}–${gap.toMinute} 分鐘心率缺測` : ''}`} viewBox={`0 0 ${width} ${height}`} width="100%" height={height}
        onPointerMove={move} onPointerLeave={() => setHover(null)}>
        <defs>
          <pattern id={`${id}-gap`} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="7" height="7" fill="#fbf0dc" />
            <line y2="7" stroke="#e6c48e" strokeWidth="2" />
          </pattern>
        </defs>
        {visible.map((key, index) => {
          const top = index * (laneHeight + gapBetween) + 14;
          const bottom = top + laneHeight;
          const values = samples.flatMap((sample) => sample[key] === null ? [] : [sample[key] as number]);
          const extra = key === 'bpm' && ceiling ? [ceiling] : [];
          let low = Math.min(...values, ...extra);
          let high = Math.max(...values, ...extra);
          if (high - low < 4) { low -= 2; high += 2; }
          const pad = (high - low) * 0.12;
          low -= pad; high += pad;
          const y = (value: number) => bottom - ((value - low) / (high - low)) * laneHeight;
          const color = laneInfo[key].color;
          return (
            <g key={key}>
              {key === 'bpm' && gap && (
                <g>
                  <rect x={x(gap.fromMinute)} y={top} width={Math.max(0, x(gap.toMinute) - x(gap.fromMinute))} height={laneHeight} fill={`url(#${id}-gap)`} opacity=".9" />
                  <text x={x((gap.fromMinute + gap.toMinute) / 2)} y={top + 12} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#885312">心率缺測</text>
                </g>
              )}
              <text x={6} y={top + 12} fontSize="11.5" fontWeight="750" fill={color}>{laneInfo[key].label}</text>
              <text x={6} y={top + 25} fontSize="9.5" fill="#7a7f78">{laneInfo[key].unit}</text>
              <text x={6} y={top + 37} fontSize="9" fill="#8b9499">{laneInfo[key].origin}</text>
              <text x={left - 6} y={top + 10} fontSize="10" textAnchor="end" fill="#7a7f78">{Math.round(high)}</text>
              <text x={left - 6} y={bottom} fontSize="10" textAnchor="end" fill="#7a7f78">{Math.round(low)}</text>
              <line x1={left} x2={right} y1={bottom} y2={bottom} stroke="#e2dccd" />
              {key === 'bpm' && ceiling && (
                <g>
                  <line x1={left} x2={right} y1={y(ceiling)} y2={y(ceiling)} stroke="#a4462f" strokeDasharray="5 4" opacity=".6" />
                  <text x={right - 2} y={y(ceiling) - 4} textAnchor="end" fontSize="10" fill="#a4462f">安全上限 {ceiling}</text>
                </g>
              )}
              {segments(samples, key).map((segment) => {
                const line = segment.map(({ minute, value }) => `${x(minute)} ${y(value)}`).join(' L ');
                return (
                  <g key={segment[0].minute}>
                    {segment.length > 1 && (
                      <path d={`M ${line} L ${x(segment.at(-1)!.minute)} ${bottom} L ${x(segment[0].minute)} ${bottom} Z`} fill={color} opacity=".08" />
                    )}
                    <path className="draw" pathLength={1} d={`M ${line}`} fill="none" stroke={color} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
                    {segment.length === 1 && <circle cx={x(segment[0].minute)} cy={y(segment[0].value)} r="2.5" fill={color} />}
                  </g>
                );
              })}
              {focus && focus[key] !== null && <circle cx={x(focus.minute)} cy={y(focus[key] as number)} r="4" fill="white" stroke={color} strokeWidth="2" />}
            </g>
          );
        })}
        {focus && <line x1={x(focus.minute)} x2={x(focus.minute)} y1={0} y2={height - 22} stroke="#253947" strokeOpacity=".35" />}
        {[0, Math.round(durationMinutes / 2), durationMinutes].map((tick) => (
          <text key={tick} x={x(tick)} y={height - 5} fontSize="10.5" fill="#7a7f78" textAnchor={tick === durationMinutes ? 'end' : tick === 0 ? 'start' : 'middle'}>
            {tick}{tick === durationMinutes ? ' 分' : ''}
          </text>
        ))}
      </svg>
      <details className="lanes__table">
        <summary>逐分鐘數值對照表（{samples.length} 筆）</summary>
        <div className="lanes__table-wrap">
          <table>
            <caption className="sr-only">逐分鐘讀值。心率缺測只標在心跳，其他仍有的數字照樣列出。</caption>
            <thead><tr><th>分鐘</th>{visible.map((key) => <th key={key}>{laneInfo[key].label}</th>)}</tr></thead>
            <tbody>
              {samples.map((sample) => (
                <tr key={sample.minute} className={hover === sample.minute ? 'is-active' : undefined}>
                  <th scope="row"><button type="button" onClick={() => setHover(sample.minute)}>第 {sample.minute} 分</button></th>
                  {visible.map((key) => <td key={key}>{sample[key] ?? (key === 'bpm' && gap && sample.minute >= gap.fromMinute && sample.minute < gap.toMinute ? '缺測' : '—')}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

// 強度三區：輕鬆、剛好（醫療團隊安排的範圍）、偏累
export function ZoneBar({ zones, low, high }: { zones: Zones; low: number; high: number }) {
  const total = Math.max(1, zones.easy + zones.target + zones.hard);
  const parts = [
    { key: 'easy', label: '輕鬆', note: `低於 ${low}`, value: zones.easy },
    { key: 'target', label: '剛剛好', note: `${low}–${high}`, value: zones.target },
    { key: 'hard', label: '偏累', note: `高於 ${high}`, value: zones.hard },
  ];
  return (
    <figure className="zone-bar">
      <div className="zone-bar__track" role="img" aria-label={parts.map((part) => `${part.label} ${part.value} 分鐘`).join('、')}>
        {parts.map((part) => part.value > 0 && (
          <span key={part.key} className={`zone-bar__part zone-bar__part--${part.key}`} style={{ flexGrow: part.value / total }} />
        ))}
      </div>
      <figcaption className="zone-bar__legend">
        {parts.map((part) => (
          <span key={part.key}><i className={`zone-dot zone-dot--${part.key}`} />{part.label}<strong>{part.value}</strong> 分<small>{part.note} METs</small></span>
        ))}
      </figcaption>
    </figure>
  );
}

// 七天長條：高度為分鐘，顏色依器材
export function WeekBars({ days, targetMinutes }: {
  days: { date: string; minutes: number; equipment: Session['equipment'][] }[];
  targetMinutes: number;
}) {
  const max = Math.max(1, targetMinutes, ...days.map((day) => day.minutes));
  const targetPct = Math.min(100, Math.max(0, (100 * targetMinutes) / max));
  return (
    <ol className="week-bars" aria-label="最近七天每日運動分鐘">
      {days.map((day) => {
        const fillPct = Math.min(100, Math.max(0, (100 * day.minutes) / max));
        return (
          <li key={day.date}>
            <span className="week-bars__value">{day.minutes || ''}</span>
            <span className="week-bars__track">
              <span className="week-bars__target" style={{ bottom: `${targetPct}%` }} />
              {day.minutes > 0 && (
                <i className="week-bars__fill" style={{ height: `${fillPct}%`, background: equipmentInfo[day.equipment[0]].color }} />
              )}
            </span>
            <small>{weekday(day.date)}<br />{compactDate(day.date)}</small>
          </li>
        );
      })}
    </ol>
  );
}

// 前後測對照：兩條橫條與差值
export function CompareBar({ label, before, after, unit, max, better = 'up', plain }: {
  label: string;
  before: number;
  after: number;
  unit: string;
  max: number;
  better?: 'up' | 'down';
  plain?: string;
}) {
  const diff = Math.round((after - before) * 10) / 10;
  const improved = better === 'up' ? diff > 0 : diff < 0;
  const safeMax = max > 0 ? max : 1;
  const beforePct = Math.min(100, Math.max(0, (100 * before) / safeMax));
  const afterPct = Math.min(100, Math.max(0, (100 * after) / safeMax));
  return (
    <div className="compare-bar">
      <div className="compare-bar__head">
        <strong>{label}</strong>
        <span className={improved ? 'compare-bar__diff compare-bar__diff--up' : 'compare-bar__diff'}>
          {diff > 0 ? '+' : ''}{diff} {unit}
        </span>
      </div>
      {plain && <small className="compare-bar__plain">{plain}</small>}
      <div className="compare-bar__row"><span>前</span><i style={{ width: `${beforePct}%` }} /><b>{before}</b></div>
      <div className="compare-bar__row compare-bar__row--after"><span>後</span><i style={{ width: `${afterPct}%` }} /><b>{after}</b></div>
    </div>
  );
}

export type TrendPoint = { label: string; value: number | null; excluded?: boolean };

// 趨勢折線：excluded 的點以空心標示（例如心率不完整的場次），不連線
export function TrendChart({ title, points, unit, color = '#496e60', note }: {
  title: string;
  points: TrendPoint[];
  unit: string;
  color?: string;
  note?: string;
}) {
  const id = useId();
  const width = 320;
  const height = 150;
  const inset = { top: 16, right: 14, bottom: 26, left: 36 };
  const present = points.filter((point): point is TrendPoint & { value: number } => point.value !== null);
  if (present.length < 2) return <figure className="trend-figure"><figcaption><strong>{title}</strong></figcaption><p className="muted">至少需要兩場可比較的紀錄。</p></figure>;
  let low = Math.min(...present.map((point) => point.value));
  let high = Math.max(...present.map((point) => point.value));
  const pad = Math.max(1, (high - low) * 0.2);
  low = Math.floor(low - pad); high = Math.ceil(high + pad);
  const x = (index: number) => inset.left + (index / Math.max(1, points.length - 1)) * (width - inset.left - inset.right);
  const y = (value: number) => height - inset.bottom - ((value - low) / (high - low)) * (height - inset.top - inset.bottom);
  const line = points.map((point, index) => point.value === null || point.excluded ? null : `${x(index)},${y(point.value)}`).filter(Boolean).join(' ');
  return (
    <figure className="trend-figure">
      <figcaption><strong>{title}</strong><span>{unit}</span></figcaption>
      <svg role="img" aria-labelledby={`${id}-t`} viewBox={`0 0 ${width} ${height}`} width="100%">
        <title id={`${id}-t`}>{title}：{present.map((point) => `${point.label} ${point.value}${unit}${point.excluded ? '（不納入比較）' : ''}`).join('、')}</title>
        {[low, high].map((tick) => (
          <g key={tick}>
            <text x={inset.left - 6} y={y(tick) + 4} fontSize="10" textAnchor="end" fill="#7a7f78">{tick}</text>
            <line x1={inset.left} x2={width - inset.right} y1={y(tick)} y2={y(tick)} stroke="#e2dccd" />
          </g>
        ))}
        <polyline className="draw" pathLength={1} points={line} fill="none" stroke={color} strokeWidth="2.4" strokeLinejoin="round" />
        {points.map((point, index) => point.value !== null && (
          <circle key={index} cx={x(index)} cy={y(point.value)} r="4" fill={point.excluded ? '#fffdf7' : color} stroke={color} strokeWidth="2" strokeDasharray={point.excluded ? '2 2' : undefined}>
            <title>{point.label} {point.value} {unit}{point.excluded ? '（不納入比較）' : ''}</title>
          </circle>
        ))}
        <text x={inset.left} y={height - 6} fontSize="10" fill="#7a7f78">{points[0].label}</text>
        <text x={width - inset.right} y={height - 6} fontSize="10" textAnchor="end" fill="#7a7f78">{points.at(-1)!.label}</text>
      </svg>
      {note && <p className="trend-figure__note">{note}</p>}
    </figure>
  );
}

// 小型折線，用於表格與卡片內的趨勢提示
export function Sparkline({ values, color = '#496e60', width = 120, height = 34 }: { values: (number | null)[]; color?: string; width?: number; height?: number }) {
  const present = values.filter((value): value is number => value !== null);
  if (present.length < 2) return null;
  const low = Math.min(...present);
  const high = Math.max(...present);
  const span = high - low || 1;
  const points = values.map((value, index) => value === null ? null : `${(index / (values.length - 1)) * (width - 4) + 2},${height - 3 - ((value - low) / span) * (height - 6)}`);
  return (
    <svg className="sparkline" viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
      <polyline className="draw" pathLength={1} points={points.filter(Boolean).join(' ')} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

// 臨床血壓反應複合圖：同場次對照運動前／後收縮壓與舒張壓、ΔSBP、140 mmHg 參考線與 SpO2 讀值
export function ClinicalBpChart({ sessions, selectedId, onSelect }: {
  sessions: Session[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const id = useId();
  const [hoverId, setHoverId] = useState<string | null>(null);
  const valid = sessions.filter((item) => item.before || item.after);
  if (!valid.length) {
    return (
      <figure className="trend-figure clinical-chart">
        <figcaption><strong>運動前後血壓反應（SBP / DBP）</strong><span>mmHg</span></figcaption>
        <p className="muted">本個案尚無運動前後血壓量測紀錄（系統不補值）。</p>
      </figure>
    );
  }
  const active = valid.find((item) => item.id === (hoverId ?? selectedId)) ?? valid.at(-1)!;
  const values = valid.flatMap((item) => [
    item.before?.systolic,
    item.after?.systolic,
    item.before?.diastolic,
    item.after?.diastolic,
  ].filter((value): value is number => typeof value === 'number'));
  const low = Math.min(60, Math.floor((Math.min(...values) - 8) / 10) * 10);
  const high = Math.max(150, Math.ceil((Math.max(...values, 145) + 8) / 10) * 10);
  const width = 440;
  const height = 198;
  const inset = { top: 24, right: 20, bottom: 32, left: 40 };
  const x = (index: number) => valid.length === 1
    ? (inset.left + width - inset.right) / 2
    : inset.left + (index / (valid.length - 1)) * (width - inset.left - inset.right);
  const y = (value: number) => height - inset.bottom - ((value - low) / (high - low)) * (height - inset.top - inset.bottom);
  const ticks = [low, 80, 100, 120, 140, high].filter((value, index, list) => value >= low && value <= high && list.indexOf(value) === index);
  const showInlineLabels = valid.length <= 6;
  const dSbp = active.before && active.after ? active.after.systolic - active.before.systolic : null;
  const dDbp = active.before && active.after ? active.after.diastolic - active.before.diastolic : null;

  return (
    <figure className="trend-figure clinical-chart">
      <figcaption>
        <strong>運動前後血壓反應（SBP / DBP）</strong>
        <span>mmHg・點擊場次同步明細</span>
      </figcaption>
      <div className="clinical-readout" aria-live="polite">
        <span className="clinical-readout__tag">{compactDate(active.date)}・{active.id}</span>
        <span>前 <strong>{active.before ? `${active.before.systolic}/${active.before.diastolic}` : '未測'}</strong>{active.before ? <small>（SpO2 {active.before.spo2}%）</small> : null}</span>
        <span>後 <strong>{active.after ? `${active.after.systolic}/${active.after.diastolic}` : '未測'}</strong>{active.after ? <small>（SpO2 {active.after.spo2}%）</small> : null}</span>
        {dSbp !== null && dDbp !== null && (
          <span className={dSbp >= 30 || dSbp < 0 ? 'clinical-readout__delta clinical-readout__delta--warn' : 'clinical-readout__delta'}>
            Δ {dSbp >= 0 ? `+${dSbp}` : dSbp} / {dDbp >= 0 ? `+${dDbp}` : dDbp}
          </span>
        )}
      </div>
      <svg role="img" aria-labelledby={`${id}-t`} viewBox={`0 0 ${width} ${height}`} width="100%">
        <title id={`${id}-t`}>運動前後血壓反應圖，共 {valid.length} 場，點擊場次可同步下方逐分鐘生理紀錄。</title>
        {ticks.map((tick) => (
          <g key={tick}>
            <text x={inset.left - 6} y={y(tick) + 3.5} fontSize="10" textAnchor="end" fill={tick === 140 ? '#9c3c27' : '#7a7f78'}>{tick}</text>
            <line
              x1={inset.left}
              x2={width - inset.right}
              y1={y(tick)}
              y2={y(tick)}
              stroke={tick === 140 ? '#c86a55' : '#e6e0d2'}
              strokeDasharray={tick === 140 ? '4 4' : undefined}
              opacity={tick === 140 ? 0.75 : 1}
            />
          </g>
        ))}
        <text x={inset.left + 4} y={y(140) - 5} fontSize="9.5" textAnchor="start" fill="#9c3c27" stroke="#fffdf8" strokeWidth="3" paintOrder="stroke">收縮壓參考線 140</text>
        {valid.length > 1 && (
          <>
            <polyline
              fill="none"
              stroke="#3f7f95"
              strokeWidth="1.4"
              strokeDasharray="3 3"
              opacity="0.65"
              points={valid.map((item, idx) => item.before ? `${x(idx)},${y(item.before.systolic)}` : null).filter(Boolean).join(' ')}
            />
            <polyline
              fill="none"
              stroke="#27475e"
              strokeWidth="2.1"
              points={valid.map((item, idx) => item.after ? `${x(idx)},${y(item.after.systolic)}` : null).filter(Boolean).join(' ')}
            />
          </>
        )}
        {valid.map((item, index) => {
          const cx = x(index);
          const isSelected = item.id === selectedId;
          const isActive = item.id === active.id;
          const delta = item.before && item.after ? item.after.systolic - item.before.systolic : null;
          return (
            <g
              key={item.id}
              className="clinical-chart__hit"
              onMouseEnter={() => setHoverId(item.id)}
              onMouseLeave={() => setHoverId(null)}
              onClick={() => onSelect(item.id)}
            >
              {isSelected && <rect x={cx - 14} y={inset.top - 6} width={28} height={height - inset.top - inset.bottom + 10} rx="5" fill="#27475e" opacity="0.1" />}
              {isActive && !isSelected && <line x1={cx} x2={cx} y1={inset.top - 4} y2={height - inset.bottom + 2} stroke="#27475e" strokeDasharray="3 3" opacity="0.35" />}
              <rect x={cx - 16} y={inset.top - 8} width={32} height={height - inset.top - inset.bottom + 18} fill="transparent" />
              {item.before && item.after && (
                <>
                  <line x1={cx} x2={cx} y1={y(item.before.systolic)} y2={y(item.after.systolic)} stroke="#27475e" strokeWidth="2.2" opacity="0.55" />
                  <line x1={cx} x2={cx} y1={y(item.before.diastolic)} y2={y(item.after.diastolic)} stroke="#7c8ea0" strokeWidth="1.8" opacity="0.55" />
                </>
              )}
              {item.before && (
                <>
                  <circle cx={cx} cy={y(item.before.systolic)} r={isActive ? 4.8 : 4} fill="#fffdf8" stroke="#3f7f95" strokeWidth="2" />
                  <circle cx={cx} cy={y(item.before.diastolic)} r={isActive ? 3.8 : 3.2} fill="#fffdf8" stroke="#7c8ea0" strokeWidth="1.6" />
                </>
              )}
              {item.after && (
                <>
                  <circle cx={cx} cy={y(item.after.systolic)} r={isActive ? 5.2 : 4.2} fill="#27475e" stroke="#fffdf8" strokeWidth="1.4" />
                  <circle cx={cx} cy={y(item.after.diastolic)} r={isActive ? 4 : 3.2} fill="#5f748c" stroke="#fffdf8" strokeWidth="1.2" />
                </>
              )}
              {(showInlineLabels || isActive) && delta !== null && item.after && (
                <text x={cx} y={Math.min(y(item.after.systolic), y(item.before!.systolic)) - 8} fontSize="9.5" fontWeight="700" textAnchor="middle" fill={delta >= 30 || delta < 0 ? '#a4462f' : '#27475e'}>
                  {delta >= 0 ? `+${delta}` : delta}
                </text>
              )}
              {(showInlineLabels || index === 0 || index === valid.length - 1 || index === Math.floor(valid.length / 2) || isSelected || isActive) && (
                <text x={cx} y={height - 10} fontSize="9.5" fontWeight={isSelected || isActive ? '700' : '400'} fill={isSelected || isActive ? '#27475e' : '#7a7f78'} textAnchor="middle">
                  {compactDate(item.date)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="clinical-legend">
        <span><i className="clinical-dot clinical-dot--sbp-before" />運動前收縮壓</span>
        <span><i className="clinical-dot clinical-dot--sbp-after" />運動後收縮壓</span>
        <span><i className="clinical-dot clinical-dot--dbp" />運動前／後舒張壓</span>
      </div>
    </figure>
  );
}

// 臨床心率安全餘裕與強度負荷圖：同時繪出最高心率、平均心率、核定上限警戒區，Hover 對照 METs / 作功 / RPE
export function ClinicalHrChart({ sessions, ceiling, selectedId, onSelect }: {
  sessions: Session[];
  ceiling?: number;
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const id = useId();
  const [hoverId, setHoverId] = useState<string | null>(null);
  const valid = sessions.filter((item) => item.peakBpm !== null || item.avgBpm !== null);
  if (!valid.length) {
    return (
      <figure className="trend-figure clinical-chart">
        <figcaption><strong>心率安全餘裕與強度負荷</strong><span>bpm</span></figcaption>
        <p className="muted">本個案尚無可繪製的心率場次紀錄（系統不補值）。</p>
      </figure>
    );
  }
  const active = valid.find((item) => item.id === (hoverId ?? selectedId)) ?? valid.at(-1)!;
  const nums = valid.flatMap((item) => [item.peakBpm, item.avgBpm].filter((value): value is number => value !== null));
  const low = Math.min(65, Math.floor((Math.min(...nums) - 10) / 10) * 10);
  const high = Math.max((ceiling ?? 125) + 12, Math.ceil((Math.max(...nums) + 10) / 10) * 10);
  const width = 440;
  const height = 198;
  const inset = { top: 24, right: 20, bottom: 32, left: 40 };
  const x = (index: number) => valid.length === 1
    ? (inset.left + width - inset.right) / 2
    : inset.left + (index / (valid.length - 1)) * (width - inset.left - inset.right);
  const y = (value: number) => height - inset.bottom - ((value - low) / (high - low)) * (height - inset.top - inset.bottom);
  const step = Math.max(10, Math.ceil((high - low) / 4 / 10) * 10);
  const ticks: number[] = [];
  for (let v = low; v <= high; v += step) ticks.push(v);
  if (ticks.at(-1) !== high) ticks.push(high);
  const showInlineLabels = valid.length <= 6;
  const headroom = ceiling && active.peakBpm !== null ? ceiling - active.peakBpm : null;

  return (
    <figure className="trend-figure clinical-chart">
      <figcaption>
        <strong>心率安全餘裕與強度負荷</strong>
        <span>bpm・點擊場次同步明細</span>
      </figcaption>
      <div className="clinical-readout" aria-live="polite">
        <span className="clinical-readout__tag">{compactDate(active.date)}・{equipmentInfo[active.equipment].label}</span>
        <span>最高 <strong>{active.peakBpm ?? '—'}</strong> / 平均 <strong>{active.avgBpm ?? '—'}</strong> bpm</span>
        <span>強度 <strong>{active.avgMets}</strong> METs・{active.workKj} kJ・RPE {active.rpe}</span>
        {headroom !== null && (
          <span className={headroom < 0 ? 'clinical-readout__delta clinical-readout__delta--warn' : 'clinical-readout__delta'}>
            {headroom < 0 ? `超上限 +${-headroom}` : `餘裕 ${headroom} bpm`}
          </span>
        )}
      </div>
      <svg role="img" aria-labelledby={`${id}-t`} viewBox={`0 0 ${width} ${height}`} width="100%">
        <title id={`${id}-t`}>心率安全餘裕與強度對照圖，共 {valid.length} 場，空心點代表該場次含心率缺測時段。</title>
        {ceiling && (
          <rect
            x={inset.left}
            y={inset.top}
            width={width - inset.left - inset.right}
            height={Math.max(0, y(ceiling) - inset.top)}
            fill="#a4462f"
            opacity="0.08"
          />
        )}
        {ticks.map((tick) => (
          <g key={tick}>
            <text x={inset.left - 6} y={y(tick) + 3.5} fontSize="10" textAnchor="end" fill="#7a7f78">{tick}</text>
            <line x1={inset.left} x2={width - inset.right} y1={y(tick)} y2={y(tick)} stroke="#e6e0d2" />
          </g>
        ))}
        {ceiling && (
          <g>
            <line x1={inset.left} x2={width - inset.right} y1={y(ceiling)} y2={y(ceiling)} stroke="#a4462f" strokeWidth="1.5" strokeDasharray="5 4" />
            <text x={inset.left + 4} y={y(ceiling) - 5} fontSize="9.5" fontWeight="700" textAnchor="start" fill="#a4462f" stroke="#fffdf8" strokeWidth="3" paintOrder="stroke">核定心率上限 {ceiling} bpm</text>
          </g>
        )}
        {valid.length > 1 && (
          <>
            <polyline
              fill="none"
              stroke="#6b7f8e"
              strokeWidth="1.5"
              strokeDasharray="3 3"
              points={valid.map((item, idx) => item.avgBpm !== null && item.missingMinutes === 0 ? `${x(idx)},${y(item.avgBpm)}` : null).filter(Boolean).join(' ')}
            />
            <polyline
              fill="none"
              stroke="#a4462f"
              strokeWidth="2.1"
              points={valid.map((item, idx) => item.peakBpm !== null && item.missingMinutes === 0 ? `${x(idx)},${y(item.peakBpm)}` : null).filter(Boolean).join(' ')}
            />
          </>
        )}
        {valid.map((item, index) => {
          const cx = x(index);
          const isSelected = item.id === selectedId;
          const isActive = item.id === active.id;
          const hasGap = item.missingMinutes > 0;
          const over = ceiling !== undefined && (item.peakBpm ?? 0) > ceiling;
          return (
            <g
              key={item.id}
              className="clinical-chart__hit"
              onMouseEnter={() => setHoverId(item.id)}
              onMouseLeave={() => setHoverId(null)}
              onClick={() => onSelect(item.id)}
            >
              {isSelected && <rect x={cx - 14} y={inset.top - 6} width={28} height={height - inset.top - inset.bottom + 10} rx="5" fill="#27475e" opacity="0.1" />}
              {isActive && !isSelected && <line x1={cx} x2={cx} y1={inset.top - 4} y2={height - inset.bottom + 2} stroke="#27475e" strokeDasharray="3 3" opacity="0.35" />}
              <rect x={cx - 16} y={inset.top - 8} width={32} height={height - inset.top - inset.bottom + 18} fill="transparent" />
              {item.avgBpm !== null && item.peakBpm !== null && (
                <line x1={cx} x2={cx} y1={y(item.avgBpm)} y2={y(item.peakBpm)} stroke={over ? '#a4462f' : '#8b99a3'} strokeWidth="2" opacity="0.55" />
              )}
              {item.avgBpm !== null && (
                <circle cx={cx} cy={y(item.avgBpm)} r={isActive ? 4 : 3.4} fill={hasGap ? '#fffdf8' : '#6b7f8e'} stroke="#6b7f8e" strokeWidth="1.6" />
              )}
              {item.peakBpm !== null && (
                <circle
                  cx={cx}
                  cy={y(item.peakBpm)}
                  r={isActive ? 5.2 : 4.2}
                  fill={hasGap ? '#fffdf8' : '#a4462f'}
                  stroke={hasGap ? '#b07a3e' : '#a4462f'}
                  strokeWidth="2"
                  strokeDasharray={hasGap ? '2 2' : undefined}
                />
              )}
              {(showInlineLabels || isActive || over) && item.peakBpm !== null && (
                <text x={cx} y={y(item.peakBpm) - 8} fontSize="9.5" fontWeight="700" textAnchor="middle" fill={over ? '#a4462f' : '#3b4a54'}>
                  {item.peakBpm}
                </text>
              )}
              {(showInlineLabels || index === 0 || index === valid.length - 1 || index === Math.floor(valid.length / 2) || isSelected || isActive) && (
                <text x={cx} y={height - 10} fontSize="9.5" fontWeight={isSelected || isActive ? '700' : '400'} fill={isSelected || isActive ? '#27475e' : '#7a7f78'} textAnchor="middle">
                  {compactDate(item.date)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="clinical-legend">
        <span><i className="clinical-dot clinical-dot--hr-peak" />最高心率</span>
        <span><i className="clinical-dot clinical-dot--hr-avg" />平均心率</span>
        <span><i className="clinical-dot clinical-dot--gap" />空心點＝含缺測場次（不補值）</span>
      </div>
    </figure>
  );
}
