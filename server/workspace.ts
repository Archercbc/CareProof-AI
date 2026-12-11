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
  const family = !owner && link?.account.role === 'family';
  const exercise = !family || scopes.has('exercise-summary');
  const clinicalHistory = !family && scopes.has('version-verify');
  const workflow = !family && scopes.has('care-workflow');
  const basicStatus = scopes.has('care-status');
  // 家屬的 Agent 紀錄與警示可能同時包含運動和照護資訊，須具備兩項授權。
  const combined = !family || (exercise && basicStatus);
  const detail = !family && scopes.has('exercise-detail');
  const history = !family && scopes.has('care-history');
  const visibleSessions = !exercise ? [] : detail
    ? snapshot.sessions
    : owner
      ? snapshot.sessions.map(elderChart)
      : snapshot.sessions.map((session) => summary(session, workflow));
  const agentRole = owner ? 'elder' : link?.account.role;

  return {
    person: snapshot.person,
    scenarioSessionId: exercise ? snapshot.scenarioSessionId : '',
    familyReportThrough: exercise ? snapshot.familyReportThrough : '',
    ...(family ? { familyCanViewCareStatus: basicStatus } : {}),
    versionSessionId: exercise ? snapshot.versionSessionId : '',
    followUpSessionId: owner || workflow || detail ? snapshot.followUpSessionId : '',
    sessions: visibleSessions,
    plan: exercise ? snapshot.plan : null,
    baselines: owner || detail ? snapshot.baselines : [],
    alerts: !combined ? [] : snapshot.alerts.map((alert) => owner || workflow || detail || history ? alert : { ...alert, rule: '', detail: '' }),
    intake: exercise ? snapshot.intake : [],
    agentLog: !combined ? [] : workflow || history ? snapshot.agentLog : snapshot.agentLog.filter(({ agent }) => agent === agentRole),
    task: owner || workflow ? snapshot.task : basicStatus && snapshot.task
      ? { id: '', status: snapshot.task.status, report: '', owner: '', due: '' }
      : null,
    help: owner || workflow ? snapshot.help : link?.notifications && snapshot.help
      ? { status: snapshot.help.status, recipient: '' }
      : null,
    timeline: history ? snapshot.timeline : [],
    versions: clinicalHistory ? snapshot.versions : [],
    ...(clinicalHistory ? { reviews } : {}),
  };
}

const statusReplies: Record<CareStatus, string> = {
  pending: '本人回報已登記，正在等候居服員接手。',
  accepted: '居服員已接手處理回報。',
  adjusted: '居服員已記錄處理情形，下一場活動後會再回訪。',
  followup: '居服員已完成回訪，正在等候確認結案。',
  closed: '居服員已完成回訪並結案。',
};

function smallTalk(message: string, name: string): ChatResult {
  const chat = (reply: string): ChatResult => ({ intent: 'chat', reply });
  if (/孤單|寂寞|沒人陪/.test(message)) return chat('我可以陪你聊一會兒。想說說今天的心情，還是想聽個小笑話？');
  if (/不開心|不高興|難過|心情.{0,3}(差|不好|低落)|煩惱|擔心/.test(message)) {
    return chat('聽起來今天有點不好過。你可以慢慢說，我在聽。');
  }
  if (/開心|高興|快樂|好心情|心情.{0,3}(好|不錯)/.test(message)) {
    return chat('聽到你很開心，真好！今天有什麼事讓你笑了呢？');
  }
  if (/無聊|笑話/.test(message)) return chat('小明問阿公：「你怎麼每天都在看日曆？」阿公說：「我在等放假的日子翻過來啊！」');
  if (/謝謝|感謝/.test(message)) return chat('不客氣！下次想聊聊，隨時可以來找我。');
  if (/晚安|再見|掰掰/.test(message)) return chat('很高興和你聊了一會兒，祝你休息得舒服。我們下次再聊！');
  if (/你好|您好|哈囉|哈啰|早安|午安|嗨|你是誰|hello/i.test(message)) {
    return chat(`${name}，你好！我是照護小幫手。今天心情怎麼樣？`);
  }
  if (/聊|陪我/.test(message)) return chat('好呀，我們聊聊。今天過得怎麼樣？有開心的事，或是有點煩心，都可以跟我說。');
  return { intent: 'scope', reply: '這句我還沒聽懂。可以跟我聊聊心情，或問我怎麼看提醒和運動紀錄。' };
}

export function chatReply(message: string, snapshot: AuthorizedSnapshot, owner: boolean, link: Link | null): ChatResult {
  if (/求助|需要幫忙|救命|不適|不舒服|頭暈|頭痛|胸口?(?:很|好|有點)?[痛悶]|肚子痛|[跌摔]倒|昏倒|呼吸困難|(?:不能|無法)呼吸|喘不過氣|很喘/.test(message)) {
    return {
      intent: 'help',
      reply: owner
        ? '需要緊急協助時，請直接撥打 119。要通知照護人員，請按「回到求助」，再按「我需要幫忙」。'
        : '長輩可以從自己的工作區發出站內求助。若需緊急協助，請直接聯繫當地緊急服務。',
    };
  }
  if (/分享|授權|隱私|權限|診斷|處方|治療|原始資料|病情|正常/.test(message) || (!owner && message.includes('藥'))) {
    return {
      intent: 'scope',
      reply: owner
        ? '你可以在照護團隊查看分享對象、範圍及到期日。運動摘要提供完成時間及資料缺測資訊，身體不適或醫療問題請聯繫專業人員。'
        : '你目前可查閱：' + (link?.scopes.map((scope) => scopeLabels[scope]).join('、') ?? '無有效授權') + '。',
    };
  }
  if (owner && message.includes('藥')) {
    if (/提醒|通知/.test(message) && !/劑量|幾顆|幾粒|幾次|多少|補吃|漏服|停藥|副作用|吃過|吃了/.test(message)) {
      return { intent: 'reminders', reply: '請先看藥袋上的用藥時間，再按「查看我的提醒」設定吃藥通知。' };
    }
    return { intent: 'scope', reply: '我無法確認你是否吃過藥。用藥請依照藥袋指示，有疑問請問藥師或醫師。' };
  }
  if (owner && /提醒|喝水|補水|推播/.test(message)) {
    return { intent: 'reminders', reply: '按「查看我的提醒」，就能查看或調整喝水、運動和吃藥的通知時間。' };
  }
  if (/進度|照護|回訪|待辦|接手|確認/.test(message)) {
    if (snapshot.familyCanViewCareStatus === false) {
      return { intent: 'scope', reply: '尚未取得查看照護進度的授權。' };
    }
    if (!snapshot.task) {
      const current = snapshot.sessions.find(({ id }) => id === snapshot.scenarioSessionId);
      if (current?.gap) return { intent: 'status', reply: '有一段心跳沒收到，目前尚未有回報。原因仍待確認。' };
      return { intent: 'status', reply: '目前沒有待處理的照護待辦。' };
    }
    const owner = snapshot.task.owner ? `${snapshot.task.owner}。` : '';
    return { intent: 'status', reply: statusReplies[snapshot.task.status] + (snapshot.task.status === 'accepted' && owner ? owner : '') };
  }
  if (/手環|配戴|回報|鬆掉|鬆了/.test(message)) {
    if (snapshot.familyCanViewCareStatus === false) {
      return { intent: 'scope', reply: '尚未取得查看照護進度的授權。' };
    }
    return {
      intent: 'report',
      reply: owner
        ? '你可以使用「回報配戴情形」登記本人說明，送出後由居服員確認。'
        : '長輩可從自己的工作區回報配戴情形，你可以在家屬摘要查看後續進度。',
    };
  }
  if (owner && /加油|鼓勵|打氣/.test(message)) {
    return { intent: 'chat', reply: `${snapshot.person.name}，我幫你加油！照著自己的步調來，每一小步都算數。` };
  }
  if (!/運動|時間|分鐘|完成|心率|心跳|缺測|缺口|資料空白|停下/.test(message)) {
    if (owner) return smallTalk(message, snapshot.person.name);
    const exercise = link?.scopes.includes('exercise-summary');
    const care = snapshot.familyCanViewCareStatus !== false;
    if (!exercise && !care) return { intent: 'scope', reply: '尚未取得查看運動摘要或照護進度的授權。' };
    if (!care) return { intent: 'scope', reply: '我可以查運動紀錄、提早停止與心跳紀錄的空白時段。' };
    if (!exercise) return { intent: 'scope', reply: '我可以查照護人員的接手進度。' };
    return { intent: 'scope', reply: '我可以查運動紀錄、提早停止與心跳紀錄的空白時段，以及照護人員的接手進度。' };
  }
  if (!owner && !link?.scopes.includes('exercise-summary')) {
    return { intent: 'scope', reply: '尚未取得查看運動摘要的授權。' };
  }
  const session = snapshot.sessions.find(({ id }) => id === snapshot.scenarioSessionId);
  if (!session) return { intent: 'record', reply: '目前沒有可查閱的運動場次。' };
  // 心跳很快而停止：轉述原話，並說明不是缺資料
  if (session.stopReason === 'heart-rate') {
    return {
      intent: 'record',
      reply: '這場運動目標 ' + session.targetMinutes + ' 分鐘，第 ' + session.durationMinutes + ' 分鐘停下來。'
        + (session.selfReport ? '長輩當時說：「' + session.selfReport + '」' : '心跳變得很快、覺得很喘。')
        + '心率有超過醫療團隊設定的上限，不是資料不見。',
    };
  }
  // 長輩自述疲累而中止：轉述原話，不推測原因
  if (session.stopReason === 'fatigue') {
    return {
      intent: 'record',
      reply: '這場運動目標 ' + session.targetMinutes + ' 分鐘，第 ' + session.durationMinutes + ' 分鐘停下來。'
        + (session.selfReport ? '長輩當時說：「' + session.selfReport + '」' : '')
        + '居服員下次回訪會特別確認。',
    };
  }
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
