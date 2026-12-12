import type { Role } from './demo.js';

export const agentFocusLabels = {
  'latest-session': '最近運動',
  'weekly-activity': '本週運動',
  'daily-reminders': '我的提醒',
  'care-progress': '照護進度',
  'case-status': '個案狀態',
  'care-attention': '注意事項',
  'next-visit': '下次回訪',
  'handoff-report': '交班報告',
  'exercise-trend': '運動趨勢',
  'exercise-plan': '運動安排',
  'body-changes': '身體量測',
  'safety-events': '安全事件',
  'vital-signs': '運動前後量測',
  'version-history': '紀錄版本',
} as const;

export type AgentFocusTopic = keyof typeof agentFocusLabels;
export type AgentFocusPreference = { topics: AgentFocusTopic[] | null };
type TopicAccess = { exercise: boolean; care: boolean; versions: boolean };

const topicsByRole: Record<Role, readonly AgentFocusTopic[]> = {
  elder: ['latest-session', 'daily-reminders', 'care-progress', 'body-changes'],
  family: ['latest-session', 'weekly-activity', 'care-progress'],
  care: ['case-status', 'care-attention', 'next-visit', 'handoff-report'],
  coach: ['latest-session', 'exercise-trend', 'exercise-plan', 'body-changes'],
  medical: ['exercise-plan', 'safety-events', 'vital-signs', 'version-history'],
};

export function availableAgentFocusTopics(role: Role, access: TopicAccess): readonly AgentFocusTopic[] {
  if (role === 'family') {
    return topicsByRole.family.filter((topic) => topic === 'care-progress' ? access.care : access.exercise);
  }
  if (role === 'medical') {
    return topicsByRole.medical.filter((topic) => (topic === 'version-history' ? access.versions : access.exercise));
  }
  return topicsByRole[role];
}
