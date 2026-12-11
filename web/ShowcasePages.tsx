import { useEffect, useState } from 'react';
import type { AgentEntry, DataCheck, DemoSnapshot, IntakeRecord, Role } from '../shared/demo.js';
import { Icon, type IconName } from './icon';
import { compactDate } from './sessionAnalytics';
import { Badge, CardTitle, CountUp, displayTime, gapPhrase, offset, roles, Seal, stopPhrase } from './ui';
import { qualityLabels } from './WorkflowViews';

const stages: { title: string; icon: IconName; caption: string }[] = [
  { title: '設備上傳', icon: 'bike', caption: '藍牙 FTMS 與手環' },
  { title: '品質檢查', icon: 'shield', caption: '五種資料情況' },
  { title: 'Agent 派工', icon: 'agent', caption: '規則內自主完成' },
  { title: '三類報表', icon: 'file', caption: '同一份資料' },
  { title: '存證', icon: 'chain', caption: '雙層驗證值' },
];

// 每種資料情況會由哪些 Agent 做什麼、哪些交給人
const dispatch: Record<DataCheck, { role: Role; text: string; human?: boolean }[]> = {
  complete: [
    { role: 'elder', text: '產生今日成果摘要與今日回顧短片' },
    { role: 'family', text: '更新家屬近況與週報' },
    { role: 'coach', text: '納入同條件趨勢比較' },
  ],
  gap: [
    { role: 'elder', text: '說明「這段沒有心率資料，原因尚未確認」，不補值' },
    { role: 'coach', text: '心率趨勢排除此場，運動時間與功率照常計入' },
    { role: 'care', text: '缺測原因交由居服員確認', human: true },
  ],
  'time-mismatch': [
    { role: 'coach', text: '暫停心率與功率的同步比較' },
    { role: 'care', text: '兩邊原始時間交由人員確認', human: true },
  ],
  duplicate: [
    { role: 'care', text: '辨識為重複上傳並排除，不重建待辦、不重複提醒' },
  ],
  'unknown-source': [
    { role: 'care', text: '標示待確認，請居服員補充裝置來源', human: true },
  ],
};

// 資料情況之外，長輩自述疲累而中止的場次另外交給居服員回訪；重複上傳已排除，不再派工
function dispatchFor(record: IntakeRecord, snapshot: DemoSnapshot) {
  const session = snapshot.sessions.find((item) => item.id === record.sessionId);
  const base = dispatch[record.check];
  if (session?.stopReason !== 'fatigue' || record.check === 'duplicate') return base;
  return [...base, { role: 'care' as const, text: '自述疲累中止，交由居服員下次回訪確認', human: true }];
}

function reportsFor(record: IntakeRecord, snapshot: DemoSnapshot) {
  const session = snapshot.sessions.find((item) => item.id === record.sessionId);
  const minutes = session?.durationMinutes ?? 0;
  switch (record.check) {
    case 'complete': {
      const reading = session?.avgBpm == null ? '' : `${session.samples.length === 1 ? '單點' : '平均'}心率 ${session.avgBpm} bpm。`;
      const stop = session ? stopPhrase(session) : null;
      return [
        session?.stopReason === 'fatigue' ? `${stop}。先停下來休息是對的，居服員下次來會再關心。` : `這次運動了 ${minutes} 分鐘，已收到心跳紀錄。`,
        `${record.sessionId} 完成 ${minutes}/${session?.targetMinutes ?? minutes} 分鐘。${record.handling}。`,
        `${record.sessionId}，來源為${record.device}。${reading}`,
      ];
    }
    case 'gap': {
      const missing = session?.missingMinutes ?? minutes;
      const gap = session?.gap;
      const description = session ? gapPhrase(session) : null;
      const interval = gap ? `（${offset(gap.fromMinute)}–${offset(gap.toMinute)}）` : '';
      return [
        `${description ?? '有一段時間沒收到心跳'}，原因待確認。`,
        `${record.sessionId} 心率缺測 ${missing} 分鐘，已保留原始缺口。`,
        `${record.sessionId} 有效心率 ${minutes - missing}/${minutes} 分鐘，缺測 ${missing} 分鐘${interval}。`,
      ];
    }
    case 'time-mismatch': return [
      `手搖機運動 ${minutes} 分鐘已記錄。`,
      `${record.sessionId} 手環與設備時間相差 3 分鐘，確認前不做同步比較。`,
      `${record.sessionId}：兩來源時間分開保存，待人員確認後再對齊。`,
    ];
    case 'duplicate': return ['（不重複顯示）', '同一場次只計算一次，不重建待辦。', `${record.sessionId}：重複上傳已排除，保留接收紀錄。`];
    case 'unknown-source': return ['（暫不顯示）', '來源不明的紀錄待補充，暫不納入分析。', `${record.device}：未登錄於個案設定，待確認。`];
  }
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function DataFlow({ snapshot }: { snapshot: DemoSnapshot }) {
  const [recordId, setRecordId] = useState(snapshot.intake.find((item) => item.check === 'gap')?.id ?? snapshot.intake[0]?.id);
  const [stage, setStage] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [digest, setDigest] = useState('');
  const record = snapshot.intake.find((item) => item.id === recordId) ?? snapshot.intake[0];

  // 播放時每 0.8 秒推進一個階段
  useEffect(() => {
    if (!playing) return;
    if (stage >= stages.length - 1) { setPlaying(false); return; }
    const timer = window.setTimeout(() => setStage((value) => value + 1), stage < 0 ? 150 : 800);
    return () => window.clearTimeout(timer);
  }, [playing, stage]);

  useEffect(() => {
    if (record) void sha256(JSON.stringify(record)).then(setDigest).catch(() => setDigest(''));
  }, [record]);

  if (!record) return <section className="card"><p className="status-message">目前沒有進件紀錄。</p></section>;
  const stored = record.check === 'complete' || record.check === 'gap' || record.check === 'time-mismatch';
  const reports = reportsFor(record, snapshot);

  function play(id = record.id) {
    setRecordId(id);
    setStage(-1);
    setPlaying(true);
  }

  return (
    <div className="dashboard-stack">
      <section className="card">
        <CardTitle title="選擇一筆進件紀錄" detail="五種情況對應提案中的資料處理規則，點選後播放流程" icon="flow" />
        <div className="case-tabs" role="group" aria-label="進件紀錄">
          {snapshot.intake.map((item) => (
            <button key={item.id} type="button" className="case-tab" aria-pressed={item.id === record.id} onClick={() => play(item.id)}>
              <Badge tone={item.check === 'complete' ? 'teal' : item.check === 'unknown-source' ? 'red' : 'amber'}>{qualityLabels[item.check]}</Badge>
              <strong>{item.sessionId ?? '未對應場次'}</strong>
              <small>{compactDate(item.receivedAt.slice(0, 10))}・{item.device}</small>
            </button>
          ))}
        </div>
      </section>

      <section className="card pipeline-card">
        <div className="section-header">
          <CardTitle title="資料流程" detail={`${record.id}・${displayTime(record.receivedAt)}`} icon="flow" />
          <button type="button" className="button button--primary" onClick={() => play()} disabled={playing}><Icon name="play" size={16} />{stage >= stages.length - 1 ? '重新播放' : '播放流程'}</button>
        </div>
        <ol className="pipeline">
          {stages.map((item, index) => (
            <li key={item.title} className={`pipeline__stage${index <= stage ? ' pipeline__stage--on' : ''}${index === stage ? ' pipeline__stage--now' : ''}`}>
              <span className="pipeline__node"><Icon name={item.icon} size={22} /></span>
              <strong>{item.title}</strong>
              <small>{item.caption}</small>
              {index < stages.length - 1 && <span className="pipeline__wire">{index === stage && playing && <i className="pipeline__packet" />}</span>}
            </li>
          ))}
        </ol>

        <div className="pipeline-detail">
          {stage >= 0 && (
            <article className="pipeline-step">
              <h3><span>1</span>設備上傳</h3>
              <p>{record.device} 透過藍牙 FTMS（模擬）上傳：時間、踏頻、阻力、功率、心率、血氧。</p>
            </article>
          )}
          {stage >= 1 && (
            <article className="pipeline-step">
              <h3><span>2</span>品質檢查・{qualityLabels[record.check]}</h3>
              <p><strong>處理：</strong>{record.handling}</p>
              <p><strong>呈現：</strong>{record.display}</p>
            </article>
          )}
          {stage >= 2 && (
            <article className="pipeline-step">
              <h3><span>3</span>Agent 派工</h3>
              <ul className="dispatch">
                {dispatchFor(record, snapshot).map((item) => (
                  <li key={item.text}><Seal role={item.role} size="sm" /><span>{item.text}</span>{item.human ? <Badge tone="amber">交給人</Badge> : <Badge tone="teal">自主完成</Badge>}</li>
                ))}
              </ul>
            </article>
          )}
          {stage >= 3 && (
            <article className="pipeline-step pipeline-step--wide">
              <h3><span>4</span>同一份資料，三種說法</h3>
              <div className="report-trio">
                <div><small>長輩與家屬版</small><p>{reports[0]}</p></div>
                <div><small>照護與教練版</small><p>{reports[1]}</p></div>
                <div><small>醫療專業版</small><p>{reports[2]}</p></div>
              </div>
            </article>
          )}
          {stage >= 4 && (
            <article className="pipeline-step pipeline-step--wide">
              <h3><span>5</span>存證</h3>
              {stored ? (
                <p>健康原文留在鏈下，僅將驗證值錨定到測試鏈（PoC）。這筆進件的 SHA-256：<code className="hash-reveal">{digest}</code></p>
              ) : <p>這筆資料未納入紀錄，只保留接收日誌，不建立新版本。</p>}
            </article>
          )}
          {stage < 0 && <p className="muted pipeline-hint">按下「播放流程」，看這筆資料如何一路走到五種角色的畫面。</p>}
        </div>
      </section>
    </div>
  );
}

const kindLabels: Record<AgentEntry['kind'], { label: string; tone: 'teal' | 'amber' | 'red' }> = {
  agent: { label: 'Agent 自主完成', tone: 'teal' },
  human: { label: '人員處理', tone: 'amber' },
  rule: { label: '安全規則直接執行', tone: 'red' },
};

const responsibilities: { role: Role; agent: string; human: string }[] = [
  { role: 'elder', agent: '說明今日成果、記錄本人回報', human: '本人決定是否求助與分享' },
  { role: 'family', agent: '授權範圍內的摘要、提醒與週報', human: '確認是否能協助' },
  { role: 'care', agent: '整理事件、待辦、交班與回訪', human: '接手、處理與結案' },
  { role: 'coach', agent: '查詢執行情形、資料品質與可比趨勢', human: '專業判斷是否調整安排' },
  { role: 'medical', agent: '整理長期摘要、來源與版本', human: '醫療判讀與具名確認' },
];

export function AgentLog({ snapshot }: { snapshot: DemoSnapshot }) {
  const [filter, setFilter] = useState<Role | 'all'>('all');
  const entries = snapshot.agentLog.filter((entry) => filter === 'all' || entry.agent === filter);
  const count = (kind: AgentEntry['kind']) => snapshot.agentLog.filter((entry) => entry.kind === kind).length;
  const present = new Set(snapshot.agentLog.map((entry) => entry.agent));

  return (
    <div className="dashboard-stack">
      <div className="metrics">
        <div className="card metric"><div className="metric__label"><span>Agent 自主完成</span><span className="icon-tile"><Icon name="agent" size={18} /></span></div><div className="metric__value"><CountUp value={count('agent')} /><span>件</span></div></div>
        <div className="card metric"><div className="metric__label"><span>交給人處理</span><span className="icon-tile icon-tile--amber"><Icon name="user" size={18} /></span></div><div className="metric__value"><CountUp value={count('human')} /><span>件</span></div></div>
        <div className="card metric"><div className="metric__label"><span>安全規則直接執行</span><span className="icon-tile icon-tile--red"><Icon name="stop" size={18} /></span></div><div className="metric__value"><CountUp value={count('rule')} /><span>件</span></div></div>
      </div>

      <div className="dashboard-grid dashboard-grid--coach">
        <section className="card">
          <div className="section-header">
            <CardTitle title="活動紀錄" detail="最新在前；長輩回報或居服員處理後會即時新增" icon="clock" />
          </div>
          <div className="segmented" role="group" aria-label="依角色篩選">
            <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部</button>
            {roles.filter((role) => present.has(role.value)).map((role) => (
              <button key={role.value} type="button" aria-pressed={filter === role.value} onClick={() => setFilter(role.value)}>{role.label}</button>
            ))}
          </div>
          <ol className="agent-log">
            {entries.map((entry, index) => (
              <li key={entry.id} className={`agent-log__item agent-log__item--${entry.kind}`} style={{ animationDelay: `${Math.min(index, 8) * 50}ms` }}>
                <Seal role={entry.agent} size="sm" />
                <div>
                  <div className="agent-log__head"><strong>{entry.title}</strong><Badge tone={kindLabels[entry.kind].tone}>{kindLabels[entry.kind].label}</Badge></div>
                  <p>{entry.detail}</p>
                  <small>{displayTime(entry.time)}・{roles.find((role) => role.value === entry.agent)?.label} Agent</small>
                </div>
              </li>
            ))}
          </ol>
          {!entries.length && <p className="status-message">目前沒有可查看的活動。</p>}
        </section>

        <section className="card">
          <CardTitle title="規則內自主，規則外交給人" detail="五個 Agent 共用同一模型，只載入各自角色的規則與授權工具" icon="shield" />
          <ul className="duty-list">
            {responsibilities.map((item) => (
              <li key={item.role}>
                <Seal role={item.role} size="sm" />
                <div>
                  <strong>{roles.find((role) => role.value === item.role)?.label}</strong>
                  <p><span className="duty-tag duty-tag--agent">Agent</span>{item.agent}</p>
                  <p><span className="duty-tag duty-tag--human">人</span>{item.human}</p>
                </div>
              </li>
            ))}
          </ul>
          <p className="muted">指標計算、權限檢查與資料寫入由後端執行；越權請求一律拒絕。AI 輸出與紀錄不符時退回固定模板。</p>
        </section>
      </div>
    </div>
  );
}
