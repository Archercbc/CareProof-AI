import type { CareStatus, DemoSnapshot, Session } from './demo.js';

export type CareHandoffReport = {
  id: string;
  authorId: string;
  authorName: string;
  savedAt: string;
  note: string;
};

type Observation = {
  id: string;
  sessionId: string;
  kind: 'gap' | 'heart-rate' | 'fatigue' | 'unknown-stop' | 'alert';
  heading: string;
  detail: string;
  source: string;
};

type FollowUp = { text: string; source: string; owner?: string; due?: string };

const careStatus: Record<CareStatus, { heading: string; next?: string }> = {
  pending: { heading: '待辦等待接手', next: '確認本人回報與原始場次，再接手待辦。' },
  accepted: { heading: '待辦已接手', next: '完成現有待辦的確認項目，登錄實際處理結果。' },
  adjusted: { heading: '已排定回訪', next: '依已登記的期限回訪，並記下實際結果。' },
  followup: { heading: '已回訪，等待結案', next: '核對回訪紀錄，再確認是否結案。' },
  closed: { heading: '待辦已結案' },
};

const careInstructions = {
  'heart-rate': '查閱該場安全事件及已接手的紀錄，確認後續是否已交給照護團隊。',
  fatigue: '下次回訪時確認長輩描述的不適、停止後的情形與已採取的處理，記下本人回覆。',
  gap: '回訪時向長輩確認缺測時的配戴情形，保留原始缺口。',
  'unknown-stop': '確認這場提早停止的原因，記下實際回覆。',
  alert: '查看安全事件原始紀錄，確認是否已有後續處理。',
} satisfies Record<Observation['kind'], string>;

const sessionSource = (session: Session) => `${session.date} ${session.time}・${session.id}`;
const localTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
});

export function handoffTime(value: string) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? localTime.format(timestamp) : value;
}

function sessionObservations(session: Session): Observation[] {
  const source = sessionSource(session);
  const sessionId = session.id;
  const observations: Observation[] = [];
  if (session.stoppedEarly) {
    const stop = session.stopReason ?? 'unknown-stop';
    const quantity = `已記錄 ${session.durationMinutes}／${session.targetMinutes} 分鐘。`;
    const account = session.selfReport ? `長輩表示「${session.selfReport}」` : '';
    const copy = {
      'heart-rate': { heading: '心率超過設定上限後中止', detail: quantity + account },
      fatigue: { heading: '長輩自述不適後中止', detail: quantity + account },
      'unknown-stop': { heading: '提早停止，原因待確認', detail: quantity + account },
    }[stop];
    observations.push({ id: `${sessionId}-stop`, source, sessionId, kind: stop, ...copy });
  }
  if (session.gap || session.missingMinutes > 0) {
    const interval = session.gap ? `第 ${session.gap.fromMinute}–${session.gap.toMinute} 分鐘` : `${session.missingMinutes} 分鐘`;
    observations.push({
      id: `${sessionId}-gap`, source, sessionId, kind: 'gap', heading: '心率資料缺測',
      detail: `${interval}未收到心率資料，原因待確認。`,
    });
  }
  return observations;
}

export function buildCareBrief(snapshot: DemoSnapshot) {
  const { task, help, person } = snapshot;
  const sessions = [...snapshot.sessions].sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time));
  const latest = sessions[0];
  const since = latest ? Date.parse(latest.date) - 6 * 86_400_000 : Infinity;
  const current = sessions.filter((item) =>
    Date.parse(item.date) >= since || item.id === snapshot.scenarioSessionId || (task && item.id === snapshot.versionSessionId));
  const attention = current.flatMap(sessionObservations);
  const knownStops = new Set(attention.filter(({ kind }) => kind === 'heart-rate').map(({ sessionId }) => sessionId));
  const currentIds = new Set(current.map(({ id }) => id));
  for (const alert of snapshot.alerts) {
    // 心率超限的警示及場次描述指向同一個事件，摘要保留場次那筆。
    if (alert.level === 'stop' && knownStops.has(alert.sessionId)) continue;
    if (!currentIds.has(alert.sessionId) && Date.parse(alert.time.slice(0, 10)) < since) continue;
    attention.push({
      id: alert.id, sessionId: alert.sessionId, kind: 'alert', heading: alert.title,
      detail: alert.detail, source: `${alert.time.slice(0, 10)}・${alert.sessionId}・${alert.id}`,
    });
  }
  const helpPending = help?.status === 'notified';
  const step = task && careStatus[task.status];
  const status = {
    heading: helpPending ? '本人求助待接手' : step?.heading
      ?? (help ? '本人求助已接手' : attention.length ? '有紀錄待留意' : '目前沒有已登記的待辦'),
    detail: [
      latest ? `最近場次 ${sessionSource(latest)}，記錄 ${latest.durationMinutes} 分鐘。` : '目前沒有可供整理的運動場次。',
      ...(help ? [`本人求助${helpPending ? '等待接手' : '已有接手紀錄'}${help.recipient ? `（${help.recipient}）` : ''}。`] : []),
      ...(task ? [`${task.id}・${careStatus[task.status].heading}${task.report ? `。本人回報「${task.report}」` : '。'}`] : []),
    ],
    tone: helpPending ? 'red' as const : attention.length || step?.next ? 'amber' as const : 'neutral' as const,
  };
  const next: FollowUp[] = [];
  if (helpPending) next.push({ text: '先到照護工作台查看並接手本人求助。', source: '本人求助', owner: help.recipient });
  if (task && step?.next) next.push({ text: step.next, source: task.id, owner: task.owner, due: task.due });
  const handled = task?.status === 'followup' || task?.status === 'closed';
  const covered = (item: Observation) => handled && item.sessionId === snapshot.versionSessionId;
  const guidance = new Set<string>();
  for (const item of attention) {
    const instruction = careInstructions[item.kind];
    if (covered(item) || guidance.has(instruction)) continue;
    guidance.add(instruction);
    next.push({ text: instruction, source: item.source });
  }

  return { person, status, attention, next };
}

type CareBrief = ReturnType<typeof buildCareBrief>;

const evidenceLine = ({ heading, detail, source }: Observation) => `${source}・${heading}。${detail}`;
const nextLine = ({ text, source, owner, due }: FollowUp) =>
  `${text} 依據 ${source}${owner ? `・負責人 ${owner}` : ''}${due ? `・期限 ${handoffTime(due)}` : ''}`;

export function careHandoffDraft(brief: CareBrief): string {
  const next = brief.next.length ? brief.next.map(nextLine) : ['目前沒有已排定的後續事項。'];
  const attention = brief.attention.length ? brief.attention.map(evidenceLine) : ['近期紀錄沒有標記事項。'];
  return [
    `${brief.person.name}・${brief.person.id} 照護交班`,
    '', '目前狀態', brief.status.heading, ...brief.status.detail,
    '', '注意事項與來源', ...attention,
    '', '下一步', ...next,
  ].join('\n');
}

export function answerCareQuestion(brief: CareBrief, question: string): string {
  const within = (items: Observation[], empty: string) => items.length ? items.map(evidenceLine).join('\n') : empty;
  if (/回訪|下一步|下次|要做|怎麼做|期限|誰負責/u.test(question)) {
    return brief.next.length ? brief.next.map(nextLine).join('\n') : '目前沒有已排定的後續事項。';
  }
  if (/停止|中止|為什麼停|為何停|停下/u.test(question)) {
    return within(brief.attention.filter(({ kind }) => kind !== 'gap' && kind !== 'alert'), '沒有可確認的提早停止紀錄。');
  }
  if (/沒收到|缺測|缺口|配戴|資料不見/u.test(question)) {
    return within(brief.attention.filter(({ kind }) => kind === 'gap'), '近期資料沒有標記心率缺測。');
  }
  if (/注意|警示|異常/u.test(question)) return within(brief.attention, '近期紀錄沒有標記事項。');
  if (/進度|狀態|求助|待辦|接手/u.test(question)) return [brief.status.heading, ...brief.status.detail].join('\n');
  if (/交班|報告/u.test(question)) return '下方的交班報告可以查看來源、編輯文字與確認存檔。';
  return '可以問我目前的照護狀態、運動紀錄裡要注意的事，或下次回訪的事項。';
}
