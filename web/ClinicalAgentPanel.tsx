import { useState } from 'react';
import type { AuthorizedSnapshot, ClinicalAgentAction, ClinicalAgentResult } from '../shared/access.js';
import type { AgentViewpoint, ClinicalIndicatorReport, MedicationContext } from '../shared/clinical.js';
import { formatClinicalMetricLine } from './ClinicalIndicatorsCard';
import { Icon } from './icon';
import { Badge } from './ui';

export type HandoffAudienceTab = 'chart' | 'elder' | 'care_family' | 'coach';

export type AgentFollowUpOption = {
  label: string;
  action?: ClinicalAgentAction;
  message?: string;
  tone?: 'guard';
};

const VIEWPOINT_STATUS_LABEL: Record<AgentViewpoint['status'], string> = {
  ok: '趨勢平穩／正向',
  watch: '回診需留意',
  urgent: '高優先安全警示',
};

const VIEWPOINT_STATUS_TONE: Record<AgentViewpoint['status'], 'teal' | 'amber' | 'red'> = {
  ok: 'teal',
  watch: 'amber',
  urgent: 'red',
};

const MEMORY_TAG_LABELS: Record<string, string> = {
  'risk:safe': '近 3 日風險：未見警示',
  'risk:low': '近 3 日風險：低',
  'risk:watch': '近 3 日風險：留意',
  'risk:urgent': '近 3 日風險：高優先',
  'sarcopenia:improving': '肌少指標：改善中',
  'sarcopenia:stable': '肌少指標：穩定',
  'sarcopenia:attention': '肌少指標：待留意',
  'sarcopenia:insufficient_data': '肌少指標：資料不足',
  'metabolic:improving': '代謝耐力：改善中',
  'metabolic:stable': '代謝耐力：穩定',
  'metabolic:attention': '代謝耐力：待留意',
  'metabolic:insufficient_data': '代謝耐力：資料不足',
  'cardiac_resting_hr:improving': '休息心跳：改善中',
  'cardiac_resting_hr:stable': '休息心跳：穩定',
  'cardiac_resting_hr:attention': '休息心跳：待留意',
  'cardiac_resting_hr:insufficient_data': '休息心跳：資料不足',
  'medication:missed': '近 7 日有漏服紀錄',
};

function formatMemoryTag(tag: string): string {
  if (MEMORY_TAG_LABELS[tag]) return MEMORY_TAG_LABELS[tag];
  if (tag.startsWith('xcheck:')) return `用藥交叉規則：${tag.slice(7)}`;
  return tag;
}

function uniqueLines(lines: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of lines) {
    const cleaned = (raw ?? '').trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function buildAudienceScripts(
  result: ClinicalAgentResult,
  snapshot: AuthorizedSnapshot,
): Record<HandoffAudienceTab, { title: string; badge: string; privacyNote?: string; internalNote?: string; lines: string[]; copyText: string }> {
  const report: ClinicalIndicatorReport | undefined = result.indicatorReport;
  const viewpoint = result.viewpoint;
  const personLabel = `${snapshot.person.name}（${snapshot.person.id}）`;

  // 1. 回診病歷摘要（純客觀數據 + 缺測不補值 + 用藥註記）
  const chartLines: string[] = [];
  if (viewpoint) chartLines.push(`【Agent 綜合判讀】${viewpoint.headline}`);
  if (report && report.cards.length > 0) {
    for (const card of report.cards) {
      const measured = card.metrics
        .filter((m) => m.currentValue !== null || m.baselineValue !== null)
        .map((m) => formatClinicalMetricLine(m));
      chartLines.push(`• ${card.title}（${card.statusLabel}）：${measured.length ? measured.join('；') : card.summary}`);
      if (card.dataGaps.length > 0) {
        chartLines.push(`  - 缺測未補值：${card.dataGaps[0]}`);
      }
      if (card.medicationNote) {
        chartLines.push(`  - 用藥註記：${card.medicationNote}`);
      }
    }
  } else {
    for (const line of result.bullets) {
      chartLines.push(`• ${line}`);
    }
  }
  const chartCopy = [
    `【CareProof 醫療資料 Agent 回診客觀摘要】${personLabel}`,
    ...chartLines,
    '※ 本摘要由受控醫療資料 Agent 依授權實測紀錄彙整，缺測不補值，不取代臨床診斷與處方決策。',
  ].join('\n');

  // 2. 給長輩（正向鼓勵、清楚具體、不含處方藥名）
  const elderLines = uniqueLines([
    ...(viewpoint ? [viewpoint.handoffForAgents.elder] : []),
    ...(report?.cards.map((card) => `${card.status === 'attention' ? '安全提醒' : '生活進步'}：${card.lifeBenefit.headline}`) ?? []),
    ...(report?.cards
      .filter((card) => card.status === 'improving')
      .map((card) => card.lifeBenefit.encouragementPrompt) ?? []),
  ]);
  if (elderLines.length === 0) {
    elderLines.push('這段時間持續保持規律活動很不容易，感覺累或喘時記得先停下來休息，回診時一起看進步的地方。');
  }
  const elderCopy = [
    `【給 ${snapshot.person.name} 的診間鼓勵與生活建議】`,
    ...elderLines.map((line) => `• ${line}`),
  ].join('\n');

  // 3. 給家屬（嚴格去識別：僅引用 family 建議與生活表現，完全排除用藥分類與漏服次數；居服核對備忘獨立標示且不進對外複製）
  const careFamilyLines = uniqueLines([
    ...(viewpoint?.handoffForAgents.family ? [`陪伴重點：${viewpoint.handoffForAgents.family}`] : []),
    ...(report?.cards.flatMap((card) => card.lifeBenefit.activities.slice(0, 2).map((act) => `日常幫助：${act}`)) ?? []),
  ]);
  if (careFamilyLines.length === 0) {
    careFamilyLines.push('請持續協助留意運動前後的精神、呼吸順暢度與日常起身穩定度，若有不適先暫停並回報醫療團隊。');
  }
  const careInternalNote = viewpoint?.handoffForAgents.care?.trim() || undefined;
  const careFamilyCopy = [
    `【給家屬的居家陪伴與生活建議】${snapshot.person.name}`,
    ...careFamilyLines.map((line) => `• ${line}`),
    '（已套用隱私分級，不含具體處方藥名、藥物分類、劑量或漏服紀錄）',
  ].join('\n');

  // 4. 給運動教練（嚴格角色隔離脫敏）
  const coachLines = uniqueLines([
    ...(viewpoint ? [viewpoint.handoffForAgents.coach] : []),
    ...(snapshot.plan
      ? [`現行核定安全界線：每週 ${snapshot.plan.weeklySessions} 次、每次 ${snapshot.plan.minutesPerSession} 分、心率上限 ${snapshot.plan.bpmCeiling} bpm（調整須由醫師核定）。`]
      : []),
  ]);
  if (coachLines.length === 0) {
    coachLines.push('請維持現行核定強度並併參長輩自覺費力程度（RPE），若出現異常喘促或心率達上限請立即中止。');
  }
  const coachCopy = [
    `【給運動教練的訓練安全邊界建議】${snapshot.person.name}`,
    ...coachLines.map((line) => `• ${line}`),
    '（已套用隱私分級，僅傳遞訓練安全邊界，不含處方藥名與劑量）',
  ].join('\n');

  return {
    chart: {
      title: '回診病歷摘要',
      badge: '醫師專用・含實測與缺測揭露',
      lines: chartLines,
      copyText: chartCopy,
    },
    elder: {
      title: '給長輩',
      badge: '診間鼓勵・正向溝通',
      privacyNote: '已依對象調整用語：聚焦生活進步與正向鼓勵，不含處方藥名與劑量',
      lines: elderLines,
      copyText: elderCopy,
    },
    care_family: {
      title: '給家屬',
      badge: '居家陪伴與生活重點',
      privacyNote: '已套用隱私分級：不含處方藥名、藥物分類、劑量與漏服紀錄',
      internalNote: careInternalNote,
      lines: careFamilyLines,
      copyText: careFamilyCopy,
    },
    coach: {
      title: '給運動教練',
      badge: '訓練安全邊界交接',
      privacyNote: '已套用隱私分級：僅傳遞訓練安全邊界，不含處方藥名與劑量',
      lines: coachLines,
      copyText: coachCopy,
    },
  };
}

export function buildFollowUpOptions(
  result: ClinicalAgentResult,
  snapshot: AuthorizedSnapshot,
  medicationContext: MedicationContext,
): AgentFollowUpOption[] {
  const options: AgentFollowUpOption[] = [];
  const hasMedSignals = medicationContext.crossChecks.length > 0 || medicationContext.adherence.missedDoses > 0;
  const hasAlerts = snapshot.alerts.length > 0;

  if (result.blocked || result.action === 'prescription') {
    options.push(
      { label: '改查客觀指標與共照建議', action: 'indicators' },
      { label: '檢視現行用藥與服藥關聯', action: 'medications' },
      { label: '核對版本與存證狀態', action: 'versions' },
    );
    return options;
  }

  if (result.action === 'indicators') {
    if (hasMedSignals) {
      options.push({ label: '追查用藥與運動心率交互', action: 'medications' });
    }
    if (hasAlerts) {
      options.push({ label: '比對超上限與缺測場次', action: 'alerts' });
    }
    options.push({ label: '檢視前後測體適能明細', action: 'baselines' });
    options.push({ label: '測試護欄：詢問調藥／改阻力', action: 'prescription', tone: 'guard' });
    return options.slice(0, 3);
  }

  if (result.action === 'medications') {
    options.push({ label: '彙整指標解讀與共照建議', action: 'indicators' });
    options.push({ label: '比對血壓與血氧反應', action: 'vitals' });
    options.push({ label: '檢視超上限與缺測場次', action: 'alerts' });
    return options.slice(0, 3);
  }

  if (result.action === 'alerts' || result.action === 'vitals' || result.action === 'strength') {
    options.push({ label: '彙整指標解讀與共照建議', action: 'indicators' });
    if (hasMedSignals) {
      options.push({ label: '交叉核對本週服藥紀錄', action: 'medications' });
    }
    options.push({ label: '整理回診重點摘要', action: 'summary' });
    return options.slice(0, 3);
  }

  options.push(
    { label: '彙整指標解讀與共照建議', action: 'indicators' },
    { label: '檢視現行用藥與服藥關聯', action: 'medications' },
    { label: '核對版本與存證狀態', action: 'versions' },
  );
  return options.slice(0, 3);
}

async function copyPlainText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', 'true');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function ClinicalAgentPolicyBar({
  personName,
  caseId,
  authorizedMedications,
}: {
  personName: string;
  caseId: string;
  authorizedMedications: boolean;
}) {
  return (
    <div className="agent-policy-bar" role="note" aria-label="醫療 AI Agent 受控邊界狀態">
      <div className="agent-policy-bar__scope">
        <span className="agent-live-dot" aria-hidden="true" />
        <strong>受控醫療 Agent 運作中</strong>
        <span className="muted">對象：{personName}（{caseId}）</span>
      </div>
      <div className="agent-policy-bar__rules">
        <span className="agent-rule-pill agent-rule-pill--allow">✓ 實測溯源</span>
        <span className="agent-rule-pill agent-rule-pill--allow">✓ 缺測不補值</span>
        {authorizedMedications && (
          <span className="agent-rule-pill agent-rule-pill--allow">✓ 跨角色脫敏交接</span>
        )}
        <span className="agent-rule-pill agent-rule-pill--guard">✕ 不代開處方／不代下診斷</span>
      </div>
    </div>
  );
}

export function ClinicalAgentViewpointCard({
  viewpoint,
  snapshot,
  onInspectSession,
}: {
  viewpoint: AgentViewpoint;
  snapshot: AuthorizedSnapshot;
  onInspectSession: (sessionId: string) => void;
}) {
  const sessionIdSet = new Set(snapshot.sessions.map((s) => s.id));
  return (
    <section className={`agent-viewpoint agent-viewpoint--${viewpoint.status}`} aria-label="醫療 Agent 綜合判讀">
      <div className="agent-viewpoint__head">
        <span className="agent-viewpoint__eyebrow">醫療 Agent 綜合判讀・{viewpoint.id}</span>
        <Badge tone={VIEWPOINT_STATUS_TONE[viewpoint.status]}>
          {VIEWPOINT_STATUS_LABEL[viewpoint.status]}
        </Badge>
      </div>
      <p className="agent-viewpoint__headline">{viewpoint.headline}</p>

      {viewpoint.memoryTags.length > 0 && (
        <div className="agent-memory-tags" aria-label="Agent 結構化臨床標記">
          {viewpoint.memoryTags.slice(0, 6).map((tag) => (
            <span key={tag} className="agent-memory-tag">{formatMemoryTag(tag)}</span>
          ))}
        </div>
      )}

      <details className="agent-reasoning">
        <summary>
          查看推理依據與證據索引（{viewpoint.reasoning.length} 項依據・{viewpoint.evidenceRefs.length} 筆索引）
        </summary>
        <div className="agent-reasoning__body">
          <ol className="agent-reasoning__steps">
            {viewpoint.reasoning.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ol>
          {viewpoint.evidenceRefs.length > 0 && (
            <div className="agent-evidence-refs">
              <small>可驗證證據編號：</small>
              {viewpoint.evidenceRefs.slice(0, 10).map((refId) => (
                sessionIdSet.has(refId) ? (
                  <button
                    key={refId}
                    type="button"
                    className="agent-evidence-chip agent-evidence-chip--link"
                    onClick={() => onInspectSession(refId)}
                    title={`點擊檢視 ${refId} 原始場次紀錄`}
                  >
                    {refId} ↗
                  </button>
                ) : (
                  <span key={refId} className="agent-evidence-chip">{refId}</span>
                )
              ))}
            </div>
          )}
        </div>
      </details>
    </section>
  );
}

export function ClinicalAgentCommunicationPanel({
  result,
  snapshot,
}: {
  result: ClinicalAgentResult;
  snapshot: AuthorizedSnapshot;
}) {
  const communicationTabs: Array<Exclude<HandoffAudienceTab, 'chart'>> = ['elder', 'care_family', 'coach'];
  const [activeTab, setActiveTab] = useState<Exclude<HandoffAudienceTab, 'chart'>>('elder');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const scripts = buildAudienceScripts(result, snapshot);
  const currentScript = scripts[activeTab];

  async function handleCopy(key: string, text: string) {
    const ok = await copyPlainText(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    }
  }

  return (
    <section className="agent-handoff-studio" aria-label="跨角色共照溝通建議">
      <div className="agent-handoff-studio__head">
        <div>
          <strong>跨角色共照溝通建議</strong>
          <small>依溝通對象自動調整表達重點與隱私分級</small>
        </div>
      </div>

      <div className="agent-handoff-tabs" role="tablist" aria-label="切換溝通對象">
        {communicationTabs.map((tabKey) => (
          <button
            key={tabKey}
            type="button"
            role="tab"
            aria-selected={activeTab === tabKey}
            className={activeTab === tabKey ? 'agent-handoff-tab agent-handoff-tab--active' : 'agent-handoff-tab'}
            onClick={() => setActiveTab(tabKey)}
          >
            {scripts[tabKey].title}
          </button>
        ))}
      </div>

      <div className="agent-handoff-pane" role="tabpanel">
        <div className="agent-handoff-pane__meta">
          <Badge tone="neutral">{currentScript.badge}</Badge>
          <button
            type="button"
            className="clinical-toggle agent-copy-btn"
            onClick={() => void handleCopy(activeTab, currentScript.copyText)}
          >
            {copiedKey === activeTab ? '已複製 ✓' : '複製內容'}
          </button>
        </div>
        {currentScript.privacyNote && (
          <p className="agent-privacy-note">🔒 {currentScript.privacyNote}</p>
        )}
        <ul className="agent-handoff-pane__list">
          {currentScript.lines.map((line, idx) => (
            <li key={idx}>{line}</li>
          ))}
        </ul>
        {currentScript.internalNote && (
          <div className="agent-internal-note" role="note">
            <strong>僅供居服內部核對（不包含於對外複製）</strong>
            <p>{currentScript.internalNote}</p>
          </div>
        )}
      </div>
    </section>
  );
}

export function ClinicalAgentFollowUps({
  result,
  snapshot,
  medicationContext,
  busy,
  onRunFollowUp,
}: {
  result: ClinicalAgentResult;
  snapshot: AuthorizedSnapshot;
  medicationContext: MedicationContext;
  busy: boolean;
  onRunFollowUp: (option: AgentFollowUpOption) => void;
}) {
  const followUps = buildFollowUpOptions(result, snapshot, medicationContext);
  return (
    <div className="agent-followups" aria-label="建議下一步追問">
      <span className="agent-followups__label">建議下一步：</span>
      <div className="agent-followups__chips">
        {followUps.map((opt) => (
          <button
            key={opt.label}
            type="button"
            disabled={busy}
            className={opt.tone === 'guard' ? 'clinical-chip clinical-chip--guard' : 'clinical-chip agent-followup-chip'}
            onClick={() => onRunFollowUp(opt)}
          >
            ↳ {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ClinicalAgentIntelligenceView({
  result,
  snapshot,
  medicationContext,
  busy,
  onInspectSession,
  onRunFollowUp,
}: {
  result: ClinicalAgentResult;
  snapshot: AuthorizedSnapshot;
  medicationContext: MedicationContext;
  busy: boolean;
  onInspectSession: (sessionId: string) => void;
  onRunFollowUp: (option: AgentFollowUpOption) => void;
}) {
  return (
    <div className="agent-intel">
      {result.viewpoint && !result.blocked && (
        <ClinicalAgentViewpointCard
          viewpoint={result.viewpoint}
          snapshot={snapshot}
          onInspectSession={onInspectSession}
        />
      )}
      {!result.blocked && (result.viewpoint || result.indicatorReport) && (
        <ClinicalAgentCommunicationPanel result={result} snapshot={snapshot} />
      )}
      <ClinicalAgentFollowUps
        result={result}
        snapshot={snapshot}
        medicationContext={medicationContext}
        busy={busy}
        onRunFollowUp={onRunFollowUp}
      />
    </div>
  );
}

export function HandoffPreviewModal({
  result,
  snapshot,
  onClose,
  onOpenReport,
}: {
  result: ClinicalAgentResult;
  snapshot: AuthorizedSnapshot;
  onClose: () => void;
  onOpenReport: () => void;
}) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const scripts = buildAudienceScripts(result, snapshot);
  const order: Array<Exclude<HandoffAudienceTab, 'chart'>> = ['elder', 'care_family', 'coach'];

  async function copyWithKey(key: string, text: string) {
    const ok = await copyPlainText(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    }
  }

  function handleCopyExternal() {
    const combined = order.map((key) => scripts[key].copyText).join('\n\n---\n\n');
    void copyWithKey('external', combined);
  }

  function handleCopyChart() {
    void copyWithKey('chart-only', scripts.chart.copyText);
  }

  return (
    <div
      className="session-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="session-modal session-modal--wide" role="dialog" aria-modal="true" aria-label="跨角色共照溝通建議預覽">
        <header className="session-modal__head">
          <div>
            <h3>跨角色共照溝通建議</h3>
            <p className="muted">
              {snapshot.person.name}（{snapshot.person.id}）・已依對象套用隱私分級（對外版本不含處方藥名、藥物分類與劑量）
            </p>
          </div>
          <button type="button" className="clinical-toggle" onClick={onClose} aria-label="關閉">
            <Icon name="close" size={16} />關閉
          </button>
        </header>

        <div className="session-modal__body">
          <div className="agent-preview-grid">
            {order.map((key) => {
              const item = scripts[key];
              return (
                <section key={key} className="agent-preview-card">
                  <header className="agent-preview-card__head">
                    <div>
                      <strong>{item.title}</strong>
                      <Badge tone="neutral">{item.badge}</Badge>
                    </div>
                    <button
                      type="button"
                      className="clinical-toggle agent-copy-btn"
                      onClick={() => void copyWithKey(`card-${key}`, item.copyText)}
                    >
                      {copiedKey === `card-${key}` ? '已複製 ✓' : '複製此對象'}
                    </button>
                  </header>
                  {item.privacyNote && <p className="agent-privacy-note">🔒 {item.privacyNote}</p>}
                  <ul className="agent-handoff-pane__list">
                    {item.lines.map((line, idx) => (
                      <li key={idx}>{line}</li>
                    ))}
                  </ul>
                  {item.internalNote && (
                    <div className="agent-internal-note" role="note">
                      <strong>僅供居服內部核對（不包含於對外複製）</strong>
                      <p>{item.internalNote}</p>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>

        <footer className="session-modal__foot">
          <button type="button" className="button button--outline" onClick={handleCopyExternal}>
            {copiedKey === 'external' ? '已複製對外共照建議 ✓' : '複製對外共照建議（不含藥名與劑量）'}
          </button>
          <button type="button" className="button button--outline" onClick={handleCopyChart}>
            {copiedKey === 'chart-only' ? '已複製回診病歷摘要 ✓' : '複製回診病歷摘要（僅供醫療端）'}
          </button>
          <button type="button" className="button button--outline" onClick={onOpenReport}>
            完整回診報表
          </button>
          <button type="button" className="button button--primary" onClick={onClose}>
            關閉
          </button>
        </footer>
      </div>
    </div>
  );
}
