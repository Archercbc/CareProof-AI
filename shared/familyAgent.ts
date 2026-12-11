import type { AuthorizedSnapshot } from './access.js';
import type { CareStatus, Equipment, SafetyAlert, Session } from './demo.js';
import { assessRisk, type RiskAssessment } from './risk.js';

// 模擬家屬 Agent：只用家屬授權看得到的摘要欄位（場次時間、分鐘、停止原因、自述、提醒標題與處理情形），
// 不讀逐分鐘取樣、心率、血氧與前後量測，即使資料裡有也不使用；不推測病因、不給醫療建議。

export type FamilyNotice = 'urgent' | 'watch' | 'info';

export type FamilyNotification = {
  id: string;
  time: string;
  level: FamilyNotice;
  title: string;
  message: string;
  sessionId: string | null;
  suggestion: string;
};

export type WeekDigest = {
  weekStart: string;
  through: string;
  label: string;
  sessions: number;
  records: Session[];
  planned: number | null;
  plannedMinutes: number | null;
  minutes: number;
  completed: number;
  stopped: number;
  events: string[];
  current: boolean;
};

export type RecentSummary = {
  label: string;
  from: string;
  to: string;
  sessions: number;
  planned: number | null;
  minutes: number;
  completed: number;
  stopped: number;
  events: string[];
  careProgress: string | null;
  text: string;
};

export type FamilyAgentInput = {
  person: string;
  sessionCount: number;
  dateRange: { from: string; to: string } | null;
  alertCount: number;
  taskStatus: string;
  helpStatus: string;
  fields: string[];
  scope: string;
};

export type FamilyAgentReport = {
  input: FamilyAgentInput;
  risk: RiskAssessment;
  notifications: FamilyNotification[];
  recentSummary: RecentSummary;
  history: WeekDigest[];
};

export type FamilyAnswer = {
  reply: string;
  intent: 'recent' | 'history' | 'event' | 'concern' | 'status' | 'scope';
  sources: string[];
};

const day = 24 * 60 * 60 * 1000;
const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
const equipmentLabels: Record<Equipment, string> = { cycle: '騎乘', arm: '手搖機', strength: '數位重訓' };
// 家屬端只看得到照護進度狀態，用白話說明
const careProgress: Record<CareStatus, string> = {
  pending: '本人回報已送出，等待居服員接手',
  accepted: '居服員已接手處理',
  adjusted: '居服員已協助處理，安排回訪',
  followup: '居服員已回訪，等待結案',
  closed: '照護事項已結案',
};
const emergency = '若當下情況緊急，請直接撥打 119。';
const scopeNote = '只使用家屬授權的運動摘要與照護進度；不含逐分鐘心率、血氧與量測數值。';

// 日期工具：場次日期為台北時間 YYYY-MM-DD，以 UTC 日數計算避免時區位移
const dayIndex = (date: string) => Date.parse(`${date}T00:00:00Z`) / day;
const fromIndex = (index: number) => new Date(index * day).toISOString().slice(0, 10);
const md = (date: string) => date.slice(5).replace('-', '/');
const weekday = (date: string) => weekdays[new Date(`${date}T00:00:00Z`).getUTCDay()];
const mondayOf = (date: string) => fromIndex(dayIndex(date) - (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7);
const endAt = (session: Session) => {
  const start = Date.parse(`${session.date}T${session.time}:00+08:00`) + session.durationMinutes * 60 * 1000;
  return new Date(start + 8 * 60 * 60 * 1000).toISOString().slice(0, 19) + '+08:00';
};
const chronological = (sessions: Session[]) => [...sessions].sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));

// 長輩稱呼：名字結尾是常見稱謂時只取稱謂（王奶奶 → 奶奶）
function callName(name: string) {
  return /(奶奶|爺爺|伯伯|阿姨|阿公|阿嬤|外婆|外公)$/.exec(name)?.[1] ?? name;
}

function isHeartStop(session: Session, alerts: SafetyAlert[]) {
  return session.stopReason === 'heart-rate'
    || (session.stoppedEarly && alerts.some((alert) => alert.sessionId === session.id && alert.level === 'stop'));
}

// 單場的值得留意事項，用於近況、每週摘要與問答
function eventPhrases(session: Session, alerts: SafetyAlert[]) {
  const what = `${md(session.date)} ${equipmentLabels[session.equipment]}`;
  const events: string[] = [];
  if (isHeartStop(session, alerts)) events.push(`${what}第 ${session.durationMinutes} 分鐘因心率超過醫療團隊設定的上限而停止`);
  else if (session.stopReason === 'fatigue') {
    events.push(`${what}第 ${session.durationMinutes} 分鐘${session.selfReport ? `說「${session.selfReport}」` : '表示疲累'}，先停下休息`);
  } else if (session.stoppedEarly) events.push(`${what}第 ${session.durationMinutes} 分鐘提早停止`);
  if (session.rpe >= 7 && session.stopReason !== 'fatigue') events.push(`${what}後自覺費力 ${session.rpe} 分（滿分 10 分）偏高`);
  if (session.gap) events.push(`${md(session.date)} 第 ${session.gap.fromMinute}–${session.gap.toMinute} 分鐘心跳紀錄沒收到`);
  return events;
}

function summarize(sessions: Session[], alerts: SafetyAlert[]) {
  return {
    sessions: sessions.length,
    minutes: sessions.reduce((sum, session) => sum + session.durationMinutes, 0),
    completed: sessions.filter((session) => !session.stoppedEarly && session.durationMinutes >= session.targetMinutes).length,
    stopped: sessions.filter((session) => session.stoppedEarly).length,
    events: chronological(sessions).flatMap((session) => eventPhrases(session, alerts)),
  };
}

// 由授權紀錄整理站內事件。求助狀態來自後端，不將摘要視為已送達的通知。
function buildNotifications(snapshot: AuthorizedSnapshot): FamilyNotification[] {
  const { sessions, alerts } = snapshot;
  const call = callName(snapshot.person.name);
  const ordered = chronological(sessions);
  const notes: FamilyNotification[] = [];

  ordered.forEach((session, index) => {
    const when = md(session.date);
    const equip = equipmentLabels[session.equipment];
    const verb = session.equipment === 'cycle' ? '騎到' : '做到';
    const alert = alerts.find((item) => item.sessionId === session.id);
    const time = alert?.time ?? endAt(session);
    const handled = alert?.resolution ? `目前處理情形：${alert.resolution}` : '';

    if (isHeartStop(session, alerts)) {
      notes.push({
        id: `FN-${session.id}-stop`, time, level: 'urgent', sessionId: session.id,
        title: `${when} 運動中心率超過上限，已停止`,
        message: `${call} ${when} ${equip}${verb}第 ${session.durationMinutes} 分鐘時，心跳變得很快${session.selfReport ? `，說「${session.selfReport}」` : ''}。${call}已停下休息。這不是資料不見。${handled}`,
        suggestion: `可以打電話關心${call}現在的感覺；想了解處理細節請聯繫居服員。${emergency}`,
      });
    } else if (session.stopReason === 'fatigue') {
      const said = session.selfReport ? `說「${session.selfReport}」` : '表示很累';
      notes.push({
        id: `FN-${session.id}-fatigue`, time, level: 'watch', sessionId: session.id,
        title: `${when} ${call}說很累，運動先停下來`,
        message: `${call} ${when} ${equip}，目標 ${session.targetMinutes} 分鐘，${verb}第 ${session.durationMinutes} 分鐘${said}先停下來休息。`
          + handled,
        suggestion: `建議可以打電話關心${call}，聽聽${call}今天的感覺。${emergency}`,
      });
    } else if (session.stoppedEarly) {
      notes.push({
        id: `FN-${session.id}-early`, time, level: 'watch', sessionId: session.id,
        title: `${when} 運動提早停止`,
        message: `${call} ${when} ${equip}在第 ${session.durationMinutes} 分鐘提早停止（目標 ${session.targetMinutes} 分鐘）。${handled}`,
        suggestion: '想了解原因可以聯繫居服員。',
      });
    }

    if (session.rpe >= 7 && session.stopReason !== 'fatigue' && !isHeartStop(session, alerts)) {
      notes.push({
        id: `FN-${session.id}-rpe`, time, level: 'watch', sessionId: session.id,
        title: `${when} 運動後覺得比較吃力`,
        message: `${call} ${when} ${equip} ${session.durationMinutes} 分鐘，做完自評費力 ${session.rpe} 分（滿分 10 分），比平常高一些。${handled}`,
        suggestion: `可以問問${call}那天做起來的感覺。`,
      });
    }

    if (session.gap) {
      notes.push({
        id: `FN-${session.id}-gap`, time: endAt(session), level: 'info', sessionId: session.id,
        title: `${when} 有一段心跳紀錄沒收到`,
        message: `${call} ${when} ${equip}完成 ${session.durationMinutes} 分鐘，其中第 ${session.gap.fromMinute}–${session.gap.toMinute} 分鐘心跳紀錄沒收到。系統保留原樣、不補資料，原因待居服員確認。`,
        suggestion: '不需要特別處理，居服員會確認配戴情形。',
      });
    }

    // 前一場提早停止，這一場照安排做完：主動告訴家屬已恢復
    const previous = ordered[index - 1];
    if (previous?.stoppedEarly && !session.stoppedEarly && session.durationMinutes >= session.targetMinutes) {
      notes.push({
        id: `FN-${session.id}-done`, time: endAt(session), level: 'info', sessionId: session.id,
        title: `${when} 已完成 ${session.durationMinutes} 分鐘運動`,
        message: `${md(previous.date)} 提早停下來之後，${call} ${when} ${equip}順利完成 ${session.durationMinutes} 分鐘，達到安排的時間。`,
        suggestion: `可以給${call}一些鼓勵。`,
      });
    }
  });

  if (snapshot.help) {
    // 求助摘要沒有發出時間，不借用運動時間。
    notes.push(snapshot.help.status === 'notified'
      ? {
        id: 'FN-help', time: '', level: 'urgent', sessionId: null,
        title: `${call}發出求助`,
        message: `${call}在工作區按下求助，系統已通知居服員，目前還沒有人接手。`,
        suggestion: `請先打電話確認${call}的狀況。${emergency}`,
      }
      : {
        id: 'FN-help', time: '', level: 'info', sessionId: null,
        title: '求助已有居服員接手',
        message: `${call}先前發出的求助，居服員已確認接手。`,
        suggestion: '想了解後續可以聯繫居服員。',
      });
  }

  // 新的在前；同一時間緊急優先
  const rank: Record<FamilyNotice, number> = { urgent: 0, watch: 1, info: 2 };
  return notes.sort((a, b) => b.time.localeCompare(a.time) || rank[a.level] - rank[b.level]);
}

type FamilyActivity = Pick<AuthorizedSnapshot, 'sessions' | 'alerts' | 'plan' | 'familyReportThrough'>;

function reportSessions({ sessions, familyReportThrough }: FamilyActivity) {
  return familyReportThrough && sessions.some(({ date }) => date === familyReportThrough)
    ? sessions.filter(({ date }) => date <= familyReportThrough)
    : [];
}

// 各家屬工作頁使用同一個截止日及同一組週統計。
export function familyWeeks(snapshot: FamilyActivity) {
  const ordered = chronological(reportSessions(snapshot));
  const latest = ordered.at(-1) ?? null;
  if (!latest) return { latest, current: null, history: [] };
  const currentStart = mondayOf(latest.date);
  const groups = new Map<string, Session[]>();
  for (const session of ordered) {
    const monday = mondayOf(session.date);
    const group = groups.get(monday);
    if (group) group.push(session);
    else groups.set(monday, [session]);
  }
  const digest = (start: string): WeekDigest => {
    const current = start === currentStart;
    const through = current ? latest.date : fromIndex(dayIndex(start) + 6);
    const records = groups.get(start) ?? [];
    return {
      weekStart: start,
      through,
      label: `${md(start)}–${md(through)}`,
      records,
      planned: snapshot.plan?.weeklySessions ?? null,
      plannedMinutes: snapshot.plan ? snapshot.plan.weeklySessions * snapshot.plan.minutesPerSession : null,
      current,
      ...summarize(records, snapshot.alerts.filter(({ time }) => time.slice(0, 10) <= through)),
    };
  };
  const history = [...groups.keys()].sort((a, b) => b.localeCompare(a)).map(digest);
  return { latest, current: history[0], history };
}

function recentSummary(snapshot: AuthorizedSnapshot, latestDate: string | null): RecentSummary {
  const call = callName(snapshot.person.name);
  const careText = snapshot.task ? careProgress[snapshot.task.status] : null;
  if (!latestDate) {
    return {
      label: '最近 7 天', from: '', to: '', sessions: 0, planned: snapshot.plan?.weeklySessions ?? null,
      minutes: 0, completed: 0, stopped: 0, events: [], careProgress: careText, text: `目前還沒有${call}的運動紀錄。`,
    };
  }
  const from = fromIndex(dayIndex(latestDate) - 6);
  const list = snapshot.sessions.filter((session) => session.date >= from && session.date <= latestDate);
  const stats = summarize(list, snapshot.alerts);
  const planned = snapshot.plan?.weeklySessions ?? null;
  const latest = chronological(list).at(-1);
  const label = `${md(from)}–${md(latestDate)}`;
  const text = [
    `${call}最近 7 天（${label}）運動 ${stats.sessions} 次，共 ${stats.minutes} 分鐘。達到場次目標 ${stats.completed} 次，提早停止 ${stats.stopped} 次。`,
    stats.events.length ? `值得留意：${stats.events.join('；')}。` : '這段期間沒有需要特別留意的事件。',
    latest ? `最新一場是 ${md(latest.date)} ${equipmentLabels[latest.equipment]}${latest.stoppedEarly ? `，第 ${latest.durationMinutes} 分鐘提早停止` : `，完成 ${latest.durationMinutes} 分鐘`}。` : '',
    careText ? `照護進度：${careText}。` : '',
  ].join('');
  return { label: '最近 7 天', from, to: latestDate, planned, careProgress: careText, text, ...stats };
}

function familyAgentContext(snapshot: AuthorizedSnapshot): AuthorizedSnapshot {
  const sessions = reportSessions(snapshot);
  const ids = new Set(sessions.map(({ id }) => id));
  const alerts = snapshot.familyCanViewCareStatus === false ? [] : snapshot.alerts.filter(({ sessionId, time }) =>
    ids.has(sessionId) && time.slice(0, 10) <= snapshot.familyReportThrough);
  return {
    ...snapshot,
    sessions,
    alerts,
    task: snapshot.familyCanViewCareStatus === false ? null : snapshot.task,
  };
}

export function familyAgentReport(snapshot: AuthorizedSnapshot): FamilyAgentReport {
  return buildFamilyAgentReport(familyAgentContext(snapshot));
}

function buildFamilyAgentReport(snapshot: AuthorizedSnapshot): FamilyAgentReport {
  const dates = snapshot.sessions.map(({ date }) => date).sort();
  const { latest, history } = familyWeeks(snapshot);
  const latestDate = latest?.date ?? null;
  return {
    input: {
      person: snapshot.person.name,
      sessionCount: snapshot.sessions.length,
      dateRange: latestDate ? { from: dates[0], to: latestDate } : null,
      alertCount: snapshot.alerts.length,
      taskStatus: snapshot.task ? careProgress[snapshot.task.status] : '無照護待辦或未授權',
      helpStatus: snapshot.help ? (snapshot.help.status === 'notified' ? '求助待接手' : '求助已接手') : '無求助或未開啟通知',
      fields: ['場次日期與時間', '器材', '運動分鐘與目標', '是否提早停止與原因', '長輩自述原話', '自覺費力', '心跳紀錄缺口時段', '提醒標題與處理情形', '照護進度狀態'],
      scope: scopeNote,
    },
    risk: assessRisk({ sessions: snapshot.sessions, alerts: snapshot.alerts, plan: snapshot.plan, pendingHelp: snapshot.help?.status === 'notified' }),
    notifications: buildNotifications(snapshot),
    recentSummary: recentSummary(snapshot, latestDate),
    history,
  };
}

// 描述某一場：時間、器材、完成情形與相關提醒（只用提醒標題與處理情形）
function describeSession(session: Session, snapshot: AuthorizedSnapshot) {
  const call = callName(snapshot.person.name);
  const base = `${md(session.date)}（週${weekday(session.date)}）${session.time} ${equipmentLabels[session.equipment]}，目標 ${session.targetMinutes} 分鐘`;
  let status: string;
  if (isHeartStop(session, snapshot.alerts)) {
    status = `第 ${session.durationMinutes} 分鐘心跳變得很快${session.selfReport ? `，${call}說「${session.selfReport}」` : ''}，${call}停下休息`;
  }
  else if (session.stopReason === 'fatigue') {
    status = `第 ${session.durationMinutes} 分鐘${session.selfReport ? `${call}說「${session.selfReport}」` : `${call}表示疲累`}，先停下來休息`;
  } else if (session.stoppedEarly) status = `第 ${session.durationMinutes} 分鐘提早停止`;
  else status = `完成 ${session.durationMinutes} 分鐘，自覺費力 ${session.rpe} 分`;
  const gap = session.gap ? `；第 ${session.gap.fromMinute}–${session.gap.toMinute} 分鐘心跳紀錄沒收到` : '';
  const alerts = snapshot.alerts.filter((alert) => alert.sessionId === session.id)
    .map((alert) => `相關提醒「${alert.title}」${alert.resolution ? `，處理情形：${alert.resolution.replace(/。$/, '')}` : ''}`);
  return `${base}，${status}${gap}。${alerts.join('。')}${alerts.length ? '。' : ''}`;
}

const weekLine = (week: WeekDigest) =>
  `${week.label} 運動 ${week.sessions} 次${week.planned ? `（安排 ${week.planned} 次）` : ''}，共 ${week.minutes} 分鐘。達到場次目標 ${week.completed} 次，提早停止 ${week.stopped} 次`
  + (week.events.length ? `。留意：${week.events.join('；')}` : '');

// 問答：依關鍵字判斷意圖，全部在本機以規則回答，不呼叫外部 API
export function answerFamilyQuestion(question: string, authorized: AuthorizedSnapshot): FamilyAnswer {
  const text = question.trim();
  const snapshot = familyAgentContext(authorized);
  const report = buildFamilyAgentReport(snapshot);
  const call = callName(snapshot.person.name);
  const sorted = chronological(snapshot.sessions);
  const latest = sorted.at(-1);
  const alertIds = (sessions: Session[]) => snapshot.alerts.filter((alert) => sessions.some(({ id }) => id === alert.sessionId)).map(({ id }) => id);

  // 指定日期：11/12、11月18日
  const date = /(\d{1,2})\s*[/月]\s*(\d{1,2})\s*[日號]?/.exec(text);
  if (date && latest) {
    const key = `${date[1].padStart(2, '0')}-${date[2].padStart(2, '0')}`;
    const label = `${date[1].padStart(2, '0')}/${date[2].padStart(2, '0')}`;
    const matched = sorted.filter((session) => session.date.slice(5) === key);
    const intent = /發生|為什麼|怎麼了|停|喘|累/.test(text) ? 'event' : 'history';
    if (!matched.length) {
      return {
        intent, sources: [],
        reply: `${label} 沒有${call}的運動紀錄。目前的紀錄範圍是 ${md(sorted[0].date)} 到 ${md(latest.date)}，可以換一個日期問我。`,
      };
    }
    return {
      intent, sources: [...matched.map(({ id }) => id), ...alertIds(matched)],
      reply: `${label} 的紀錄：${matched.map((session) => describeSession(session, snapshot)).join(' ')}`,
    };
  }

  if (/擔心|要緊|嚴重|危險|沒事吧|不要緊|放心/.test(text)) {
    if (!latest && !snapshot.help) {
      return { intent: 'concern', sources: [], reply: `目前沒有可供整理的運動紀錄。可以先聯絡${call}或照護團隊了解近況。${emergency}` };
    }
    const { level, reasons } = report.risk;
    const facts = reasons.map((reason) => reason.replace(/ TSX-\d+/, '').replace('長輩', call));
    const advice = level === 'urgent'
      ? '建議盡快聯繫居服員或照護團隊確認。'
      : level === 'watch'
        ? '如果想多了解，可以直接聯繫居服員，也可以打電話關心。'
        : '可以透過家人近況查看最新紀錄。';
    return {
      intent: 'concern', sources: [...report.notifications.filter((note) => note.level !== 'info').slice(0, 3).map((note) => note.id)],
      reply: `${latest ? `以下依截至 ${md(latest.date)} 的運動紀錄與求助狀態整理。` : ''}${level === 'safe' ? '最近三天的運動紀錄沒有標示異常。' : `${facts.join('、')}。`}`
        + `我只能整理紀錄上的事實，無法判斷身體原因，也不能取代醫療人員的評估。${advice}${emergency}`,
    };
  }

  if (/照護進度|接手|回訪|結案/.test(text)) {
    const askHelp = /求助/.test(text);
    const helpStatus = snapshot.help?.status === 'notified'
      ? '求助已發出，等待居服員接手。'
      : snapshot.help?.status === 'accepted' ? '先前的求助已由居服員接手。' : '';
    const taskStatus = snapshot.task ? `${careProgress[snapshot.task.status]}。` : '';
    if (snapshot.familyCanViewCareStatus === false && (!askHelp || !helpStatus)) {
      return { intent: 'scope', sources: [], reply: '目前未開放查詢照護進度。' };
    }
    return {
      intent: 'status',
      sources: askHelp && snapshot.help ? ['FN-help'] : [],
      reply: askHelp ? helpStatus || '目前沒有可顯示的求助紀錄。' : taskStatus + helpStatus || '目前沒有可顯示的照護進度。',
    };
  }

  if (/通知|訊息|提醒我|發了什麼/.test(text)) {
    const notes = report.notifications.filter((note) => note.level !== 'info').slice(0, 3);
    if (!notes.length) return { intent: 'recent', sources: [], reply: '站內事件摘要目前沒有列出需留意的項目。' };
    return {
      intent: 'recent',
      sources: notes.map((note) => note.id),
      reply: `站內摘要列出這些事件。${notes.map((note) => `${note.title}。${note.message}${note.suggestion}`).join(' ')}`,
    };
  }

  if (/這週|本週|這星期/.test(text)) {
    const week = report.history.find((item) => item.current);
    return week
      ? { intent: 'recent', sources: [...week.records.map(({ id }) => id), ...alertIds(week.records)], reply: weekLine(week) }
      : { intent: 'recent', sources: [], reply: '目前沒有可查閱的運動紀錄。' };
  }

  if (/為什麼|停下|停止|停了|喘|累|發生什麼|怎麼了|中止|沒做完|打電話/.test(text)) {
    const day = /今天/.test(text) ? latest?.date : undefined;
    const stopped = [...sorted].reverse().find((session) => session.stoppedEarly && (!day || session.date === day));
    if (!stopped) return {
      intent: 'event', sources: [],
      reply: day ? `最新的紀錄日是 ${md(day)}，當天沒有提早停止的場次。可以輸入日期查詢過去的事件。` : '目前沒有可查到的提早停止紀錄。',
    };
    return {
      intent: 'event', sources: [stopped.id, ...alertIds([stopped])],
      reply: `最近一次提早停止是 ${describeSession(stopped, snapshot)}我只轉述紀錄，不推測原因。建議先打電話關心${call}，細節再問居服員。`,
    };
  }

  if (/過去|上週|上星期|上禮拜|之前|上個月|以前|歷史|前幾週|每週/.test(text)) {
    const history = report.history;
    if (/上週|上星期|上禮拜/.test(text)) {
      const start = latest ? fromIndex(dayIndex(mondayOf(latest.date)) - 7) : null;
      const week = history.find(({ weekStart }) => weekStart === start);
      if (!week) return { intent: 'history', sources: [], reply: '上週沒有運動紀錄。' };
      const ids = week.records.map(({ id }) => id);
      return { intent: 'history', sources: ids, reply: `上週（${weekLine(week)}）。` };
    }
    const prefix = /上個月/.test(text) && latest && sorted[0].date.slice(0, 7) === latest.date.slice(0, 7)
      ? `目前的紀錄從 ${md(sorted[0].date)} 開始，沒有上個月的資料。以下是已有的每週紀錄：`
      : '過去每週的運動紀錄：';
    return {
      intent: 'history', sources: history.map((week) => `週 ${week.label}`),
      reply: history.length ? `${prefix}${history.map(weekLine).join('。')}。` : '目前沒有過去的運動紀錄。',
    };
  }

  if (/近況|最近|今天|好嗎|還好|狀況|怎麼樣|如何/.test(text)) {
    const window = snapshot.sessions.filter((session) => session.date >= report.recentSummary.from);
    return { intent: 'recent', sources: [...window.map(({ id }) => id), ...alertIds(window)], reply: report.recentSummary.text };
  }

  return {
    intent: 'scope', sources: [],
    reply: `我是家屬 Agent，${scopeNote}你可以問我：${call}的近況（例如「${call}最近好嗎？」）、過去紀錄（「上週運動狀況」或指定日期「11/12」）、某次為什麼停下來，以及需不需要擔心。`
      + '我看不到心率數值，也不做診斷；身體狀況請聯繫照護團隊。',
  };
}
