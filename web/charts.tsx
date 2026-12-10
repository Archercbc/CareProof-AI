import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Sample, Session } from '../shared/demo.js';
import { compactDate, equipmentInfo, weekday, type Zones } from './sessionAnalytics';

export type LaneKey = Exclude<keyof Sample, 'minute'>;

export const laneInfo: Record<LaneKey, { label: string; unit: string; color: string; plain: string }> = {
  bpm: { label: '心率', unit: 'bpm', color: '#a4462f', plain: '每分鐘心跳次數' },
  rpm: { label: '踏頻', unit: 'rpm', color: '#496e60', plain: '每分鐘踩踏或搖動的圈數' },
  watts: { label: '功率', unit: 'W', color: '#b07a3e', plain: '出力大小，數字越大代表越用力' },
  resistance: { label: '阻力', unit: '', color: '#5b6f8f', plain: '設備阻力段數；重訓為公斤' },
  mets: { label: '強度', unit: 'METs', color: '#7a5a8c', plain: '運動強度估計值，1 代表靜坐休息' },
  spo2: { label: '血氧', unit: '%', color: '#3f7f95', plain: '血液含氧比例，由手環量測' },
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
  const left = 52;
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
      <svg role="img" aria-labelledby={`${id}-t`} viewBox={`0 0 ${width} ${height}`} width="100%" height={height}
        onPointerMove={move} onPointerLeave={() => setHover(null)}>
        <title id={`${id}-t`}>{`運動過程 ${durationMinutes} 分鐘：${visible.map((key) => laneInfo[key].label).join('、')}${gap ? `；第 ${gap.fromMinute}–${gap.toMinute} 分鐘心率缺測` : ''}`}</title>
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
              <text x={6} y={top + 26} fontSize="10" fill="#7a7f78">{laneInfo[key].unit}</text>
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
        <summary>用文字看每一分鐘</summary>
        <label className="filter-control">選擇分鐘
          <select value={hover ?? ''} onChange={(event) => setHover(event.target.value === '' ? null : Number(event.target.value))}>
            <option value="">尚未選擇</option>
            {samples.map((sample) => <option key={sample.minute} value={sample.minute}>第 {sample.minute} 分鐘</option>)}
          </select>
        </label>
        <table className="sessions-table">
          <caption>逐分鐘讀值。心率缺測只標在心跳，其他仍有的數字照樣列出。</caption>
          <thead><tr><th>分鐘</th>{visible.map((key) => <th key={key}>{laneInfo[key].label}</th>)}</tr></thead>
          <tbody>
            {samples.map((sample) => (
              <tr key={sample.minute}>
                <th scope="row"><button type="button" onClick={() => setHover(sample.minute)}>第 {sample.minute} 分鐘</button></th>
                {visible.map((key) => <td key={key}>{sample[key] ?? (key === 'bpm' && gap && sample.minute >= gap.fromMinute && sample.minute < gap.toMinute ? '缺測' : '—')}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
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
  const max = Math.max(targetMinutes, ...days.map((day) => day.minutes));
  return (
    <ol className="week-bars" aria-label="最近七天每日運動分鐘">
      {days.map((day) => (
        <li key={day.date}>
          <span className="week-bars__value">{day.minutes || ''}</span>
          <span className="week-bars__track">
            <span className="week-bars__target" style={{ bottom: `${100 * targetMinutes / max}%` }} />
            {day.minutes > 0 && (
              <i className="week-bars__fill" style={{ height: `${100 * day.minutes / max}%`, background: equipmentInfo[day.equipment[0]].color }} />
            )}
          </span>
          <small>{weekday(day.date)}<br />{compactDate(day.date)}</small>
        </li>
      ))}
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
  return (
    <div className="compare-bar">
      <div className="compare-bar__head">
        <strong>{label}</strong>
        <span className={improved ? 'compare-bar__diff compare-bar__diff--up' : 'compare-bar__diff'}>
          {diff > 0 ? '+' : ''}{diff} {unit}
        </span>
      </div>
      {plain && <small className="compare-bar__plain">{plain}</small>}
      <div className="compare-bar__row"><span>前</span><i style={{ width: `${100 * before / max}%` }} /><b>{before}</b></div>
      <div className="compare-bar__row compare-bar__row--after"><span>後</span><i style={{ width: `${100 * after / max}%` }} /><b>{after}</b></div>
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
