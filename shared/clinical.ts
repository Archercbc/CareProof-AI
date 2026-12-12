import type {
  ClinicalIndicatorKey,
  MedicationCategory,
  MedicationExerciseFlag,
  MedicationItem,
  MedicationLogDraft,
  MedicationLogEntry,
  MedicationLogStatus,
  Role,
} from './demo.js';
import type { RiskAssessment } from './risk.js';

export type {
  ClinicalIndicatorKey,
  MedicationCategory,
  MedicationExerciseFlag,
  MedicationItem,
  MedicationLogDraft,
  MedicationLogEntry,
  MedicationLogStatus,
};

/** Agent 可指定檢視之焦點集合 */
export type ClinicalFocusKey = ClinicalIndicatorKey | 'medications';

export const CLINICAL_FOCUS_KEYS: readonly ClinicalFocusKey[] = [
  'sarcopenia',
  'metabolic',
  'cardiac_resting_hr',
  'medications',
] as const;

export const CLINICAL_FOCUS_LABELS: Record<ClinicalFocusKey, string> = {
  sarcopenia: '肌肉力量與肌少症參考',
  metabolic: '心肺耐力與代謝指標',
  cardiac_resting_hr: '休息時心跳與心臟負荷',
  medications: '目前用藥與本週服藥關聯',
};

/** 單一臨床指標狀態燈號 */
export type IndicatorStatus =
  | 'improving'
  | 'stable'
  | 'attention'
  | 'insufficient_data';

export const INDICATOR_STATUS_LABELS: Record<IndicatorStatus, string> = {
  improving: '改善中',
  stable: '維持穩定',
  attention: '需回診留意',
  insufficient_data: '資料不足（未補值）',
};

export type ClinicalMetricEvidence = {
  id: string;
  label: string;
  unit: string;
  baselineValue: number | null;
  currentValue: number | null;
  delta: number | null;
  deltaDirection: 'up' | 'down' | 'flat' | 'unknown';
  comparisonKind?: 'baseline' | 'target' | 'ceiling';
  referenceLabel?: string;
  referenceCutOff: string;
  sourceDate: string | null;
  sourceLabel: string;
};

/** 生活幫助翻譯（對應改善對日常生活的具體幫助） */
export type DailyLifeBenefit = {
  headline: string;
  activities: string[];
  encouragementPrompt: string;
  caregiverWatchTip: string;
};

export type ClinicalIndicatorCard = {
  key: ClinicalIndicatorKey;
  title: string;
  clinicalDomain: string;
  windowLabel: string;
  status: IndicatorStatus;
  statusLabel: string;
  summary: string;
  metrics: ClinicalMetricEvidence[];
  dataGaps: string[];
  lifeBenefit: DailyLifeBenefit;
  linkedMedicationIds: string[];
  medicationNote: string | null;
  relatedSessionIds: string[];
};

export type ClinicalIndicatorReport = {
  caseId: string;
  generatedFor: string;
  evaluatedThrough: string | null;
  activeFocus: ClinicalFocusKey[];
  overallRisk: RiskAssessment;
  overallRiskWindowLabel: string;
  cards: ClinicalIndicatorCard[];
  disclaimer: string;
};

/** 近 7 日服藥遵從摘要 */
export type MedicationAdherenceSummary = {
  windowDays: number;
  windowStart: string | null;
  windowEnd: string | null;
  expectedDoses: number;
  takenDoses: number;
  missedDoses: number;
  delayedDoses: number;
  /**
   * 計算公式：expectedDoses === 0 或 !logsAuthorized 時為 null；
   * 否則 round1(100 * (takenDoses + delayedDoses) / expectedDoses)。
   */
  adherenceRatePct: number | null;
  status: IndicatorStatus;
  missedEvents: Array<{
    logId: string;
    date: string;
    scheduledTime: string;
    medicationId: string;
    medicationName: string;
    note: string | null;
  }>;
};

/** 藥物 × 運動生理交叉檢核發現 */
export type MedicationCrossCheck = {
  id: string;
  severity: 'warn' | 'info';
  ruleCode:
    | 'BETA_BLOCKER_HR_RPE_MISMATCH'
    | 'ANTIHYPERTENSIVE_POST_BP_DROP'
    | 'ANTIDIABETIC_FATIGUE_OR_HIGH_WORK'
    | 'MISSED_DOSE_NEAR_ABNORMAL_SESSION'
    | 'DIURETIC_HR_DRIFT_OR_STOP';
  title: string;
  detail: string;
  medicationIds: string[];
  sessionIds: string[];
  logIds: string[];
  caregiverNote: string;
};

export type MedicationContext = {
  caseId: string;
  medicationsAuthorized: boolean;
  logsAuthorized: boolean;
  activeMedications: MedicationItem[];
  recentLogs: MedicationLogEntry[];
  adherence: MedicationAdherenceSummary;
  crossChecks: MedicationCrossCheck[];
  caregiverReminders: string[];
  disclaimer: string;
};

/**
 * 單一 Agent 針對某個案當前狀態的「結構化觀點卡片」
 */
export type AgentViewpoint = {
  id: string;
  agent: Role;
  generatedAt: string;
  focusKeys: ClinicalFocusKey[];
  status: 'urgent' | 'watch' | 'ok';
  headline: string;
  reasoning: string[];
  evidenceRefs: string[];
  handoffForAgents: Partial<Record<Role, string>>;
  memoryTags: string[];
};
