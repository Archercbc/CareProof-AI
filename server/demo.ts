import { createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  ActionRequest,
  AgentEntry,
  Baseline,
  CareStatus,
  CareTask,
  DemoSnapshot,
  Equipment,
  ExercisePlan,
  IntakeRecord,
  MedicationItem,
  MedicationLogDraft,
  MedicationLogEntry,
  SafetyAlert,
  Sample,
  Session,
  SessionDraft,
  StrengthSet,
  TimelineEntry,
  VerifyRequest,
  VerifyResult,
  Version,
} from '../shared/demo.js';
import { taipeiDateIso } from '../shared/encouragement.js';
import { assessRisk, type RiskAssessment } from '../shared/risk.js';
import { lockCase } from './db/cases.js';
import type { Db } from './db/db.js';
import { loadDemo, resetDemo, saveDemo } from './db/demo-store.js';
import type { DemoState, StoredVersion, VersionEnvelope } from './db/demo-store.js';

const caregiver = '林怡君（居服員）';
const device = 'T-SoX 智慧訓練台';
const primaryWeightKg = 57;

const devices: Record<Equipment, string> = {
  cycle: device,
  arm: 'T-SoX 居家手搖機',
  strength: 'T-SoX 數位重訓機',
};

type SessionSpec = {
  sequence: number;
  weightKg?: number;
  date: string;
  time?: string;
  equipment: Equipment;
  durationMinutes: number;
  targetMinutes?: number;
  gap?: Session['gap'];
  load?: number;
  rpe?: number;
  // 提早停止的分鐘
  stopAt?: number;
  // 停止原因，預設為心率超過上限
  stopReason?: 'heart-rate' | 'fatigue';
  // 長輩當下的自述
  selfReport?: string;
};

const round1 = (value: number) => Math.round(value * 10) / 10;
const average = (values: (number | null)[]) => {
  const present = values.filter((value): value is number => value !== null);
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
};

// ACSM 代謝公式：由功率推估攝氧量，再換算成 METs（運動強度估計值）
function metsFromWatts(equipment: Equipment, watts: number, bodyMassKg: number) {
  const work = watts * 6.12;
  if (equipment === 'arm') return (3 * work / bodyMassKg + 3.5) / 3.5;
  return (1.8 * work / bodyMassKg + 7) / 3.5;
}

const strengthPlan: Omit<StrengthSet, 'sets'>[] = [
  { exercise: '坐姿推胸', reps: 10, concentricKg: 8, eccentricKg: 10 },
  { exercise: '腿部推蹬', reps: 12, concentricKg: 20, eccentricKg: 24 },
  { exercise: '坐姿划船', reps: 10, concentricKg: 10, eccentricKg: 12 },
];

function makeSession(spec: SessionSpec): Session {
  const { sequence, equipment, gap = null, load = 2, stopAt: stopMinute } = spec;
  // 疲累中止：心率沒超標，但後段踩速下降、心率與血氧緩慢變差
  const fatigue = Boolean(stopMinute) && spec.stopReason === 'fatigue';
  const stopAt = fatigue ? undefined : stopMinute;
  const durationMinutes = stopMinute ?? spec.durationMinutes;
  const planned = spec.durationMinutes;
  const base = 72 + sequence % 4;
  // 確定性的小幅擺動，讓曲線像真實紀錄但每次啟動都一致
  const wobble = (minute: number) => ((sequence * 7 + minute * 13) % 5) - 2;
  const progress = Math.min(2, Math.floor(sequence / 5));

  const samples: Sample[] = Array.from({ length: durationMinutes + 1 }, (_, minute) => {
    const warm = Math.min(1, 0.55 + minute * 0.15);
    const cool = minute > planned - 2 ? 0.7 : 1;
    const fade = fatigue && minute > 7 ? 1 - (minute - 7) * 0.06 : 1;
    const effort = warm * cool * fade;
    const missing = Boolean(gap && minute >= gap.fromMinute && minute < gap.toMinute);
    let rpm: number | null = null;
    let watts: number;
    let resistance: number;
    let mets: number;

    if (equipment === 'strength') {
      const working = minute % 3 !== 2 && minute > 0;
      const exercise = strengthPlan[Math.floor(minute / 6) % strengthPlan.length];
      resistance = exercise.concentricKg + progress;
      watts = working ? Math.round(28 + resistance * 0.6 + wobble(minute)) : 0;
      mets = working ? 3.1 + wobble(minute) * 0.1 : 1.8;
    } else {
      const cadenceBase = equipment === 'arm' ? 40 : 48;
      rpm = Math.round(cadenceBase + 8 * effort + wobble(minute));
      resistance = load;
      watts = Math.round(rpm * load * (equipment === 'arm' ? 0.22 : 0.3) * effort);
      mets = metsFromWatts(equipment, watts, spec.weightKg ?? primaryWeightKg);
    }

    // 提早停止的場次心率持續爬升，第 9 分鐘首次超過上限
    const drift = fatigue && minute > 6 ? (minute - 6) * 3 : 0;
    const bpm = stopAt
      ? Math.round(base + 25 + minute * 3 + wobble(minute))
      : Math.round(base + (mets - 1) * 13 * Math.min(1, 0.6 + minute * 0.12) + wobble(minute) + drift);
    const fatigueSpo2 = fatigue ? (minute > 9 ? 3 : minute > 7 ? 2 : 0) : 0;
    return {
      minute,
      bpm: missing ? null : bpm,
      rpm,
      watts,
      resistance,
      mets: round1(mets),
      spo2: missing ? null : 97 - (effort > 0.95 && minute % 4 === 0 ? 1 : 0) - (stopAt && minute > 6 ? 1 : 0) - fatigueSpo2,
    };
  });

  const active = samples.slice(0, -1);
  const bpms = samples.map(({ bpm }) => bpm);
  const avgBpm = average(bpms);
  const avgRpm = average(samples.map(({ rpm }) => rpm));
  const avgWatts = average(active.map(({ watts }) => watts));
  const before = {
    systolic: stopAt ? 146 : 122 + (sequence % 5) * 2,
    diastolic: stopAt ? 88 : 72 + sequence % 3,
    bpm: base,
    spo2: 97,
  };

  return {
    id: `TSX-${String(sequence).padStart(3, '0')}`,
    date: spec.date,
    time: spec.time ?? '09:40',
    equipment,
    durationMinutes,
    targetMinutes: spec.targetMinutes ?? planned,
    missingMinutes: gap ? gap.toMinute - gap.fromMinute : 0,
    gap,
    samples,
    source: devices[equipment],
    conditions: equipment === 'strength' ? '數位重訓・向心離心模式' : `${equipment === 'arm' ? '手搖機' : '坐姿騎乘'}・阻力 ${load}`,
    avgBpm: avgBpm === null ? null : Math.round(avgBpm),
    peakBpm: Math.max(...bpms.filter((value): value is number => value !== null)),
    avgRpm: avgRpm === null ? null : Math.round(avgRpm),
    avgWatts: avgWatts === null ? null : Math.round(avgWatts),
    avgMets: round1(average(active.map(({ mets }) => mets)) ?? 1),
    workKj: round1(active.reduce((sum, { watts }) => sum + (watts ?? 0) * 60, 0) / 1000),
    rpe: spec.rpe ?? 4,
    before,
    after: {
      systolic: before.systolic + (stopAt ? 10 : 6 + sequence % 3),
      diastolic: before.diastolic + 2,
      bpm: base + (stopAt ? 22 : fatigue ? 26 : 9 + sequence % 4),
      spo2: fatigue ? 95 : 97,
    },
    strength: equipment === 'strength'
      ? strengthPlan.map((item) => ({
        ...item,
        sets: 2,
        concentricKg: item.concentricKg + progress,
        eccentricKg: item.eccentricKg + progress,
      }))
      : [],
    stoppedEarly: Boolean(stopMinute),
    stopReason: stopMinute ? (fatigue ? 'fatigue' : 'heart-rate') : null,
    selfReport: spec.selfReport ?? null,
  };
}

// 補入的歷史場次使用獨立編號，保留原有場次與後續人工登錄的流水號。
function historicalSession(spec: SessionSpec): Session {
  return { ...makeSession(spec), id: `TSX-H${String(spec.sequence).padStart(3, '0')}` };
}

const firstWeekRide = historicalSession({ sequence: 3, date: '2026-10-17', equipment: 'cycle', durationMinutes: 12, targetMinutes: 20, load: 1, rpe: 3 });
const octoberGap = historicalSession({ sequence: 6, date: '2026-10-23', equipment: 'cycle', durationMinutes: 14, targetMinutes: 20, gap: { fromMinute: 5, toMinute: 8 } });
const octoberRide = historicalSession({ sequence: 11, date: '2026-10-31', equipment: 'cycle', durationMinutes: 16, targetMinutes: 20 });
const novemberGap = makeSession({ sequence: 4, date: '2026-11-08', equipment: 'cycle', durationMinutes: 18, targetMinutes: 20, gap: { fromMinute: 8, toMinute: 10 } });

// 主範例：奶奶騎到一半心跳很快、覺得很喘，所以停止。不是缺資料。
const scenario = makeSession({
  sequence: 12, date: '2026-11-18', equipment: 'cycle', durationMinutes: 20, rpe: 8,
  stopAt: 11, stopReason: 'heart-rate', selfReport: '心跳好快、很喘，沒辦法繼續運動。',
});
const novemberRide = makeSession({ sequence: 7, date: '2026-11-12', equipment: 'cycle', durationMinutes: 20, load: 2, rpe: 4 });
const nextSession = makeSession({ sequence: 13, date: '2026-11-19', equipment: 'cycle', durationMinutes: 20 });
const mismatchSession = makeSession({ sequence: 10, date: '2026-11-16', time: '15:10', equipment: 'arm', durationMinutes: 15, rpe: 7 });
const sessions = [
  nextSession,
  scenario,
  makeSession({ sequence: 11, date: '2026-11-17', time: '10:20', equipment: 'strength', durationMinutes: 18, rpe: 5 }),
  mismatchSession,
  makeSession({ sequence: 9, date: '2026-11-14', equipment: 'cycle', durationMinutes: 18, targetMinutes: 20 }),
  makeSession({ sequence: 8, date: '2026-11-13', time: '10:20', equipment: 'strength', durationMinutes: 18, rpe: 5 }),
  novemberRide,
  makeSession({ sequence: 6, date: '2026-11-10', equipment: 'cycle', durationMinutes: 18, targetMinutes: 20 }),
  makeSession({ sequence: 5, date: '2026-11-09', time: '15:10', equipment: 'arm', durationMinutes: 12, targetMinutes: 15, rpe: 3 }),
  novemberGap,
  makeSession({ sequence: 3, date: '2026-11-06', time: '10:20', equipment: 'strength', durationMinutes: 15, targetMinutes: 18, rpe: 4 }),
  makeSession({ sequence: 2, date: '2026-11-04', equipment: 'cycle', durationMinutes: 16, targetMinutes: 20, rpe: 3 }),
  makeSession({ sequence: 1, date: '2026-11-02', equipment: 'cycle', durationMinutes: 15, targetMinutes: 20, load: 1, rpe: 3 }),
  octoberRide,
  historicalSession({ sequence: 10, date: '2026-10-30', time: '10:20', equipment: 'strength', durationMinutes: 15, targetMinutes: 18, rpe: 5 }),
  historicalSession({ sequence: 9, date: '2026-10-28', equipment: 'cycle', durationMinutes: 15, targetMinutes: 20, rpe: 3 }),
  historicalSession({ sequence: 8, date: '2026-10-26', equipment: 'cycle', durationMinutes: 14, targetMinutes: 20, load: 1, rpe: 3 }),
  historicalSession({ sequence: 7, date: '2026-10-25', time: '10:20', equipment: 'strength', durationMinutes: 15, targetMinutes: 18 }),
  octoberGap,
  historicalSession({ sequence: 5, date: '2026-10-21', time: '15:10', equipment: 'arm', durationMinutes: 12, targetMinutes: 15, rpe: 3 }),
  historicalSession({ sequence: 4, date: '2026-10-19', equipment: 'cycle', durationMinutes: 12, targetMinutes: 20, load: 1, rpe: 3 }),
  firstWeekRide,
  historicalSession({ sequence: 2, date: '2026-10-14', time: '15:10', equipment: 'arm', durationMinutes: 10, targetMinutes: 15, rpe: 3 }),
  historicalSession({ sequence: 1, date: '2026-10-12', equipment: 'cycle', durationMinutes: 10, targetMinutes: 20, load: 1, rpe: 3 }),
];

const plan: ExercisePlan = {
  startDate: '2026-11-02',
  weeklySessions: 4,
  minutesPerSession: 20,
  metsLow: 2.5,
  metsHigh: 4,
  bpmCeiling: 125,
  confirmedBy: '周映彤（醫療人員）',
  note: '出院後居家復能安排：每週騎乘 3 次、數位重訓 1 次；心率上限與強度範圍由醫療團隊確認（虛構）。',
};

const baselines: Baseline[] = [
  {
    date: '2026-10-30', label: '前測（本期計畫開始前）', source: 'InBody／金上達握力／宇康銀髮體適能（模擬）',
    weightKg: 56.8, muscleKg: 19.2, bodyFatPct: 31.5, gripKg: 16.4, vo2max: 15.8, sitToStand: 9, restingBpm: 76,
  },
  {
    date: '2026-11-17', label: '追蹤（本期計畫第 3 週）', source: 'InBody／金上達握力／宇康銀髮體適能（模擬）',
    weightKg: 57.1, muscleKg: 19.8, bodyFatPct: 30.6, gripKg: 18.1, vo2max: 17.2, sitToStand: 12, restingBpm: 72,
  },
];

const alerts: SafetyAlert[] = [
  {
    id: 'ALT-01',
    sessionId: scenario.id,
    time: '2026-11-18T09:51:00+08:00',
    level: 'stop',
    title: '心跳很快、很喘，運動中途停止',
    detail: `騎到第 ${scenario.durationMinutes} 分鐘心率 ${scenario.peakBpm}，高於上限 ${plan.bpmCeiling}。奶奶表示「${scenario.selfReport}」，設備提示停止。`,
    rule: `心率高於 ${plan.bpmCeiling} → 畫面提示停止運動，並直接通知指定居服員（不等待 Agent）`,
    notified: caregiver,
    resolution: '待居服員確認當下喘的情形，並回報教練是否降低下次強度。',
  },
  {
    id: 'ALT-02',
    sessionId: mismatchSession.id,
    time: '2026-11-16T15:27:00+08:00',
    level: 'watch',
    title: '自覺費力偏高',
    detail: `手搖機訓練後自評費力 ${mismatchSession.rpe} 分（0–10），高於安排的 3–5 分。`,
    rule: '自覺費力 ≥ 7 → 提醒教練於下次訓練前了解原因',
    notified: '陳信宇（運動教練）',
    resolution: '教練已排入下次訓練前詢問，暫不調整安排。',
  },
];

const intake: IntakeRecord[] = [
  {
    id: 'INT-01', receivedAt: '2026-11-19T10:00:01+08:00', device, sessionId: nextSession.id, check: 'complete',
    handling: '來源、單位與時間齊全，通過檢查', display: '納入三類報表與趨勢比較',
  },
  {
    id: 'INT-03', receivedAt: '2026-11-16T15:26:40+08:00', device: `${devices.arm}＋心率手環`, sessionId: mismatchSession.id, check: 'time-mismatch',
    handling: '手搖機與手環時鐘相差 3 分鐘，保留兩邊原始時間', display: '分開呈現，人員確認後再同步比較',
  },
  {
    id: 'INT-04', receivedAt: '2026-11-18T10:06:12+08:00', device, sessionId: scenario.id, check: 'duplicate',
    handling: '與既有紀錄雜湊相同，辨識為重複上傳', display: '同一筆資料不重複計算，也不重建待辦',
  },
  {
    id: 'INT-05', receivedAt: '2026-11-15T20:12:09+08:00', device: '未登錄藍牙裝置 FTMS-7C:2A', sessionId: null, check: 'unknown-source',
    handling: '裝置未在個案設定中登錄，標示待確認', display: '暫不納入分析，顯示需補充的來源資訊',
  },
];

const initialAgentLog: AgentEntry[] = [
  {
    id: 'AG-09', time: '2026-10-17T09:53:00+08:00', agent: 'family', kind: 'agent', title: '整理週末騎乘紀錄',
    detail: `奶奶今天騎了 ${firstWeekRide.durationMinutes} 分鐘。可以問問她，週末喜歡自己騎，還是有人陪著聊聊天？（${firstWeekRide.id}）`,
  },
  {
    id: 'AG-10', time: '2026-10-23T09:55:00+08:00', agent: 'family', kind: 'agent', title: '標出心率紀錄的空白時段',
    detail: `這次有 ${octoberGap.missingMinutes} 分鐘沒收到心率，原因還不清楚。訓練台記錄的 ${octoberGap.durationMinutes} 分鐘已全數計入。（${octoberGap.id}）`,
  },
  {
    id: 'AG-11', time: '2026-10-31T09:57:00+08:00', agent: 'family', kind: 'agent', title: '比對兩次週末騎乘時間',
    detail: `奶奶今天騎了 ${octoberRide.durationMinutes} 分鐘，比 10/17 多了 ${octoberRide.durationMinutes - firstWeekRide.durationMinutes} 分鐘。（${octoberRide.id}、${firstWeekRide.id}）`,
  },
  {
    id: 'AG-12', time: '2026-11-08T09:59:00+08:00', agent: 'family', kind: 'agent', title: '標示騎乘期間的心率缺口',
    detail: `騎乘 ${novemberGap.durationMinutes} 分鐘，其中 ${novemberGap.missingMinutes} 分鐘沒收到心率。這段資料保留空白，原因還不清楚。（${novemberGap.id}）`,
  },
  {
    id: 'AG-01', time: '2026-11-18T09:51:02+08:00', agent: 'care', kind: 'rule', title: '安全流程：心率超過上限',
    detail: `奶奶表示心跳好快、很喘。設備提示停止運動，直接通知${caregiver}，安全流程不等待 Agent。`,
  },
  {
    id: 'AG-02', time: '2026-11-18T10:04:00+08:00', agent: 'care', kind: 'human', title: '待居服員確認',
    detail: '尚未電話確認。下一次訪視要問當時喘的感覺，並看要不要降低強度。',
  },
  {
    id: 'AG-13', time: '2026-11-12T10:04:05+08:00', agent: 'family', kind: 'agent', title: '整理當天的運動紀錄',
    detail: `奶奶今天完成 ${novemberRide.durationMinutes} 分鐘騎乘。（${novemberRide.id}）`,
  },
  {
    id: 'AG-03', time: '2026-11-16T15:27:05+08:00', agent: 'coach', kind: 'agent', title: '標記手搖機時間不一致',
    detail: `${mismatchSession.id} 的手環與設備時間相差 3 分鐘，暫不做心率與功率同步比較。`,
  },
  {
    id: 'AG-04', time: '2026-11-18T10:00:05+08:00', agent: 'coach', kind: 'agent', title: `標記 ${scenario.id} 中途停止`,
    detail: `心跳升到 ${scenario.peakBpm}，超過上限 ${plan.bpmCeiling}，第 ${scenario.durationMinutes} 分鐘停止。下次先不要加阻力。`,
  },
  {
    id: 'AG-05', time: '2026-11-18T10:00:06+08:00', agent: 'elder', kind: 'agent', title: '產生今日成果摘要',
    detail: `以白話說明今天騎了 ${scenario.durationMinutes} 分鐘，心跳很快、很喘，先停下來是對的。`,
  },
  {
    id: 'AG-06', time: '2026-11-18T10:00:07+08:00', agent: 'family', kind: 'agent', title: '更新家屬摘要',
    detail: `奶奶騎到第 ${scenario.durationMinutes} 分鐘停下來，當時說「${scenario.selfReport}」設備已提示停止。（${scenario.id}）`,
  },
  {
    id: 'AG-07', time: '2026-11-18T10:00:08+08:00', agent: 'medical', kind: 'agent', title: '整理長期摘要與來源',
    detail: `彙整 ${sessions.filter(({ date }) => date <= scenario.date).length} 場紀錄、${baselines.length} 次前後測與 ${alerts.length} 件提醒，附資料來源與版本。`,
  },
  {
    id: 'AG-08', time: '2026-11-18T10:06:13+08:00', agent: 'care', kind: 'agent', title: '排除重複上傳',
    detail: `${scenario.id} 重複上傳一次，已辨識並排除，未重複建立待辦。`,
  },
];

const importedAt = '2026-11-18T10:00:02+08:00';
const initialDescription = '匯入運動紀錄：心跳很快、很喘，第 11 分鐘停止';

type CaseSeed = Pick<DemoSnapshot, 'person' | 'sessions' | 'baselines' | 'alerts' | 'intake' | 'agentLog'> & {
  scenario: Session;
  followUp: Session;
  completedFollowUp?: boolean;
  plan: ExercisePlan;
  weightKg: number;
  description: string;
  sharedWith: readonly string[];
  medications: MedicationItem[];
  medicationLogs: MedicationLogEntry[];
};

const sevenMedDates = [
  '2026-11-13',
  '2026-11-14',
  '2026-11-15',
  '2026-11-16',
  '2026-11-17',
  '2026-11-18',
  '2026-11-19',
] as const;

function buildDailyLogs(
  meds: MedicationItem[],
  recordedBy: string,
  overrides: Record<string, { status: MedicationLogEntry['status']; note: string | null }> = {},
  dates: readonly string[] = sevenMedDates,
): MedicationLogEntry[] {
  const logs: MedicationLogEntry[] = [];
  let seq = 1;
  for (const date of dates) {
    for (const med of meds) {
      for (const scheduledTime of med.scheduledTimes) {
        const key = `${date}|${med.id}|${scheduledTime}`;
        const custom = overrides[key];
        const status = custom?.status ?? 'taken';
        const loggedAt = status === 'missed'
          ? null
          : status === 'delayed'
            ? new Date(`${date}T09:05:00+08:00`).toISOString()
            : new Date(`${date}T${scheduledTime}:00+08:00`).toISOString();
        logs.push({
          id: `MLOG-${String(seq).padStart(2, '0')}`,
          medicationId: med.id,
          date,
          scheduledTime,
          status,
          loggedAt,
          recordedBy,
          note: custom?.note ?? null,
        });
        seq += 1;
      }
    }
  }
  return logs;
}

function medicationSeedForCase(caseId: string, personName: string): {
  medications: MedicationItem[];
  medicationLogs: MedicationLogEntry[];
} {
  const selfRecorder = `${personName}（長輩自記）`;
  switch (caseId) {
    case 'CP-001': {
      const medications: MedicationItem[] = [
        {
          id: 'MED-01',
          name: '康肯 (Bisoprolol)',
          genericName: 'Bisoprolol fumarate',
          category: 'beta_blocker',
          categoryLabel: '心率控制／乙型阻斷劑',
          dose: '2.5 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '心率控制與高血壓追蹤（虛構示範）',
          prescribedBy: '心臟內科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: ['blunts_heart_rate'],
          exerciseGuidance: '可能鈍化運動心率上升，運動強度評估建議併參自覺費力（RPE）與血壓反應。',
          linkedIndicators: ['cardiac_resting_hr'],
        },
        {
          id: 'MED-02',
          name: '脈優 (Amlodipine)',
          genericName: 'Amlodipine besylate',
          category: 'antihypertensive',
          categoryLabel: '降壓藥（鈣離子阻斷劑）',
          dose: '5 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '血壓控制（虛構示範）',
          prescribedBy: '心臟內科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: ['orthostatic_bp_drop'],
          exerciseGuidance: '運動結束後請留意運動後收縮壓下降與姿位性頭暈，起身前先靜坐緩和。',
          linkedIndicators: ['cardiac_resting_hr', 'metabolic'],
        },
      ];
      return {
        medications,
        medicationLogs: buildDailyLogs(medications, selfRecorder, {
          '2026-11-18|MED-01|08:00': { status: 'missed', note: '早上出門忘記帶藥' },
        }),
      };
    }
    case 'CP-002': {
      const medications: MedicationItem[] = [
        {
          id: 'MED-01',
          name: '艾必克凝 (Apixaban)',
          genericName: 'Apixaban',
          category: 'anticoagulant',
          categoryLabel: '口服抗凝血劑',
          dose: '2.5 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '心律不整相關抗凝血預防（虛構示範）',
          prescribedBy: '心臟內科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: ['fall_bleeding_caution'],
          exerciseGuidance: '運動與移動時請特別留意防跌與碰撞瘀青，避免高衝擊動作。',
          linkedIndicators: ['cardiac_resting_hr'],
        },
      ];
      return { medications, medicationLogs: buildDailyLogs(medications, caregiver) };
    }
    case 'CP-003': {
      const medications: MedicationItem[] = [
        {
          id: 'MED-01',
          name: '伯基 (Aspirin)',
          genericName: 'Aspirin',
          category: 'anticoagulant',
          categoryLabel: '抗血小板藥物',
          dose: '100 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '中風後次級預防（虛構示範）',
          prescribedBy: '神經內科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: ['fall_bleeding_caution'],
          exerciseGuidance: '復健與日常活動時留意防跌與四肢碰撞瘀青。',
          linkedIndicators: ['cardiac_resting_hr'],
        },
      ];
      return { medications, medicationLogs: buildDailyLogs(medications, selfRecorder) };
    }
    case 'CP-004': {
      const medications: MedicationItem[] = [
        {
          id: 'MED-01',
          name: '脈優 (Amlodipine)',
          genericName: 'Amlodipine besylate',
          category: 'antihypertensive',
          categoryLabel: '降壓藥（鈣離子阻斷劑）',
          dose: '5 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '血壓控制（虛構示範）',
          prescribedBy: '家醫科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: ['orthostatic_bp_drop'],
          exerciseGuidance: '重訓後緩慢起身並留意收縮壓變化與頭暈徵象。',
          linkedIndicators: ['cardiac_resting_hr'],
        },
      ];
      return { medications, medicationLogs: buildDailyLogs(medications, selfRecorder) };
    }
    case 'CP-005': {
      const medications: MedicationItem[] = [
        {
          id: 'MED-01',
          name: '達利全 (Carvedilol)',
          genericName: 'Carvedilol',
          category: 'beta_blocker',
          categoryLabel: '心衰用藥／乙型阻斷劑',
          dose: '6.25 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '心衰竭居家穩定追蹤（虛構示範）',
          prescribedBy: '心臟內科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: ['blunts_heart_rate'],
          exerciseGuidance: '乙型阻斷劑可能壓低運動心率，強度評估務必併參自覺費力（RPE）與喘度。',
          linkedIndicators: ['cardiac_resting_hr'],
        },
        {
          id: 'MED-02',
          name: '來適泄 (Furosemide)',
          genericName: 'Furosemide',
          category: 'diuretic',
          categoryLabel: '利尿劑',
          dose: '20 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '心衰竭體液調節（虛構示範）',
          prescribedBy: '心臟內科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: ['dehydration_drift'],
          exerciseGuidance: '留意水分攝取平衡、口渴、頭暈與運動中心率飄升。',
          linkedIndicators: ['cardiac_resting_hr', 'metabolic'],
        },
      ];
      return { medications, medicationLogs: buildDailyLogs(medications, caregiver) };
    }
    case 'CP-006': {
      const medications: MedicationItem[] = [
        {
          id: 'MED-01',
          name: '關節術後保養處方 (Glucosamine)',
          genericName: 'Glucosamine sulfate',
          category: 'bone_joint',
          categoryLabel: '骨關節復能輔助用藥',
          dose: '500 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '膝關節置換術後復能輔助（虛構示範）',
          prescribedBy: '骨科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: [],
          exerciseGuidance: '供下肢肌力復能背景參考，訓練時留意關節不適與腫脹。',
          linkedIndicators: ['sarcopenia'],
        },
      ];
      return { medications, medicationLogs: buildDailyLogs(medications, selfRecorder) };
    }
    case 'CP-007': {
      const medications: MedicationItem[] = [
        {
          id: 'MED-01',
          name: '適喘樂 (Tiotropium)',
          genericName: 'Tiotropium bromide',
          category: 'other',
          categoryLabel: '呼吸道支氣管擴張吸入劑',
          dose: '2.5 mcg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '慢性肺病日常氣道維持（虛構示範）',
          prescribedBy: '胸腔內科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: [],
          exerciseGuidance: '運動前確認依醫囑使用吸入劑並觀察呼吸順暢度與血氧。',
          linkedIndicators: ['metabolic', 'cardiac_resting_hr'],
        },
      ];
      return { medications, medicationLogs: buildDailyLogs(medications, selfRecorder) };
    }
    case 'CP-008': {
      const medications: MedicationItem[] = [
        {
          id: 'MED-01',
          name: '福善美 (Alendronate)',
          genericName: 'Alendronate sodium',
          category: 'bone_joint',
          categoryLabel: '骨質疏鬆用藥',
          dose: '70 mg',
          frequency: '每週日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '骨質疏鬆追蹤（虛構示範）',
          prescribedBy: '骨科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: [],
          exerciseGuidance: '供骨質與肌力復能背景參考，重訓與活動留意姿勢保護與防跌。',
          linkedIndicators: ['sarcopenia'],
        },
      ];
      return { medications, medicationLogs: buildDailyLogs(medications, selfRecorder, {}, ['2026-11-15']) };
    }
    case 'CP-009': {
      const medications: MedicationItem[] = [
        {
          id: 'MED-01',
          name: '庫魯化 (Metformin)',
          genericName: 'Metformin HCl',
          category: 'antidiabetic',
          categoryLabel: '口服降血糖藥',
          dose: '500 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '血糖控制（虛構示範）',
          prescribedBy: '新陳代謝科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: [],
          exerciseGuidance: '規律有氧與肌力訓練有助胰島素敏感度，請配合正常進食。',
          linkedIndicators: ['metabolic'],
        },
        {
          id: 'MED-02',
          name: '瑪爾胰 (Glimepiride)',
          genericName: 'Glimepiride',
          category: 'antidiabetic',
          categoryLabel: '磺醯脲類降血糖藥',
          dose: '1 mg',
          frequency: '每日早上 1 次',
          scheduledTimes: ['08:00'],
          indication: '血糖控制（虛構示範）',
          prescribedBy: '新陳代謝科 示範門診（虛構示範）',
          active: true,
          exerciseFlags: ['hypoglycemia_risk'],
          exerciseGuidance: '運動消耗較高或未進食時須留意低血糖徵象（冒冷汗、發抖、異常疲累）。',
          linkedIndicators: ['metabolic'],
        },
      ];
      return {
        medications,
        medicationLogs: buildDailyLogs(medications, selfRecorder, {
          '2026-11-19|MED-02|08:00': { status: 'delayed', note: '早餐較晚吃，延後約 1 小時服用' },
        }),
      };
    }
    case 'CP-010':
    default:
      return { medications: [], medicationLogs: [] };
  }
}

function makeCaseSeeds(): CaseSeed[] {
  // 展示帳號 care／coach／medical 每位都看得到；另一位同角色的人依個案輪流加入。
  const baseTeam = ['care', 'coach', 'medical'] as const;
  const profiles = [
    { id: 'CP-002', name: '陳伯伯', age: 81, sex: 'male' as const, heightCm: 166, weightKg: 64, condition: '心律不整居家追蹤（虛構）', equipment: 'cycle' as const, minutes: 20, kind: 'gap' as const, extra: 'coach-b' },
    { id: 'CP-003', name: '林阿姨', age: 72, sex: 'female' as const, heightCm: 156, weightKg: 53, condition: '中風後上肢活動（虛構）', equipment: 'arm' as const, minutes: 15, kind: 'safe' as const, extra: 'care-b' },
    { id: 'CP-004', name: '李爺爺', age: 79, sex: 'male' as const, heightCm: 169, weightKg: 68, condition: '居家肌力訓練（虛構）', equipment: 'strength' as const, minutes: 18, kind: 'heart' as const, extra: 'medical-b' },
    { id: 'CP-005', name: '張奶奶', age: 80, sex: 'female' as const, heightCm: 150, weightKg: 49, condition: '心衰竭出院後追蹤（虛構）', equipment: 'cycle' as const, minutes: 20, kind: 'rpe' as const, extra: 'coach-b' },
    { id: 'CP-006', name: '吳爺爺', age: 84, sex: 'male' as const, heightCm: 168, weightKg: 61, condition: '膝關節置換術後（虛構）', equipment: 'strength' as const, minutes: 18, kind: 'safe' as const, extra: 'care-b' },
    { id: 'CP-007', name: '黃伯伯', age: 69, sex: 'male' as const, heightCm: 170, weightKg: 72, condition: '慢性肺病居家運動（虛構）', equipment: 'cycle' as const, minutes: 20, kind: 'heart' as const, extra: 'medical-b' },
    { id: 'CP-008', name: '蔡阿姨', age: 71, sex: 'female' as const, heightCm: 158, weightKg: 55, condition: '骨質疏鬆上肢訓練（虛構）', equipment: 'arm' as const, minutes: 15, kind: 'safe' as const, extra: 'coach-b' },
    { id: 'CP-009', name: '許爺爺', age: 86, sex: 'male' as const, heightCm: 165, weightKg: 58, condition: '糖尿病合併肌少（虛構）', equipment: 'cycle' as const, minutes: 20, kind: 'fatigue' as const, extra: 'care-b' },
    { id: 'CP-010', name: '劉奶奶', age: 75, sex: 'female' as const, heightCm: 154, weightKg: 52, condition: '一般體能維持（虛構）', equipment: 'cycle' as const, minutes: 20, kind: 'safe' as const, extra: 'medical-b' },
  ];
  const additional = profiles.map<CaseSeed>(({ equipment, minutes, weightKg, kind, extra, ...person }, index) => {
    const sequence = (index + 1) * 100;
    const spec = { equipment, weightKg, durationMinutes: minutes };
    const gapped = kind === 'gap';
    const first = makeSession({ ...spec, sequence, date: '2026-11-18', ...(gapped ? { gap: { fromMinute: 8, toMinute: 12 } } : {}) });
    const urgent = kind === 'heart';
    const next = makeSession({
      ...spec, sequence: sequence + 1, date: '2026-11-19',
      ...(urgent ? { stopAt: 10, rpe: 7 } : {}),
      ...(kind === 'rpe' ? { rpe: 8 } : {}),
      ...(kind === 'fatigue' ? { stopAt: 11, stopReason: 'fatigue' as const, rpe: 7, selfReport: '我有點喘，先休息。' } : {}),
    });
    const sharedWith = [...baseTeam, extra];
    const caseAlerts: SafetyAlert[] = urgent ? [{
      id: 'ALT-01',
      sessionId: next.id,
      time: '2026-11-19T09:50:00+08:00',
      level: 'stop',
      title: '運動中心率超過安全上限',
      detail: `第 ${next.durationMinutes} 分鐘心率 ${next.peakBpm}，高於上限 ${plan.bpmCeiling}，設備提示停止。`,
      rule: `心率高於 ${plan.bpmCeiling} → 畫面提示停止運動，並直接通知指定居服員（不等待 Agent）`,
      notified: caregiver,
      resolution: '待醫療人員確認是否調整重量。',
    }] : [];
    const medSeed = medicationSeedForCase(person.id, person.name);
    return {
      person, scenario: first, followUp: next, sessions: [next, first], weightKg, sharedWith,
      plan: { ...plan, startDate: first.date, minutesPerSession: minutes, note: '依個案安排進行居家運動（虛構）。' },
      baselines: [], alerts: caseAlerts,
      intake: gapped ? [{
        id: 'INT-02', receivedAt: '2026-11-18T10:00:02+08:00', device: `${devices[equipment]}＋心率手環`, sessionId: first.id, check: 'gap',
        handling: '保留有效資料，標記第 8–12 分鐘心率缺測', display: '明確顯示缺口，不自行補成正常數值',
      }] : [],
      agentLog: [], description: gapped ? '匯入運動紀錄並標記心率缺測' : '匯入居家運動示範紀錄',
      ...medSeed,
    };
  });
  const primaryMeds = medicationSeedForCase('CP-001', '王奶奶');
  return [{
    person: { id: 'CP-001', name: '王奶奶', age: 77, sex: 'female', heightCm: 152, condition: '髖關節置換術後居家復能（虛構）' },
    scenario, followUp: nextSession, completedFollowUp: true, sessions, baselines, alerts, intake, agentLog: initialAgentLog, plan,
    weightKg: primaryWeightKg, sharedWith: ['family', 'care', 'coach', 'medical'], description: initialDescription,
    ...primaryMeds,
  }, ...additional];
}

export const demoCaseSeeds = makeCaseSeeds();

export function seedForCase(caseId: string, templateId = caseId): CaseSeed {
  const template = demoCaseSeeds.find(({ person }) => person.id === templateId) ?? demoCaseSeeds[0];
  return { ...template, person: { ...template.person, id: caseId } };
}

type CareAction = 'accept' | 'adjust' | 'followup' | 'close';

const careSteps = {
  accept: {
    from: 'pending',
    to: 'accepted',
    time: '2026-11-19T09:00:00+08:00',
    title: '居服員已接手',
    detail: '已接受回訪確認待辦，準備於下次回訪時查核。',
    requirement: '有待接手的本人回報時才能接手。',
  },
  adjust: {
    from: 'accepted',
    to: 'adjusted',
    time: '2026-11-19T09:10:00+08:00',
    title: '已記錄回訪重點',
    detail: '居服員已記錄回訪重點，安排下一場運動後再訪。',
    requirement: '請先接手待辦，再記錄回訪重點。',
  },
  followup: {
    from: 'adjusted',
    to: 'followup',
    time: '2026-11-19T10:05:00+08:00',
    title: '已完成回訪',
    detail: '居服員已核對下一場運動紀錄。',
    requirement: '請先記錄回訪重點，再記錄下一場回訪。',
  },
  close: {
    from: 'followup',
    to: 'closed',
    time: '2026-11-19T10:08:00+08:00',
    title: '居服員確認結案',
    detail: '已確認回訪結果，保留本人回報與每次處理版本。',
    requirement: '請先完成回訪紀錄，再結案。',
  },
} satisfies Record<CareAction, {
  from: CareStatus;
  to: CareStatus;
  time: string;
  title: string;
  detail: string;
  requirement: string;
}>;

export class DemoError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function hash(salt: string, layer: 'source' | 'version', fields: unknown[]) {
  return createHash('sha256').update(JSON.stringify([layer, salt, fields])).digest('hex');
}

// 資料層涵蓋整場紀錄：所有逐分鐘取樣、彙總、前後量測與重訓組數
export function digestSource(salt: string, session: Session) {
  return hash(salt, 'source', [session]);
}

function digestVersion(salt: string, envelope: VersionEnvelope) {
  const { id, previousId, time, actor, description, sourceDigest, previousDigest, care } = envelope;
  return hash(salt, 'version', [
    id, previousId, time, actor, description, sourceDigest, previousDigest,
    care ? [care.id, care.status, care.report, care.owner, care.due] : null,
  ]);
}

function storeVersion(
  salt: string,
  view: Omit<Version, 'versionDigest' | 'previousId'>,
  previous: StoredVersion | undefined,
  care: CareTask | null,
): StoredVersion {
  const previousId = previous?.view.id ?? null;
  const previousDigest = previous?.view.versionDigest ?? null;
  const envelope = { ...view, previousId, previousDigest, care };

  return {
    view: { ...view, previousId, versionDigest: digestVersion(salt, envelope) },
    envelope,
  };
}

function nextSequence(list: readonly Session[]) {
  return list.reduce((max, item) => {
    const match = /^TSX-(\d+)$/.exec(item.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0) + 1;
}

function sessionKey(item: { date: string; time: string; equipment: Equipment }) {
  return `${item.date}|${item.time}|${item.equipment}`;
}

// 人工只填一個心率時，保留那一個點；不把它複製成整場逐分鐘設備取樣
function loggedSession(draft: SessionDraft, sequence: number, seed: CaseSeed): Session {
  const { equipment, durationMinutes, resistance, rpm, bpm, rpe } = draft;
  const missing = bpm === null;
  const kg = draft.strength?.concentricKg ?? resistance;
  const watts = equipment === 'strength'
    ? Math.round(28 + kg * 0.6)
    : Math.round((rpm ?? 0) * resistance * (equipment === 'arm' ? 0.22 : 0.3));
  const mets = equipment === 'strength' ? 3.1 : round1(metsFromWatts(equipment, watts, seed.weightKg));
  const sample: Sample = {
    minute: 0,
    bpm,
    rpm: equipment === 'strength' ? null : rpm,
    watts,
    resistance: equipment === 'strength' ? kg : resistance,
    mets,
    spo2: null,
  };
  const label = equipment === 'arm' ? '手搖機' : equipment === 'strength' ? '數位重訓' : '坐姿騎乘';
  return {
    id: `TSX-${String(sequence).padStart(3, '0')}`,
    date: draft.date,
    time: draft.time,
    equipment,
    durationMinutes,
    targetMinutes: seed.plan.minutesPerSession,
    missingMinutes: missing ? durationMinutes : 0,
    gap: missing ? { fromMinute: 0, toMinute: durationMinutes } : null,
    // 缺測不補點；有填心率也只留人工的那一個點
    samples: missing ? [] : [sample],
    source: missing ? `居服員登錄・${label}・心率缺測` : `居服員登錄・${label}・人工單點`,
    conditions: missing
      ? '沒有逐分鐘設備取樣。心率未填，不補值。踏頻與阻力若有填，功率與強度只是估算。'
      : '心率只有登錄的一個數值。功率與強度依阻力、踏頻估算，不是設備逐分鐘取樣。',
    avgBpm: bpm,
    peakBpm: bpm,
    avgRpm: equipment === 'strength' ? null : rpm,
    avgWatts: watts,
    avgMets: mets,
    workKj: missing ? 0 : round1(watts * 60 / 1000),
    rpe,
    before: null,
    after: null,
    strength: draft.strength
      ? [{ exercise: draft.strength.exercise, sets: 1, reps: 10, concentricKg: draft.strength.concentricKg, eccentricKg: draft.strength.eccentricKg }]
      : [],
    stoppedEarly: false,
  };
}

export function initialState(seed: CaseSeed = demoCaseSeeds[0]): DemoState {
  const salt = randomBytes(16).toString('hex');
  const sourceDigest = digestSource(salt, seed.scenario);
  const timeline: TimelineEntry[] = [{
    id: 'EVT-01',
    time: importedAt,
    actor: seed.scenario.source,
    title: '運動紀錄已匯入',
    detail: seed.scenario.stopReason === 'heart-rate'
      ? `目標 ${seed.scenario.targetMinutes} 分鐘，第 ${seed.scenario.durationMinutes} 分鐘因心跳很快、很喘而停止。長輩表示：「${seed.scenario.selfReport ?? ''}」`
      : seed.scenario.stopReason === 'fatigue'
      ? `目標 ${seed.scenario.targetMinutes} 分鐘，第 ${seed.scenario.durationMinutes} 分鐘中止。長輩表示：「${seed.scenario.selfReport ?? ''}」`
      : seed.scenario.missingMinutes
      ? `運動完成 ${seed.scenario.durationMinutes} 分鐘，心率缺測 ${seed.scenario.missingMinutes} 分鐘。保留原始缺口。`
      : `運動完成 ${seed.scenario.durationMinutes} 分鐘，心率紀錄完整。`,
  }];
  const initial = storeVersion(salt, {
    id: 'v1',
    time: importedAt,
    actor: seed.scenario.source,
    description: seed.description,
    sourceDigest,
  }, undefined, null);
  return {
    salt,
    sourceDigest,
    sessions: [...seed.sessions],
    focusSessionId: null,
    extraIntake: [],
    extraAlerts: [],
    task: null,
    help: null,
    timeline,
    agentLog: [...seed.agentLog],
    versions: [initial],
    medications: [...seed.medications],
    medicationLogs: [...seed.medicationLogs],
  };
}

// 每一步處理後，Agent 依規則自主完成的工作；未列出的步驟只留人員紀錄
function agentFollowUps({ scenario, followUp }: Pick<CaseSeed, 'scenario' | 'followUp'>): Partial<Record<CareAction, { title: string; detail: string; offsetSeconds: number }>> {
  return {
    adjust: {
      title: '排程回訪提醒',
      detail: `已設定下一場運動 ${followUp.id} 完成後提醒居服員回訪；未結案前不會消失，也不重複提醒。`,
      offsetSeconds: 1,
    },
    followup: {
      title: '回訪時間到達，整理前後紀錄',
      detail: scenario.stopReason === 'heart-rate'
        ? `${scenario.id} 因心跳很快、很喘，於第 ${scenario.durationMinutes} 分鐘停止；${followUp.id} 完成 ${followUp.durationMinutes} 分鐘。`
        : scenario.stopReason === 'fatigue'
        ? `${scenario.id} 未完成（${scenario.durationMinutes}／${scenario.targetMinutes} 分鐘，長輩自述很累、很喘）；${followUp.id} 完成 ${followUp.durationMinutes} 分鐘。已整理成交班摘要供居服員確認。`
        : `${scenario.id} 缺測 ${scenario.missingMinutes} 分鐘；${followUp.id} 心率完整。已整理成交班摘要供居服員確認。`,
      offsetSeconds: -60,
    },
  };
}

export type DemoOptions = { db: Db; now: () => number; caseId?: string };
/** 在 lockCase 與 loadDemo 之後、套用動作之前呼叫；丟錯就整個交易回滾，什麼都不寫。reset 不呼叫 guard。 */
export type Guard = (tx: Db, state: DemoState) => Promise<void> | void;
export type Demo = {
  snapshot(): Promise<DemoSnapshot>;
  view(state: Readonly<DemoState>, tx: Db): Promise<DemoSnapshot>;
  apply(request: ActionRequest, guard?: Guard): Promise<DemoSnapshot>;
  /** 在同一個上鎖的交易裡執行 fn（載入的 state 加上 tx）。state 唯讀，改了不會寫回個案狀態。 */
  withCase<T>(fn: (tx: Db, state: Readonly<DemoState>) => Promise<T>): Promise<T>;
  verify(request: VerifyRequest): Promise<VerifyResult>;
  recordSessions(entries: SessionDraft[], guard?: Guard): Promise<DemoSnapshot>;
  recordMedicationLog(
    draft: MedicationLogDraft,
    recordedBy: string,
    nowIso: string,
    guard?: Guard,
    options?: { demoSwitch?: boolean },
  ): Promise<DemoSnapshot>;
  logAgent(entry: Omit<AgentEntry, 'id'>, guard?: Guard): Promise<DemoSnapshot>;
};

export function snapshot(state: Readonly<DemoState>, seed: CaseSeed = demoCaseSeeds[0]): DemoSnapshot {
  const { person, plan, baselines, alerts, intake } = seed;
  // 場次編號可能留自舊版案例。種子的事件只附在內容相符的場次上。
  const recorded = new Map(state.sessions.map((session) => [session.id, session]));
  const comparable = (session: Session) => ({ ...session, stopReason: session.stopReason ?? null, selfReport: session.selfReport ?? null });
  const matched = new Set(seed.sessions.filter((session) => {
    const current = recorded.get(session.id);
    return current && isDeepStrictEqual(comparable(current), comparable(session));
  }).map(({ id }) => id));
  // 種子的預設回訪不會推進週報。案例已匯入的回訪須與現有場次相符才計入。
  const reportedThrough = seed.completedFollowUp && matched.has(seed.scenario.id) && matched.has(seed.followUp.id)
    ? seed.followUp.date : seed.scenario.date;
  const logged = new Set(state.extraIntake.map(({ sessionId }) => sessionId));
  const familyReportThrough = state.sessions.reduce((latest, { id, date }) =>
    logged.has(id) && date > latest ? date : latest, reportedThrough);
  return {
    person,
    scenarioSessionId: state.focusSessionId ?? seed.scenario.id,
    familyReportThrough,
    versionSessionId: seed.scenario.id,
    followUpSessionId: seed.followUp.id,
    sessions: state.sessions,
    plan,
    baselines,
    alerts: [...alerts.filter(({ sessionId }) => matched.has(sessionId)), ...state.extraAlerts],
    intake: [...intake.filter(({ sessionId }) => sessionId === null || matched.has(sessionId)), ...state.extraIntake],
    agentLog: [...state.agentLog].sort((left, right) => right.time.localeCompare(left.time)),
    task: state.task,
    help: state.help,
    timeline: [...state.timeline].sort((left, right) => right.time.localeCompare(left.time)),
    versions: state.versions.map(({ view }) => view),
    medications: state.medications,
    medicationLogs: state.medicationLogs,
  };
}

function record(state: DemoState, time: string, actor: string, title: string, detail: string) {
  const id = `EVT-${String(state.timeline.length + 1).padStart(2, '0')}`;
  state.timeline.push({ id, time, actor, title, detail });
}

function log(
  state: DemoState, time: string, agent: AgentEntry['agent'], kind: AgentEntry['kind'], title: string, detail: string,
) {
  const id = `AG-${String(state.agentLog.length + 1).padStart(2, '0')}`;
  state.agentLog.push({ id, time, agent, kind, title, detail });
}

function shift(time: string, seconds: number) {
  // 維持台北時區字串，讓事件依字串排序時順序正確
  const taipei = new Date(Date.parse(time) + seconds * 1000 + 8 * 60 * 60 * 1000);
  return taipei.toISOString().slice(0, 19) + '+08:00';
}

function report(state: DemoState, note: string, person: CaseSeed['person']) {
  if (state.task) {
    if (state.task.report === note) return;
    throw new DemoError(409, '這場運動已有一筆配戴回報，可從居服工作台繼續處理。');
  }
  state.task = {
    id: person.id.replace('CP-', 'CARE-'),
    status: 'pending',
    report: note,
    owner: caregiver,
    due: '2026-11-19T18:00:00+08:00',
  };
  record(state, '2026-11-18T10:03:00+08:00', person.name, '已收到本人回報', note);
  record(state, '2026-11-18T10:03:01+08:00', 'CareProof 規則引擎', '已建立配戴確認待辦',
    `已產生給${caregiver}的站內通知，等待接手。`);
  log(state, '2026-11-18T10:03:00+08:00', 'elder', 'agent', '記錄本人回報',
    `記錄${person.name}回報「${note}」，標示為本人回報，與設備紀錄分開保存。`);
  log(state, '2026-11-18T10:03:01+08:00', 'care', 'agent', '建立待辦並通知居服員',
    `依規則自動建立配戴確認待辦，指派${caregiver}，期限 11/19 18:00。`);
}

function advance(state: DemoState, action: CareAction, seed: CaseSeed) {
  const step = { ...careSteps[action] };
  const scenario = state.sessions.find(({ id }) => id === seed.scenario.id) ?? seed.scenario;
  const followUp = state.sessions.find(({ id }) => id === seed.followUp.id) ?? seed.followUp;
  if (action === 'followup') {
    step.detail = scenario.stopReason === 'heart-rate'
      ? `居服員確認心跳很快、很喘的情形，並核對下一場運動 ${followUp.id}：完成 ${followUp.durationMinutes} 分鐘。`
      : scenario.stopReason === 'fatigue'
      ? `居服員回訪確認呼吸與疲勞狀況，並核對下一場運動 ${followUp.id}：完成 ${followUp.durationMinutes} 分鐘。`
      : `居服員核對下一場運動 ${followUp.id} 的紀錄。`;
  }
  if (state.task?.status !== step.from) {
    throw new DemoError(409, step.requirement);
  }
  const care = { ...state.task, status: step.to };
  const version = storeVersion(state.salt, {
    id: `v${state.versions.length + 1}`,
    time: step.time,
    actor: caregiver,
    description: step.detail,
    sourceDigest: state.sourceDigest,
  }, state.versions[0], care);
  state.task = care;
  state.versions.unshift(version);
  record(state, step.time, caregiver, step.title, step.detail);
  log(state, step.time, 'care', 'human', step.title, step.detail);
  const agentStep = agentFollowUps({ scenario, followUp })[action];
  if (agentStep) log(state, shift(step.time, agentStep.offsetSeconds), 'care', 'agent', agentStep.title, agentStep.detail);
}

function requestHelp(state: DemoState, person: CaseSeed['person']) {
  if (state.help) return;
  state.help = { status: 'notified', recipient: caregiver };
  record(state, '2026-11-20T09:45:00+08:00', person.name, '主動求助',
    `運動中發出求助。已產生給${caregiver}的站內通知，等待接手。`);
  log(state, '2026-11-20T09:45:00+08:00', 'care', 'rule', '安全流程：本人求助',
    `直接通知${caregiver}，不等待 Agent 或存證處理。`);
}

function acceptHelp(state: DemoState) {
  if (state.help?.status !== 'notified') {
    throw new DemoError(409, '目前沒有等待接手的求助通知。');
  }
  state.help = { ...state.help, status: 'accepted' };
  record(state, '2026-11-20T09:46:00+08:00', caregiver, '求助已有人接手',
    '居服員已在工作台確認接手。');
  log(state, '2026-11-20T09:46:00+08:00', 'care', 'human', '求助已有人接手', '居服員已在工作台確認接手。');
}

function recordSessions(state: DemoState, entries: SessionDraft[], seed: CaseSeed) {
  const { intake, alerts, plan } = seed;
  const seen = new Set(state.sessions.map(sessionKey));
  for (const entry of entries) {
    const key = sessionKey(entry);
    if (seen.has(key)) throw new DemoError(409, '同一日期、時間與器材的場次已經登錄過。');
    seen.add(key);
  }
  let sequence = nextSequence(state.sessions);
  let intakeSeq = [...intake, ...state.extraIntake].reduce((max, item) => {
    const match = /^INT-(\d+)$/.exec(item.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  let alertSeq = [...alerts, ...state.extraAlerts].reduce((max, item) => {
    const match = /^ALT-(\d+)$/.exec(item.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  const created: Session[] = [];
  const newIntake: IntakeRecord[] = [];
  const newAlerts: SafetyAlert[] = [];
  for (const entry of entries) {
    const session = loggedSession(entry, sequence, seed);
    sequence += 1;
    intakeSeq += 1;
    created.push(session);
    const receivedAt = `${entry.date}T${entry.time}:00+08:00`;
    newIntake.push({
      id: `INT-${String(intakeSeq).padStart(2, '0')}`,
      receivedAt,
      device: session.source,
      sessionId: session.id,
      check: entry.bpm === null ? 'gap' : 'complete',
      handling: entry.bpm === null
        ? '未填心率，整場標為缺測，不補值，不標成資料完整'
        : '只收到一個心率數值，列為人工單點，不展開成逐分鐘取樣',
      display: '三類報表使用同一場次編號、運動分鐘與缺測狀態',
    });
    if (entry.bpm !== null && entry.bpm > plan.bpmCeiling) {
      alertSeq += 1;
      newAlerts.push({
        id: `ALT-${String(alertSeq).padStart(2, '0')}`,
        sessionId: session.id,
        time: receivedAt,
        level: 'watch',
        title: '登錄心率高於安排上限',
        detail: `登錄心率 ${entry.bpm}，高於醫療團隊設定的上限 ${plan.bpmCeiling}。已記錄，不自動停止運動。`,
        rule: `心率高於 ${plan.bpmCeiling} → 標示留意，不自動停止`,
        notified: caregiver,
        resolution: '已記錄，留待人員查看。',
      });
    }
  }
  state.sessions = [...created, ...state.sessions];
  state.focusSessionId = created.at(-1)?.id ?? state.focusSessionId;
  state.extraIntake.push(...newIntake);
  state.extraAlerts.push(...newAlerts);
}

function nextMedicationLogId(logs: readonly MedicationLogEntry[]): string {
  const maxSeq = logs.reduce((max, item) => {
    const match = /^MLOG-(\d+)$/.exec(item.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `MLOG-${String(maxSeq + 1).padStart(2, '0')}`;
}

function recordMedicationLog(
  state: DemoState,
  draft: MedicationLogDraft,
  recordedBy: string,
  nowIso: string,
  options?: { demoSwitch?: boolean },
) {
  const med = state.medications.find((item) => item.id === draft.medicationId && item.active);
  if (!med) {
    throw new DemoError(400, '找不到對應的現行用藥項目。');
  }
  if (med.scheduledTimes.length > 0 && !med.scheduledTimes.includes(draft.scheduledTime)) {
    throw new DemoError(400, '服藥時段須符合現行醫囑排程時段。');
  }
  const todayTaipei = taipeiDateIso(Date.parse(nowIso));
  let maxAllowedDate = todayTaipei;
  if (options?.demoSwitch !== false) {
    const anchorDates = [
      '2026-11-20',
      ...state.sessions.map((item) => item.date),
      ...state.medicationLogs.map((item) => item.date),
    ];
    for (const date of anchorDates) {
      if (date > maxAllowedDate) maxAllowedDate = date;
    }
  }
  if (draft.date > maxAllowedDate) {
    throw new DemoError(400, `服藥日期不可晚於允許之最新日期（${maxAllowedDate}）。`);
  }
  const duplicate = state.medicationLogs.some(
    (entry) =>
      entry.medicationId === draft.medicationId &&
      entry.date === draft.date &&
      entry.scheduledTime === draft.scheduledTime,
  );
  if (duplicate) {
    throw new DemoError(409, '該時段已登錄服藥紀錄');
  }
  const entry: MedicationLogEntry = {
    id: nextMedicationLogId(state.medicationLogs),
    medicationId: draft.medicationId,
    date: draft.date,
    scheduledTime: draft.scheduledTime,
    status: draft.status,
    loggedAt: nowIso,
    recordedBy,
    note: draft.note?.trim() ? draft.note.trim() : null,
  };
  state.medicationLogs.push(entry);
  // 日誌防洩漏不變量：timeline_events 禁止寫入藥名、劑量或使用者 note
  const taipeiTime = new Date(Date.parse(nowIso) + 8 * 60 * 60 * 1000).toISOString().slice(0, 19) + '+08:00';
  record(
    state,
    taipeiTime,
    recordedBy,
    '已更新服藥狀態紀錄',
    '新增一筆服藥執行狀態紀錄（明細見授權用藥紀錄）。',
  );
}

function applyAction(state: DemoState, request: ActionRequest, seed: CaseSeed) {
  switch (request.action) {
    case 'reset': throw new Error('reset 要走 resetDemo，不經過 write');
    case 'report': report(state, request.note, seed.person); break;
    case 'help': requestHelp(state, seed.person); break;
    case 'accept-help': acceptHelp(state); break;
    default: advance(state, request.action, seed);
  }
}

function verify(state: DemoState, { versionId, mode }: VerifyRequest, scenario: Session): VerifyResult {
  const stored = state.versions.find(({ view }) => view.id === versionId);
  if (!stored) throw new DemoError(404, '找不到這筆紀錄版本。');

  // 場次取自資料庫載入的狀態，資料庫內的場次被改就驗得出來
  const scenarioSession = state.sessions.find(({ id }) => id === scenario.id);
  if (!scenarioSession) throw new Error(`資料庫缺少場次 ${scenario.id}`);
  const source = mode === 'source'
    ? { ...scenarioSession, durationMinutes: scenarioSession.durationMinutes + 1 }
    : scenarioSession;
  const envelope = mode === 'care'
    ? { ...stored.envelope, actor: '示範中被改寫的登錄人員' }
    : stored.envelope;
  const parent = state.versions.find(({ view }) => view.id === envelope.previousId);

  return {
    versionId,
    mode,
    sourceValid: digestSource(state.salt, source) === stored.view.sourceDigest,
    versionValid: digestVersion(state.salt, envelope) === stored.view.versionDigest
      && envelope.previousDigest === (parent?.view.versionDigest ?? null),
  };
}

export async function storedCaseSeed(db: Db, caseId: string): Promise<CaseSeed> {
  const [row] = await db.query<{ template_id: string; name: string | null; age: number | null }>(
    `select s.template_id, c.name, c.age from case_state s join cases c on c.id = s.case_id where c.id = $1`, [caseId]);
  if (!row) throw new Error(`資料庫裡沒有個案 ${caseId} 的示範資料；請先執行 npm run db:seed。`);
  const seed = seedForCase(caseId, row.template_id);
  const person = { ...seed.person, name: row.name ?? seed.person.name, age: row.age ?? seed.person.age };
  return { ...seed, person };
}

// 個案名單用的風險等級：以資料庫中目前的場次與事件計算，pendingHelp 由呼叫端依授權決定是否帶入
export async function caseRisk(db: Db, caseId: string, options: { pendingHelp?: boolean; exerciseDetail: boolean }): Promise<RiskAssessment> {
  const seed = await storedCaseSeed(db, caseId);
  const current = snapshot((await loadDemo(db, caseId)).state, seed);
  return assessRisk({ sessions: current.sessions, alerts: current.alerts, plan: current.plan, ...options });
}

export async function createDemo({ db, caseId = 'CP-001' }: DemoOptions): Promise<Demo> {
  // 啟動時不寫入任何資料：個案由 npm run db:seed 種子
  const template = await storedCaseSeed(db, caseId);
  const view = async (state: Readonly<DemoState>, tx: Db) => snapshot(state, await storedCaseSeed(tx, caseId));
  const write = (fn: (state: DemoState, seed: CaseSeed) => void, guard?: Guard) => db.transaction(async (tx) => {
    await lockCase(tx, caseId);
    const loaded = await loadDemo(tx, caseId);
    await guard?.(tx, loaded.state);
    const seed = await storedCaseSeed(tx, caseId);
    fn(loaded.state, seed);
    await saveDemo(tx, caseId, loaded);
    return snapshot(loaded.state, seed);
  });
  const reset = () => db.transaction(async (tx) => {
    await lockCase(tx, caseId);
    const seed = await storedCaseSeed(tx, caseId);
    const fresh = initialState(seed);
    await resetDemo(tx, caseId, fresh);
    return snapshot(fresh, seed);
  });

  return {
    view,
    snapshot: async () => view((await loadDemo(db, caseId)).state, db),
    apply: (request, guard) => request.action === 'reset' ? reset() : write((state, seed) => applyAction(state, request, seed), guard),
    withCase: (fn) => db.transaction(async (tx) => {
      await lockCase(tx, caseId);
      return fn(tx, (await loadDemo(tx, caseId)).state);
    }),
    // 先鎖個案再載入（唯讀，不 saveDemo），和寫入、reset 串行，避免 reset 併發時拿舊 salt 驗新版本
    verify: (request) => db.transaction(async (tx) => {
      await lockCase(tx, caseId);
      return verify((await loadDemo(tx, caseId)).state, request, template.scenario);
    }),
    recordSessions: (entries, guard) => write((state, seed) => recordSessions(state, entries, seed), guard),
    recordMedicationLog: (draft, recordedBy, nowIso, guard, options) =>
      write((state) => recordMedicationLog(state, draft, recordedBy, nowIso, options), guard),
    logAgent: (entry, guard) => write((state) => log(state, entry.time, entry.agent, entry.kind, entry.title, entry.detail), guard),
  };
}
