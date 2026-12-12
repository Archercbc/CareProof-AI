import type {
  AgentEntry,
  CareTask,
  ClinicalIndicatorKey,
  HelpRequest,
  IntakeRecord,
  MedicationExerciseFlag,
  MedicationItem,
  MedicationLogEntry,
  SafetyAlert,
  Session,
  TimelineEntry,
  Version,
} from '../../shared/demo.js';
import { ensureCase } from './cases.js';
import type { Db } from './db.js';

export type VersionEnvelope = Omit<Version, 'versionDigest'> & {
  previousDigest: string | null;
  care: CareTask | null;
};
export type StoredVersion = { view: Version; envelope: VersionEnvelope };

export type DemoState = {
  salt: string;
  sourceDigest: string;
  sessions: Session[]; // 新到舊
  focusSessionId: string | null; // 居服新登錄的場次；沒有時畫面仍用原本的情境場次
  extraIntake: IntakeRecord[]; // 舊到新
  extraAlerts: SafetyAlert[]; // 舊到新
  task: CareTask | null;
  help: HelpRequest | null;
  timeline: TimelineEntry[]; // 寫入順序（舊到新），顯示倒序在 demo.ts 排
  agentLog: AgentEntry[]; // 寫入順序
  versions: StoredVersion[]; // 新到舊
  medications: MedicationItem[]; // 寫入順序（舊到新）
  medicationLogs: MedicationLogEntry[]; // 寫入順序（舊到新）
};

/** 載入當下的長度與 task、help 的副本，saveDemo 靠它算出「新增了哪些列」。 */
export type Base = {
  sessions: number; extraIntake: number; extraAlerts: number;
  timeline: number; agentLog: number; versions: number;
  medications: number; medicationLogs: number;
  task: CareTask | null; help: HelpRequest | null;
};
export type Loaded = { state: DemoState; base: Base };

const emptyBase: Base = {
  sessions: 0, extraIntake: 0, extraAlerts: 0, timeline: 0, agentLog: 0, versions: 0,
  medications: 0, medicationLogs: 0, task: null, help: null,
};

type Row = Record<string, unknown>;

// 舊到新的集合：第 i 筆（從 0 起算）的 seq 是 i + 1
async function insertOldestFirst<T>(
  tx: Db, items: readonly T[], from: number, sql: string, params: (item: T) => unknown[],
) {
  for (let index = from; index < items.length; index += 1) {
    await tx.query(sql, [...params(items[index]), index + 1]);
  }
}

// 新到舊的集合：陣列長度 N 時，第 i 筆的 seq 是 N - i；只寫前 (N - base) 筆
async function insertNewestFirst<T>(
  tx: Db, items: readonly T[], base: number, sql: string, params: (item: T) => unknown[],
) {
  for (let index = 0; index < items.length - base; index += 1) {
    await tx.query(sql, [...params(items[index]), items.length - index]);
  }
}

async function writeRows(tx: Db, caseId: string, state: DemoState, base: Base) {
  await insertNewestFirst(tx, state.sessions, base.sessions,
    `insert into exercise_sessions (case_id, id, session_date, session_time, equipment, body, seq)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    (session) => [caseId, session.id, session.date, session.time, session.equipment, JSON.stringify(session)]);
  await insertOldestFirst(tx, state.extraIntake, base.extraIntake,
    `insert into extra_intake (case_id, id, received_at, device, session_id, data_check, handling, display, seq)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    (item) => [caseId, item.id, item.receivedAt, item.device, item.sessionId, item.check, item.handling, item.display]);
  await insertOldestFirst(tx, state.extraAlerts, base.extraAlerts,
    `insert into extra_alerts (case_id, id, session_id, occurred_at, level, title, detail, rule, notified, resolution, seq)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    (item) => [caseId, item.id, item.sessionId, item.time, item.level, item.title, item.detail, item.rule, item.notified, item.resolution]);
  await insertOldestFirst(tx, state.timeline, base.timeline,
    `insert into timeline_events (case_id, id, occurred_at, actor, title, detail, seq)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    (item) => [caseId, item.id, item.time, item.actor, item.title, item.detail]);
  await insertOldestFirst(tx, state.agentLog, base.agentLog,
    `insert into agent_log_entries (case_id, id, occurred_at, agent, kind, title, detail, seq)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    (item) => [caseId, item.id, item.time, item.agent, item.kind, item.title, item.detail]);
  await insertNewestFirst(tx, state.versions, base.versions,
    `insert into record_versions (case_id, id, previous_id, occurred_at, actor, description, source_digest,
       version_digest, previous_digest, care_id, care_status, care_report, care_owner, care_due, seq)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    ({ view, envelope }) => [
      caseId, view.id, view.previousId, view.time, view.actor, view.description, view.sourceDigest,
      view.versionDigest, envelope.previousDigest,
      envelope.care?.id ?? null, envelope.care?.status ?? null, envelope.care?.report ?? null,
      envelope.care?.owner ?? null, envelope.care?.due ?? null,
    ]);
  await insertOldestFirst(tx, state.medications, base.medications,
    `insert into case_medications (case_id, id, name, generic_name, category, category_label, dose, frequency,
       scheduled_times, indication, prescribed_by, active, exercise_flags, exercise_guidance, linked_indicators, seq)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    (item) => [
      caseId, item.id, item.name, item.genericName ?? '', item.category, item.categoryLabel,
      item.dose ?? '', item.frequency ?? '', JSON.stringify(item.scheduledTimes),
      item.indication ?? '', item.prescribedBy ?? '', item.active,
      JSON.stringify(item.exerciseFlags), item.exerciseGuidance, JSON.stringify(item.linkedIndicators),
    ]);
  await insertOldestFirst(tx, state.medicationLogs, base.medicationLogs,
    `insert into medication_logs (case_id, id, medication_id, log_date, scheduled_time, status, logged_at, recorded_by, note, seq)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    (item) => [
      caseId, item.id, item.medicationId, item.date, item.scheduledTime,
      item.status, item.loggedAt, item.recordedBy, item.note,
    ]);
  if (JSON.stringify(state.task) !== JSON.stringify(base.task)) {
    if (!state.task) throw new Error('待辦不能被刪除；重設要用 resetDemo');
    await tx.query(
      `insert into care_tasks (case_id, id, status, report, owner, due) values ($1, $2, $3, $4, $5, $6)
       on conflict (case_id) do update set id = excluded.id, status = excluded.status, report = excluded.report,
         owner = excluded.owner, due = excluded.due`,
      [caseId, state.task.id, state.task.status, state.task.report, state.task.owner, state.task.due],
    );
  }
  if (JSON.stringify(state.help) !== JSON.stringify(base.help)) {
    if (!state.help) throw new Error('求助不能被刪除；重設要用 resetDemo');
    await tx.query(
      `insert into help_requests (case_id, status, recipient) values ($1, $2, $3)
       on conflict (case_id) do update set status = excluded.status, recipient = excluded.recipient`,
      [caseId, state.help.status, state.help.recipient],
    );
  }
}

type SeedPerson = { id: string; name: string; age: number };

/** 空庫才種子：同一個交易內 ensureCase，再搶 case_state 的認領列。 */
export async function seedDemo(
  db: Db, caseId: string, createdAt: string, make: () => DemoState, person?: SeedPerson,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await ensureCase(tx, caseId, createdAt);
    return seedDemoIn(tx, caseId, make(), person);
  });
}

/** 在已確保個案存在的交易內，只有認領成功才寫入示範資料。 */
export async function seedDemoIn(tx: Db, caseId: string, state: DemoState, person?: SeedPerson): Promise<boolean> {
  const claimed = await tx.query(
    `insert into case_state (case_id, salt, source_digest, template_id, focus_session_id, medications_seeded)
     values ($1, $2, $3, $4, $5, true) on conflict do nothing returning case_id`,
    [caseId, state.salt, state.sourceDigest, person?.id ?? 'CP-001', state.focusSessionId],
  );
  if (claimed.length === 0) return false;
  if (person) {
    await tx.query('update cases set name = coalesce(name, $2), age = coalesce(age, $3) where id = $1',
      [caseId, person.name, person.age]);
  }
  await writeRows(tx, caseId, state, emptyBase);
  return true;
}

/** 舊庫升級專用：僅於 medications_seeded = false 時補種用藥與服藥紀錄，0 用藥個案亦標記為 true 不重跑。 */
export async function backfillMedicationsIn(
  tx: Db, caseId: string, medications: readonly MedicationItem[], medicationLogs: readonly MedicationLogEntry[],
): Promise<boolean> {
  const claimed = await tx.query(
    `update case_state set medications_seeded = true
     where case_id = $1 and medications_seeded = false returning case_id`,
    [caseId],
  );
  if (claimed.length === 0) return false;
  await insertOldestFirst(tx, medications, 0,
    `insert into case_medications (case_id, id, name, generic_name, category, category_label, dose, frequency,
       scheduled_times, indication, prescribed_by, active, exercise_flags, exercise_guidance, linked_indicators, seq)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     on conflict (case_id, id) do nothing`,
    (item) => [
      caseId, item.id, item.name, item.genericName ?? '', item.category, item.categoryLabel,
      item.dose ?? '', item.frequency ?? '', JSON.stringify(item.scheduledTimes),
      item.indication ?? '', item.prescribedBy ?? '', item.active,
      JSON.stringify(item.exerciseFlags), item.exerciseGuidance, JSON.stringify(item.linkedIndicators),
    ]);
  await insertOldestFirst(tx, medicationLogs, 0,
    `insert into medication_logs (case_id, id, medication_id, log_date, scheduled_time, status, logged_at, recorded_by, note, seq)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (case_id, id) do nothing`,
    (item) => [
      caseId, item.id, item.medicationId, item.date, item.scheduledTime,
      item.status, item.loggedAt, item.recordedBy, item.note,
    ]);
  return true;
}

async function rows(db: Db, table: string, caseId: string) {
  return db.query<Row>(`select * from ${table} where case_id = $1 order by seq asc`, [caseId]);
}

export async function loadDemo(db: Db, caseId: string): Promise<Loaded> {
  const [header] = await db.query<{ salt: string; source_digest: string; focus_session_id: string | null }>(
    'select salt, source_digest, focus_session_id from case_state where case_id = $1', [caseId]);
  if (!header) throw new Error(`找不到個案狀態：${caseId}`);

  const sessions = (await rows(db, 'exercise_sessions', caseId)).reverse()
    .map((row) => JSON.parse(row.body as string) as Session);
  const extraIntake = (await rows(db, 'extra_intake', caseId)).map((row): IntakeRecord => ({
    id: row.id as string,
    receivedAt: row.received_at as string,
    device: row.device as string,
    sessionId: row.session_id as string | null,
    check: row.data_check as IntakeRecord['check'],
    handling: row.handling as string,
    display: row.display as string,
  }));
  const extraAlerts = (await rows(db, 'extra_alerts', caseId)).map((row): SafetyAlert => ({
    id: row.id as string,
    sessionId: row.session_id as string,
    time: row.occurred_at as string,
    level: row.level as SafetyAlert['level'],
    title: row.title as string,
    detail: row.detail as string,
    rule: row.rule as string,
    notified: row.notified as string,
    resolution: row.resolution as string,
  }));
  const [taskRow] = await db.query<Row>('select * from care_tasks where case_id = $1', [caseId]);
  const task: CareTask | null = taskRow ? {
    id: taskRow.id as string,
    status: taskRow.status as CareTask['status'],
    report: taskRow.report as string,
    owner: taskRow.owner as string,
    due: taskRow.due as string,
  } : null;
  const [helpRow] = await db.query<Row>('select * from help_requests where case_id = $1', [caseId]);
  const help: HelpRequest | null = helpRow ? {
    status: helpRow.status as HelpRequest['status'],
    recipient: helpRow.recipient as string,
  } : null;
  const timeline = (await rows(db, 'timeline_events', caseId)).map((row): TimelineEntry => ({
    id: row.id as string,
    time: row.occurred_at as string,
    actor: row.actor as string,
    title: row.title as string,
    detail: row.detail as string,
  }));
  const agentLog = (await rows(db, 'agent_log_entries', caseId)).map((row): AgentEntry => ({
    id: row.id as string,
    time: row.occurred_at as string,
    agent: row.agent as AgentEntry['agent'],
    kind: row.kind as AgentEntry['kind'],
    title: row.title as string,
    detail: row.detail as string,
  }));
  const versions = (await rows(db, 'record_versions', caseId)).reverse().map((row): StoredVersion => {
    const care: CareTask | null = row.care_id === null ? null : {
      id: row.care_id as string,
      status: row.care_status as CareTask['status'],
      report: row.care_report as string,
      owner: row.care_owner as string,
      due: row.care_due as string,
    };
    const common = {
      id: row.id as string,
      previousId: row.previous_id as string | null,
      time: row.occurred_at as string,
      actor: row.actor as string,
      description: row.description as string,
      sourceDigest: row.source_digest as string,
    };
    return {
      view: { ...common, versionDigest: row.version_digest as string },
      envelope: { ...common, previousDigest: row.previous_digest as string | null, care },
    };
  });

  const medications = (await rows(db, 'case_medications', caseId)).map((row): MedicationItem => ({
    id: row.id as string,
    name: row.name as string,
    genericName: row.generic_name as string,
    category: row.category as MedicationItem['category'],
    categoryLabel: row.category_label as string,
    dose: row.dose as string,
    frequency: row.frequency as string,
    scheduledTimes: JSON.parse(row.scheduled_times as string) as string[],
    indication: row.indication as string,
    prescribedBy: row.prescribed_by as string,
    active: Boolean(row.active),
    exerciseFlags: JSON.parse(row.exercise_flags as string) as MedicationExerciseFlag[],
    exerciseGuidance: row.exercise_guidance as string,
    linkedIndicators: JSON.parse(row.linked_indicators as string) as ClinicalIndicatorKey[],
  }));
  const medicationLogs = (await rows(db, 'medication_logs', caseId)).map((row): MedicationLogEntry => ({
    id: row.id as string,
    medicationId: row.medication_id as string,
    date: row.log_date as string,
    scheduledTime: row.scheduled_time as string,
    status: row.status as MedicationLogEntry['status'],
    loggedAt: row.logged_at as string | null,
    recordedBy: row.recorded_by as string,
    note: row.note as string | null,
  }));

  const state: DemoState = {
    salt: header.salt, sourceDigest: header.source_digest, focusSessionId: header.focus_session_id,
    sessions, extraIntake, extraAlerts, task, help, timeline, agentLog, versions,
    medications, medicationLogs,
  };
  const base: Base = {
    sessions: sessions.length, extraIntake: extraIntake.length, extraAlerts: extraAlerts.length,
    timeline: timeline.length, agentLog: agentLog.length, versions: versions.length,
    medications: medications.length, medicationLogs: medicationLogs.length,
    task: task ? { ...task } : null, help: help ? { ...help } : null,
  };
  return { state, base };
}

/**
 * 只寫新增與變更的列。必須在交易內呼叫（傳 tx）。
 * 任何集合比載入時短、或 salt／sourceDigest 變了，丟 Error（沒有任何路徑會這樣做，是未來改動的保護）。
 */
export async function saveDemo(tx: Db, caseId: string, { state, base }: Loaded): Promise<void> {
  const shrunk = (['sessions', 'extraIntake', 'extraAlerts', 'timeline', 'agentLog', 'versions', 'medications', 'medicationLogs'] as const)
    .filter((name) => state[name].length < base[name]);
  if (shrunk.length) throw new Error(`狀態集合變短，拒絕寫回：${shrunk.join('、')}`);
  const [header] = await tx.query<{ salt: string; source_digest: string }>(
    'select salt, source_digest from case_state where case_id = $1', [caseId]);
  if (!header || header.salt !== state.salt || header.source_digest !== state.sourceDigest) {
    throw new Error('salt 或 sourceDigest 與載入時不同，拒絕寫回；重設要用 resetDemo');
  }
  await tx.query('update case_state set focus_session_id = $2 where case_id = $1', [caseId, state.focusSessionId]);
  await writeRows(tx, caseId, state, base);
}

const activityTables = [
  'record_versions', 'agent_log_entries', 'timeline_events', 'help_requests', 'care_tasks',
  'extra_alerts', 'extra_intake', 'medication_logs', 'case_medications', 'exercise_sessions',
] as const;

/** 依子表→父表順序 delete 該個案所有活動列，再寫入 fresh。reviews 由 on delete cascade 清除。必須在交易內。 */
export async function resetDemo(tx: Db, caseId: string, fresh: DemoState): Promise<void> {
  for (const table of activityTables) await tx.query(`delete from ${table} where case_id = $1`, [caseId]);
  await tx.query(
    `insert into case_state (case_id, salt, source_digest, focus_session_id, medications_seeded) values ($1, $2, $3, $4, true)
     on conflict (case_id) do update set salt = excluded.salt, source_digest = excluded.source_digest,
       focus_session_id = excluded.focus_session_id, medications_seeded = true`,
    [caseId, fresh.salt, fresh.sourceDigest, fresh.focusSessionId],
  );
  await writeRows(tx, caseId, fresh, emptyBase);
}
