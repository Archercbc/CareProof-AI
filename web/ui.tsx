import { useEffect, useState, type ReactNode } from 'react';
import type { ActionRequest, CareStatus, Role, Session, TimelineEntry } from '../shared/demo.js';
import { Icon, type IconName } from './icon';

// seal 為側邊欄與標題旁的印章字
export const roles: { value: Role; label: string; view: string; icon: IconName; seal: string }[] = [
  { value: 'elder', label: '長輩', view: '生活報表', icon: 'elder', seal: '長' },
  { value: 'family', label: '家屬', view: '生活報表', icon: 'family', seal: '家' },
  { value: 'care', label: '居服員', view: '照護工作台', icon: 'care', seal: '居' },
  { value: 'coach', label: '運動教練', view: '照護工作台', icon: 'coach', seal: '教' },
  { value: 'medical', label: '醫療人員', view: '來源與版本', icon: 'medical', seal: '醫' },
];

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// 數字從 0 滾動到目標值；使用者偏好減少動態時直接顯示
export function useCountUp(value: number, duration = 900) {
  const [shown, setShown] = useState(() => reducedMotion() ? value : 0);
  useEffect(() => {
    if (reducedMotion()) { setShown(value); return; }
    let frame = 0;
    const start = performance.now();
    const tick = (time: number) => {
      const progress = Math.min(1, (time - start) / duration);
      setShown(value * (1 - Math.pow(1 - progress, 3)));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, duration]);
  return shown;
}

export function CountUp({ value, decimals = 0 }: { value: number; decimals?: number }) {
  return <>{useCountUp(value).toFixed(decimals)}</>;
}

// 專業名詞旁的白話說明，滑過或聚焦時顯示
export function Term({ children, explain }: { children: ReactNode; explain: string }) {
  return (
    <span className="term" tabIndex={0}>
      {children}
      <span className="term__tip" role="tooltip">{explain}</span>
    </span>
  );
}

export function Seal({ role, size = 'md' }: { role: Role; size?: 'sm' | 'md' | 'lg' }) {
  const entry = roles.find((item) => item.value === role)!;
  return <span className={`seal seal--${size}`} aria-hidden="true">{entry.seal}</span>;
}

// 環形進度：stroke 以 pathLength=100 計算百分比，進場時由 0 畫到目標
export function Ring({ percent, size = 150, stroke = 12, tone = 'teal', children }: {
  percent: number;
  size?: number;
  stroke?: number;
  tone?: 'teal' | 'amber' | 'red';
  children?: ReactNode;
}) {
  const radius = (size - stroke) / 2;
  const value = Math.max(0, Math.min(100, percent));
  return (
    <div className="ring" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--ring-track, #e7e1d2)" strokeWidth={stroke} />
        <circle className={`ring__value ring__value--${tone}`} cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke}
          strokeLinecap="round" pathLength={100} strokeDasharray={`${value} 100`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <div className="ring__label">{children}</div>
    </div>
  );
}

export function SkeletonPage() {
  return (
    <div className="skeleton-page" role="status" aria-label="正在載入照護紀錄">
      <div className="skeleton skeleton--hero" />
      <div className="skeleton-row">
        <div className="skeleton skeleton--card" />
        <div className="skeleton skeleton--card" />
        <div className="skeleton skeleton--card" />
      </div>
      <div className="skeleton skeleton--wide" />
    </div>
  );
}

export const statusLabels: Record<CareStatus, string> = {
  pending: '已回報，待接手',
  accepted: '已接手',
  adjusted: '已排定回訪',
  followup: '已回訪，待結案',
  closed: '已結案',
};

export function gapPhrase(session: Pick<Session, 'durationMinutes' | 'missingMinutes' | 'gap'>) {
  if (!session.gap) return null;
  if (session.missingMinutes >= session.durationMinutes) return `這場 ${session.durationMinutes} 分鐘沒收到心跳`;
  return `第 ${session.gap.fromMinute}–${session.gap.toMinute} 分鐘沒收到心跳`;
}

// 提早結束的原因：自述疲累與心率超過上限分開說，沒有提早結束就回傳 null
export function stopPhrase(session: Pick<Session, 'durationMinutes' | 'stoppedEarly' | 'stopReason' | 'selfReport'>) {
  if (!session.stoppedEarly) return null;
  if (session.stopReason === 'fatigue') return `第 ${session.durationMinutes} 分鐘自述很累、很喘而中止`;
  if (session.selfReport) return `第 ${session.durationMinutes} 分鐘說「${session.selfReport}」，因為心跳太快而停止`;
  return `第 ${session.durationMinutes} 分鐘心率超過上限，依安全提示停止`;
}

export function heartLimitPhrase(session: Pick<Session, 'peakBpm'>, ceiling: number | undefined) {
  if (session.peakBpm === null) return '這場沒有收到心跳資料。';
  if (ceiling === undefined) return '已收到心跳，這次沒有設定上限。';
  if (session.peakBpm > ceiling) return `已收到的心跳有超過本次設定上限 ${ceiling}。`;
  return `已收到的心跳未超過本次設定上限 ${ceiling}。`;
}

const plainProgress: Record<CareStatus, string> = {
  pending: '本人已回報，正在等照護人員接手。',
  accepted: '照護人員已接手。',
  adjusted: '已排定回訪，還沒有回訪結果。',
  followup: '已回訪，等待結案。',
  closed: '已結案。原始紀錄仍然保留。',
};

// 沒有待辦就不說已接手。負責人欄位是空的時候，不顯示人名。
export function progressSentence(task: { status: CareStatus; owner: string } | null, hasGap: boolean) {
  if (!task) return hasGap ? '目前尚未有回報。' : '目前沒有待處理的照護事項。';
  if (task.status === 'accepted' && task.owner) return `${task.owner}已接手。`;
  return plainProgress[task.status];
}

export const statusSteps: CareStatus[] = ['pending', 'accepted', 'adjusted', 'followup', 'closed'];

export const shortStatus: Record<CareStatus, string> = {
  pending: '等待接手',
  accepted: '接手',
  adjusted: '配戴確認',
  followup: '回訪',
  closed: '結案',
};

export type RunAction = (input: ActionRequest) => Promise<boolean>;
type Tone = 'teal' | 'amber' | 'neutral' | 'red';

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: Tone }) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export function CardTitle({ title, detail, icon }: { title: string; detail?: string; icon?: IconName }) {
  return (
    <div className="card-title">
      {icon && <span className="icon-tile"><Icon name={icon} /></span>}
      <div>
        <h2>{title}</h2>
        {detail && <p>{detail}</p>}
      </div>
    </div>
  );
}

export function Metric({ label, value, unit, icon, tone = 'teal' }: {
  label: string;
  value: string | number;
  unit?: string;
  icon: IconName;
  tone?: Tone;
}) {
  return (
    <div className="card metric">
      <div className="metric__label"><span>{label}</span><span className={`icon-tile icon-tile--${tone}`}><Icon name={icon} size={18} /></span></div>
      <div className="metric__value">{value}{unit && <span>{unit}</span>}</div>
    </div>
  );
}

export function Metrics({ session }: { session: Session }) {
  return (
    <div className="metrics" aria-label="本場運動摘要">
      <Metric label="完成狀態" value="已完成" icon="check" />
      <Metric label="運動時間" value={session.durationMinutes} unit="分鐘" icon="clock" />
      <Metric label="心率缺測" value={session.missingMinutes} unit="分鐘" icon="pulse" tone={session.gap ? 'amber' : 'teal'} />
    </div>
  );
}

export function SessionDate({ session }: { session: Session }) {
  return <span className="session-date"><Icon name="calendar" size={17} />{displayTime(session.date)} <span>{session.time}</span></span>;
}

export function displayTime(value: string) {
  return value.replace(/(\d{4})-(\d{2})-(\d{2})T?/, '$1/$2/$3 ').trim();
}

export function offset(minute: number) {
  return `${String(minute).padStart(2, '0')}:00`;
}

export function Timeline({ items }: { items: TimelineEntry[] }) {
  return (
    <ol className="timeline">
      {items.map((item) => (
        <li key={item.id}>
          <span className="timeline__dot" />
          <div className="timeline__content">
            <div className="timeline__header"><strong>{item.title}</strong><small>{displayTime(item.time)}</small></div>
            <p>{item.detail}</p>
            <small>{item.actor}</small>
          </div>
        </li>
      ))}
    </ol>
  );
}
