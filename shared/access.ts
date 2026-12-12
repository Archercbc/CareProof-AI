import type {
  AgentViewpoint,
  ClinicalFocusKey,
  ClinicalIndicatorReport,
  MedicationContext,
} from './clinical.js';
import type { DemoSnapshot, Role } from './demo.js';
import type { RiskLevel } from './risk.js';
import type { ReminderDraft } from './reminders.js';

export type Account = {
  id: string;
  username: string;
  name: string;
  role: Role;
  organization: string | null;
};

export const scopeLabels = {
  'exercise-summary': '運動完成與缺測摘要',
  'exercise-detail': '場次明細與心率資料',
  'care-status': '照護進度摘要',
  'reminder-manage': '協助設定喝水、運動與吃藥提醒',
  'care-workflow': '居服待辦、求助與回訪',
  'care-history': '照護事件與來源',
  'version-verify': '紀錄版本、查驗與具名紀錄',
} as const;

export type AccessScope = keyof typeof scopeLabels;
export type ShareDays = 7 | 30 | 90;

export type DirectoryAccount = Account & { scopes: AccessScope[] };

export type Link = {
  id: string;
  account: DirectoryAccount;
  caseId: string;
  scopes: AccessScope[];
  grantedAt: string;
  expiresAt: string;
  notifications: boolean;
  status: 'active' | 'revoked' | 'expired';
  revokedAt: string | null;
};

export type Invite = {
  id: string;
  account: DirectoryAccount;
  caseId: string;
  code?: string;
  days: ShareDays;
  issuedAt: string;
  expiresAt: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
};

export type RelationshipView = {
  links: Link[];
  directory: DirectoryAccount[];
  invitations: Invite[];
};

export type CaseSummary = Pick<DemoSnapshot['person'], 'id' | 'name' | 'age'> & {
  pendingHelp?: true;
  // 風險等級與原因，名單依「緊急 > 有狀況 > 安全」排序
  risk: RiskLevel;
  riskReasons: string[];
};

export type AuthSession = { account: Account | null };

export type ChatResult = {
  reply: string;
  intent: 'record' | 'status' | 'scope' | 'help' | 'report' | 'chat' | 'reminders';
  reminderDraft?: ReminderDraft;
};

export type ClinicalAgentAction =
  | 'summary'
  | 'alerts'
  | 'vitals'
  | 'strength'
  | 'baselines'
  | 'versions'
  | 'indicators'
  | 'medications'
  | 'prescription';

export type ClinicalAgentRequest = {
  action?: ClinicalAgentAction;
  message?: string;
  focus?: ClinicalFocusKey[];
};

export type ClinicalAgentResult = {
  action: ClinicalAgentAction | 'custom';
  title: string;
  summary: string;
  bullets: string[];
  trace: string[];
  disclaimer: string;
  blocked?: boolean;
  follow?: {
    label: string;
    target: 'report' | 'ledger' | 'session';
    sessionId?: string;
  };
  focusApplied?: ClinicalFocusKey[];
  indicatorReport?: ClinicalIndicatorReport;
  medicationContext?: MedicationContext;
  viewpoint?: AgentViewpoint;
};

export type ClinicalWorkflowStep = {
  id: string;
  tool: string;
  label: string;
  status: 'ok' | 'warn';
  detail: string;
};

export type ClinicalHighlight = {
  id: string;
  tone: 'warn' | 'info' | 'ok';
  title: string;
  detail: string;
  sessionId?: string;
};

export type ClinicalHandoff = {
  pendingReview: boolean;
  versionId: string | null;
  versionSessionId: string;
  summary: string;
  draftNote: string;
  newRecordsSinceReview?: { sessions: number; medicationLogs: number };
};

export type ClinicalBrief = {
  trigger: string;
  generatedAt: string;
  steps: ClinicalWorkflowStep[];
  highlights: ClinicalHighlight[];
  handoff: ClinicalHandoff;
  disclaimer: string;
  focusApplied?: ClinicalFocusKey[];
  indicatorReport?: ClinicalIndicatorReport;
  medicationContext?: MedicationContext;
  viewpoint?: AgentViewpoint;
};

export type Review = {
  id: string;
  versionId: string;
  author: Pick<Account, 'id' | 'name' | 'organization'>;
  recordedAt: string;
  note: string;
  versionDigest?: string;
  sessionCount?: number;
  medLogCount?: number;
};

export type AuthorizedSnapshot = DemoSnapshot & {
  reviews?: Review[];
  newRecordsSinceReview?: { sessions: number; medicationLogs: number };
};
