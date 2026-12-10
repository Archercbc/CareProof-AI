import { scopeLabels } from '../shared/access.js';
import type { AuthorizedSnapshot, ChatResult, Link, Review } from '../shared/access.js';
import type { CareStatus, DemoSnapshot, Session } from '../shared/demo.js';

// 摘要層：保留運動量與強度，移除逐分鐘取樣、心率與來源；居服員另可看運動前後量測
function summary(session: Session, keepVitals = false): Session {
  return {
    ...session,
    samples: [],
    source: '',
    conditions: '',
    avgBpm: null,
    peakBpm: null,
    strength: [],
    before: keepVitals ? session.before : null,
    after: keepVitals ? session.after : null,
  };
}

// 長輩本人可看自己的完整曲線，但不顯示專業量測條件
function elderChart(session: Session): Session {
  return { ...session, conditions: '' };
}

export function project(snapshot: DemoSnapshot, owner: boolean, link: Link | null, reviews: Review[]): AuthorizedSnapshot {
  const scopes = new Set(link?.scopes);
  const clinicalHistory = scopes.has('version-verify');
  const workflow = scopes.has('care-workflow');
  const basicStatus = scopes.has('care-status');
  const detail = scopes.has('exercise-detail');
  const history = scopes.has('care-history');
  const visibleSessions = detail
    ? snapshot.sessions
    : owner
      ? snapshot.sessions.map(elderChart)
      : snapshot.sessions.map((session) => summary(session, workflow));
  const agentRole = owner ? 'elder' : link?.account.role;

  return {
    person: snapshot.person,
    scenarioSessionId: snapshot.scenarioSessionId,
    versionSessionId: snapshot.versionSessionId,
    followUpSessionId: owner || workflow || detail ? snapshot.followUpSessionId : '',
    sessions: visibleSessions,
    plan: snapshot.plan,
    baselines: owner || detail ? snapshot.baselines : [],
    alerts: snapshot.alerts.map((alert) => owner || workflow || detail || history ? alert : { ...alert, rule: '', detail: '' }),
    intake: snapshot.intake,
    agentLog: workflow || history ? snapshot.agentLog : snapshot.agentLog.filter(({ agent }) => agent === agentRole),
    task: owner || workflow ? snapshot.task : basicStatus && snapshot.task
      ? { id: '', status: snapshot.task.status, report: '', owner: '', due: '' }
      : null,
    help: owner || workflow ? snapshot.help : link?.notifications && snapshot.help
      ? { status: snapshot.help.status, recipient: '' }
      : null,
    timeline: scopes.has('care-history') ? snapshot.timeline : [],
    versions: clinicalHistory ? snapshot.versions : [],
    ...(clinicalHistory ? { reviews } : {}),
  };
}

const statusReplies: Record<CareStatus, string> = {
  pending: '配戴回報已登記，正在等候居服員接手。',
  accepted: '居服員已接手配戴確認。',
  adjusted: '居服員已記錄協助重新配戴，下一場活動後會再回訪。',
  followup: '居服員已完成回訪，正在等候確認結案。',
  closed: '居服員已確認配戴處理與回訪結案。',
};

export function chatReply(message: string, snapshot: AuthorizedSnapshot, owner: boolean, link: Link | null): ChatResult {
  if (/求助|不適|頭暈|胸痛|跌倒|呼吸困難|很喘/.test(message)) {
    return {
      intent: 'help',
      reply: owner
        ? '請使用「通知照護人員」發出站內通知。若需緊急協助，請直接聯繫當地緊急服務。'
        : '長輩可以從自己的工作區發出站內求助。若需緊急協助，請直接聯繫當地緊急服務。',
    };
  }
  if (/分享|授權|隱私|權限|診斷|處方|原始資料|病情|藥|正常/.test(message)) {
    return {
      intent: 'scope',
      reply: owner
        ? '你可以在照護團隊查看分享對象、範圍及到期日。運動摘要提供完成時間及資料缺測資訊，身體不適或醫療問題請聯繫專業人員。'
        : '你目前可查閱：' + (link?.scopes.map((scope) => scopeLabels[scope]).join('、') ?? '無有效授權') + '。',
    };
  }
  if (/進度|照護|回訪|待辦|接手|確認/.test(message)) {
    if (!snapshot.task) {
      const current = snapshot.sessions.find(({ id }) => id === snapshot.scenarioSessionId);
      if (current?.gap) return { intent: 'status', reply: '有一段心跳沒收到，目前尚未有回報。原因仍待確認。' };
      return { intent: 'status', reply: '目前沒有待確認的配戴回報。' };
    }
    const owner = snapshot.task.owner ? `${snapshot.task.owner}。` : '';
    return { intent: 'status', reply: statusReplies[snapshot.task.status] + (snapshot.task.status === 'accepted' && owner ? owner : '') };
  }
  if (/手環|配戴|回報|鬆掉|鬆了/.test(message)) {
    return {
      intent: 'report',
      reply: owner
        ? '你可以使用「回報配戴情形」登記本人說明，送出後由居服員確認。'
        : '長輩可從自己的工作區回報配戴情形，你可以在家屬摘要查看後續進度。',
    };
  }
  if (!/運動|時間|分鐘|完成|心率|心跳|缺測|缺口|資料空白/.test(message)) {
    return { intent: 'scope', reply: '我可以查運動紀錄、心跳紀錄的空白時段，以及照護人員的接手進度。你想查哪一項？' };
  }
  const session = snapshot.sessions.find(({ id }) => id === snapshot.scenarioSessionId);
  if (!session) return { intent: 'record', reply: '目前沒有可查閱的運動場次。' };
  if (!session.gap) {
    return { intent: 'record', reply: '這場運動已完成 ' + session.durationMinutes + ' 分鐘，心率資料完整。' };
  }
  const { durationMinutes, missingMinutes, gap } = session;
  return {
    intent: 'record',
    reply: '這場運動已完成 ' + durationMinutes + ' 分鐘。第 ' + gap.fromMinute + ' 至 ' + gap.toMinute
      + ' 分鐘沒有收到心率資料，共缺測 ' + missingMinutes + ' 分鐘。原因仍待確認。',
  };
}
