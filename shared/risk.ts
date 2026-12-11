import type { ExercisePlan, SafetyAlert, Session } from './demo.js';

// 個案風險等級：緊急 > 有狀況 > 安全，供個案名單排序與各角色 Agent 共用
export type RiskLevel = 'urgent' | 'watch' | 'safe';

export const riskLabels: Record<RiskLevel, string> = { urgent: '緊急', watch: '需留意', safe: '未見警示' };

export const riskOrder: Record<RiskLevel, number> = { urgent: 0, watch: 1, safe: 2 };

export type RiskAssessment = { level: RiskLevel; reasons: string[] };

export type RiskInput = {
  sessions: Session[];
  alerts: SafetyAlert[];
  plan: ExercisePlan | null;
  pendingHelp?: boolean;
  exerciseDetail?: boolean;
};

// 用資料中最新一場作為回顧截止點，保留可重現的觀察區間。
export const riskWindowDays = 3;

const day = 24 * 60 * 60 * 1000;
const at = (session: Pick<Session, 'date' | 'time'>) => new Date(`${session.date}T${session.time}:00+08:00`).getTime();

export function recentSessions(sessions: Session[], days = riskWindowDays) {
  if (!sessions.length) return [];
  const latest = Math.max(...sessions.map(at));
  return sessions.filter((session) => latest - at(session) < days * day).sort((a, b) => at(b) - at(a));
}

const label = (session: Session) => `${session.date.slice(5).replace('-', '/')} ${session.id}`;

export function assessRisk({ sessions, alerts, plan, pendingHelp, exerciseDetail = true }: RiskInput): RiskAssessment {
  const recent = recentSessions(sessions);
  const ids = new Set(recent.map(({ id }) => id));
  const urgent: string[] = [];
  const watch: string[] = [];

  if (pendingHelp) urgent.push('長輩發出求助，尚未有人接手');
  for (const session of recent) {
    if (session.stopReason === 'heart-rate') {
      urgent.push(`${label(session)} 心率超過安全上限而停止`);
    } else if (exerciseDetail && plan && (session.peakBpm ?? 0) > plan.bpmCeiling) {
      urgent.push(`${label(session)} 心率曾超過設定上限`);
    } else if (exerciseDetail && (session.samples.some(({ spo2 }) => (spo2 ?? 100) < 92) || (session.after?.spo2 ?? 100) < 92)) {
      urgent.push(`${label(session)} 血氧低於 92%`);
    }
    if (session.stopReason === 'fatigue') {
      watch.push(`${label(session)} 長輩自述${session.selfReport ? `「${session.selfReport}」` : '疲累'}，運動未完成`);
    }
    if (session.rpe >= 7) watch.push(`${label(session)} 自覺費力 ${session.rpe} 分偏高`);
    if (session.missingMinutes > 0) watch.push(`${label(session)} 心率缺測 ${session.missingMinutes} 分鐘`);
  }
  // 安全流程寫入的停止事件（含居服員登錄超標心率）
  for (const alert of alerts) {
    if (alert.level === 'stop' && ids.has(alert.sessionId) && !urgent.some((text) => text.includes(alert.sessionId))) {
      urgent.push(alert.title);
    }
  }

  if (urgent.length) return { level: 'urgent', reasons: [...urgent, ...watch] };
  if (watch.length) return { level: 'watch', reasons: watch };
  if (!recent.length) return { level: 'watch', reasons: ['尚無可評估的運動紀錄'] };
  return { level: 'safe', reasons: [`截至 ${recent[0].date} 的近 3 天紀錄未見警示`] };
}
