export type Role = 'elder' | 'family' | 'care' | 'coach' | 'medical';

// 器材類型：坐姿騎乘訓練台、手搖機、數位重訓（向心與離心）
export type Equipment = 'cycle' | 'arm' | 'strength';

// 每分鐘一筆的設備與穿戴紀錄；null 代表該分鐘沒有收到數值，不補值
export type Sample = {
  minute: number;
  bpm: number | null;
  rpm: number | null;
  watts: number | null;
  resistance: number | null;
  mets: number | null;
  spo2: number | null;
};

// 運動前後由居服員或居家血壓計量測的生理值
export type Vitals = {
  systolic: number;
  diastolic: number;
  bpm: number;
  spo2: number;
};

// 數位重訓的單一動作：向心（推出）與離心（收回）分開記錄
export type StrengthSet = {
  exercise: string;
  sets: number;
  reps: number;
  concentricKg: number;
  eccentricKg: number;
};

export type Session = {
  id: string;
  date: string;
  time: string;
  equipment: Equipment;
  durationMinutes: number;
  targetMinutes: number;
  missingMinutes: number;
  gap: { fromMinute: number; toMinute: number } | null;
  samples: Sample[];
  source: string;
  conditions: string;
  // 場次彙總：由後端依原始取樣計算，缺測分鐘不納入平均
  avgBpm: number | null;
  peakBpm: number | null;
  avgRpm: number | null;
  avgWatts: number | null;
  avgMets: number;
  workKj: number;
  rpe: number;
  before: Vitals | null;
  after: Vitals | null;
  strength: StrengthSet[];
  stoppedEarly: boolean;
  // 提早停止的原因：heart-rate 為心率超過上限，fatigue 為長輩自述疲累或喘
  stopReason?: 'heart-rate' | 'fatigue' | null;
  // 長輩當下說的話（設備語音或居服員記錄），原文保留不改寫
  selfReport?: string | null;
};

// 居服員登錄的一場。心率留空代表整場缺測，不由系統補值
export type SessionDraft = {
  date: string;
  time: string;
  equipment: Equipment;
  durationMinutes: number;
  resistance: number;
  rpm: number | null;
  bpm: number | null;
  rpe: number;
  strength: { exercise: string; concentricKg: number; eccentricKg: number } | null;
};

// 前測與後測：體組成、握力、心肺、下肢肌力
export type Baseline = {
  date: string;
  label: string;
  source: string;
  weightKg: number;
  muscleKg: number;
  bodyFatPct: number;
  gripKg: number;
  vo2max: number;
  sitToStand: number;
  restingBpm: number;
};

// 醫療團隊確認後的運動安排（虛構），平台只呈現與比對，不開立或調整
export type ExercisePlan = {
  startDate: string;
  weeklySessions: number;
  minutesPerSession: number;
  metsLow: number;
  metsHigh: number;
  bpmCeiling: number;
  confirmedBy: string;
  note: string;
};

export type SafetyAlert = {
  id: string;
  sessionId: string;
  time: string;
  level: 'stop' | 'watch';
  title: string;
  detail: string;
  rule: string;
  notified: string;
  resolution: string;
};

// 資料進件時的五種情況，對應提案表 5
export type DataCheck = 'complete' | 'gap' | 'time-mismatch' | 'duplicate' | 'unknown-source';

export type IntakeRecord = {
  id: string;
  receivedAt: string;
  device: string;
  sessionId: string | null;
  check: DataCheck;
  handling: string;
  display: string;
};

// Agent 活動：agent 為規則內自主完成，human 為交給人，rule 為安全流程直接執行
export type AgentEntry = {
  id: string;
  time: string;
  agent: Role;
  kind: 'agent' | 'human' | 'rule';
  title: string;
  detail: string;
};

export type CareStatus =
  | 'pending'
  | 'accepted'
  | 'adjusted'
  | 'followup'
  | 'closed';

export type CareTask = {
  id: string;
  status: CareStatus;
  report: string;
  owner: string;
  due: string;
};

export type HelpRequest = {
  status: 'notified' | 'accepted';
  recipient: string;
};

export type TimelineEntry = {
  id: string;
  time: string;
  actor: string;
  title: string;
  detail: string;
};

export type Version = {
  id: string;
  previousId: string | null;
  time: string;
  actor: string;
  description: string;
  sourceDigest: string;
  versionDigest: string;
};

/** 臨床指標維度鍵值（固定枚舉，供焦點過濾與狀態面板直接對應） */
export type ClinicalIndicatorKey =
  | 'sarcopenia'
  | 'metabolic'
  | 'cardiac_resting_hr';

/** 臨床常見慢性病用藥分類（決定與運動生理之交互檢核規則） */
export type MedicationCategory =
  | 'beta_blocker'
  | 'antihypertensive'
  | 'diuretic'
  | 'antidiabetic'
  | 'anticoagulant'
  | 'bone_joint'
  | 'other';

/** 藥物對運動反應之標準標籤（用於確定性交叉規則與居服提示） */
export type MedicationExerciseFlag =
  | 'blunts_heart_rate'
  | 'orthostatic_bp_drop'
  | 'hypoglycemia_risk'
  | 'dehydration_drift'
  | 'fall_bleeding_caution';

/**
 * 個案現行醫囑用藥項目（平台僅供檢視與對照，不代開藥或調整劑量）
 * 注意：在僅具 exercise-summary 的遮罩視圖下，敏感細節欄位會設為 null（維持型別安全）。
 */
export type MedicationItem = {
  id: string;
  name: string;
  genericName: string | null;
  category: MedicationCategory;
  categoryLabel: string;
  dose: string | null;
  frequency: string | null;
  scheduledTimes: string[];
  indication: string | null;
  prescribedBy: string | null;
  active: boolean;
  exerciseFlags: MedicationExerciseFlag[];
  exerciseGuidance: string;
  linkedIndicators: ClinicalIndicatorKey[];
  masked?: boolean;
};

/** 單次服藥紀錄狀態 */
export type MedicationLogStatus = 'taken' | 'missed' | 'delayed' | 'unknown';

/** 本週／近期服藥紀錄（供醫療交叉判讀與居服確認） */
export type MedicationLogEntry = {
  id: string;
  medicationId: string;
  date: string;
  scheduledTime: string;
  status: MedicationLogStatus;
  loggedAt: string | null;
  recordedBy: string;
  note: string | null;
};

/** 用藥紀錄新增請求（POST /api/medication-logs） */
export type MedicationLogDraft = {
  medicationId: string;
  date: string;
  scheduledTime: string;
  status: Exclude<MedicationLogStatus, 'unknown'>;
  note?: string;
};

export type DemoSnapshot = {
  person: {
    name: string;
    age: number;
    id: string;
    heightCm: number;
    condition: string;
    sex?: 'female' | 'male';
  };
  scenarioSessionId: string;
  // 家屬週報使用最後納入報表的運動日期，與最後選取的場次分開。
  familyReportThrough: string;
  familyCanViewCareStatus?: boolean;
  // 版本查驗固定比對的場次。和 scenarioSessionId 分開，避免新登錄場次蓋掉版本所屬場次。
  versionSessionId: string;
  followUpSessionId: string;
  sessions: Session[];
  plan: ExercisePlan | null;
  baselines: Baseline[];
  alerts: SafetyAlert[];
  intake: IntakeRecord[];
  agentLog: AgentEntry[];
  task: CareTask | null;
  help: HelpRequest | null;
  timeline: TimelineEntry[];
  versions: Version[];
  medications?: MedicationItem[];
  medicationLogs?: MedicationLogEntry[];
};

export type ActionRequest =
  | { role: Role; action: 'report'; note: string }
  | {
      role: Role;
      action:
        | 'accept'
        | 'adjust'
        | 'followup'
        | 'close'
        | 'help'
        | 'accept-help'
        | 'reset';
    };

export type VerifyMode = 'original' | 'source' | 'care';

export type VerifyRequest = { role: Role; versionId: string; mode: VerifyMode };

export type VerifyResult = {
  versionId: string;
  mode: VerifyMode;
  sourceValid: boolean;
  versionValid: boolean;
};

export type ApiError = { error: string };
