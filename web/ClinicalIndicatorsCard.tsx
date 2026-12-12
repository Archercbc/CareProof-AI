import {
  CLINICAL_FOCUS_LABELS,
  type ClinicalFocusKey,
  type ClinicalIndicatorCard,
  type ClinicalIndicatorKey,
  type ClinicalIndicatorReport,
  type ClinicalMetricEvidence,
  type IndicatorStatus,
} from '../shared/clinical.js';
import { riskLabels } from '../shared/risk.js';
import { Badge, CardTitle } from './ui';

const INDICATOR_DIMENSION_KEYS: readonly ClinicalIndicatorKey[] = [
  'sarcopenia',
  'metabolic',
  'cardiac_resting_hr',
];

export type ClinicalIndicatorsCardProps = {
  report: ClinicalIndicatorReport;
  audience?: 'medical' | 'caregiver' | 'elder';
  mode?: 'full' | 'overview';
  selectedFocus?: ClinicalFocusKey[];
  onToggleFocus?: (key: ClinicalFocusKey) => void;
  onSelectSession?: (sessionId: string) => void;
  onAskAgent?: (card: ClinicalIndicatorCard) => void;
  medicationBadge?: {
    label: string;
    warn?: boolean;
    onClick: () => void;
  };
  compact?: boolean;
};

function statusTone(status: IndicatorStatus): 'teal' | 'amber' | 'neutral' | 'red' {
  if (status === 'improving') return 'teal';
  if (status === 'attention') return 'amber';
  if (status === 'stable') return 'teal';
  return 'neutral';
}

function riskTone(level: ClinicalIndicatorReport['overallRisk']['level']): 'red' | 'amber' | 'teal' {
  if (level === 'urgent') return 'red';
  if (level === 'watch') return 'amber';
  return 'teal';
}

function formatDelta(delta: number | null, unit: string): string {
  if (delta === null) return '—';
  const sign = delta > 0 ? '+' : '';
  return `${sign}${delta} ${unit}`;
}

export function formatMetricOverview(metric: ClinicalMetricEvidence): {
  primary: string;
  secondary: string | null;
} {
  const kind = metric.comparisonKind ?? 'baseline';
  if (kind === 'target') {
    if (metric.currentValue !== null) {
      const primary = metric.baselineValue !== null
        ? `實測 ${metric.currentValue} / 目標 ${metric.baselineValue} ${metric.unit}`
        : `${metric.currentValue} ${metric.unit}`;
      const secondary = metric.delta !== null
        ? (metric.delta >= 0
          ? `高於目標 +${metric.delta} ${metric.unit}`
          : `距目標 ${metric.delta} ${metric.unit}`)
        : null;
      return { primary, secondary };
    }
    return {
      primary: metric.id === 'metMinutes7d' ? '尚無近 7 日量測' : '尚無最新量測',
      secondary: metric.baselineValue !== null
        ? `${metric.referenceLabel ?? '目標'} ${metric.baselineValue} ${metric.unit}`
        : null,
    };
  }

  if (kind === 'ceiling') {
    if (metric.currentValue !== null) {
      const primary = metric.baselineValue !== null
        ? `峰值 ${metric.currentValue} / 上限 ${metric.baselineValue} ${metric.unit}`
        : `${metric.currentValue} ${metric.unit}`;
      const secondary = metric.delta !== null
        ? (metric.delta > 0
          ? `超過上限 +${metric.delta} ${metric.unit}`
          : `低於上限 ${Math.abs(metric.delta)} ${metric.unit}`)
        : null;
      return { primary, secondary };
    }
    return {
      primary: '尚無心率明細',
      secondary: metric.baselineValue !== null
        ? `${metric.referenceLabel ?? '上限'} ${metric.baselineValue} ${metric.unit}`
        : null,
    };
  }

  if (metric.baselineValue !== null && metric.currentValue !== null) {
    return {
      primary: `${metric.baselineValue} → ${metric.currentValue} ${metric.unit}`,
      secondary: metric.delta !== null ? formatDelta(metric.delta, metric.unit) : null,
    };
  }
  if (metric.currentValue !== null) {
    return {
      primary: `${metric.currentValue} ${metric.unit}`,
      secondary: null,
    };
  }
  return {
    primary: '尚無最新量測',
    secondary: metric.baselineValue !== null ? `前測 ${metric.baselineValue} ${metric.unit}` : null,
  };
}

export function formatClinicalMetricLine(metric: ClinicalMetricEvidence): string {
  const { primary, secondary } = formatMetricOverview(metric);
  if (metric.currentValue === null) {
    return `${metric.label} ${primary}（${secondary ? `${secondary}，` : ''}資料庫未補值）`;
  }
  return secondary
    ? `${metric.label} ${primary}（${secondary}）`
    : `${metric.label} ${primary}`;
}

function formatMetricBaselineCell(metric: ClinicalMetricEvidence): string {
  if (metric.baselineValue === null) return '—';
  const kind = metric.comparisonKind ?? 'baseline';
  if (kind === 'target') return `${metric.referenceLabel ?? '目標'} ${metric.baselineValue} ${metric.unit}`;
  if (kind === 'ceiling') return `${metric.referenceLabel ?? '上限'} ${metric.baselineValue} ${metric.unit}`;
  return `${metric.baselineValue} ${metric.unit}`;
}

function formatMetricCurrentCell(metric: ClinicalMetricEvidence): string {
  if (metric.currentValue === null) return '尚無量測';
  return `${metric.currentValue} ${metric.unit}`;
}

function renderEvidenceDetails(
  card: ClinicalIndicatorCard,
  onSelectSession?: (sessionId: string) => void,
) {
  return (
    <>
      <div className="table-wrap">
        <table className="sessions-table clinical-ind__table">
          <thead>
            <tr>
              <th>指標</th>
              <th>前測／基準</th>
              <th>最新／近期</th>
              <th>變化</th>
              <th>參考標準與來源</th>
            </tr>
          </thead>
          <tbody>
            {card.metrics.map((metric) => (
              <tr key={metric.id}>
                <th scope="row">{metric.label}</th>
                <td>{formatMetricBaselineCell(metric)}</td>
                <td><strong>{formatMetricCurrentCell(metric)}</strong></td>
                <td>{formatDelta(metric.delta, metric.unit)}</td>
                <td>
                  <small>{metric.referenceCutOff}</small>
                  <br />
                  <small className="muted">{metric.sourceLabel}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {card.dataGaps.length > 0 && (
        <div className="clinical-ind__gaps">
          <strong>缺測揭露（未補值）</strong>
          <ul>
            {card.dataGaps.map((gap, idx) => <li key={idx}>{gap}</li>)}
          </ul>
        </div>
      )}

      {card.medicationNote && (
        <p className="clinical-ind__med-note">{card.medicationNote}</p>
      )}

      {onSelectSession && card.relatedSessionIds.length > 0 && (
        <div className="clinical-ind__sessions">
          <small>關聯場次：</small>
          {card.relatedSessionIds.slice(0, 3).map((sid) => (
            <button key={sid} type="button" className="text-button" onClick={() => onSelectSession(sid)}>
              {sid}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function renderOverviewBody(
  card: ClinicalIndicatorCard,
  onSelectSession?: (sessionId: string) => void,
  onAskAgent?: (card: ClinicalIndicatorCard) => void,
) {
  const measuredMetrics = card.metrics.filter((m) => m.currentValue !== null || m.baselineValue !== null);
  const displayMetrics = (measuredMetrics.length > 0 ? measuredMetrics : card.metrics).slice(0, 3);

  return (
    <>
      <div className="clinical-ind__kpis" role="list" aria-label={`${card.title} 關鍵實測指標`}>
        {displayMetrics.map((metric) => {
          const { primary, secondary } = formatMetricOverview(metric);
          return (
            <div key={metric.id} className="clinical-ind__kpi" role="listitem">
              <span className="clinical-ind__kpi-label">{metric.label}</span>
              <strong className="clinical-ind__kpi-value">{primary}</strong>
              {secondary && (
                <span className="clinical-ind__kpi-delta">{secondary}</span>
              )}
            </div>
          );
        })}
      </div>

      {(card.dataGaps.length > 0 || card.medicationNote) && (
        <div className="clinical-ind__flags">
          {card.dataGaps.length > 0 && (
            <Badge tone="amber">缺測 {card.dataGaps.length} 項（未補值）</Badge>
          )}
          {card.medicationNote && (
            <Badge tone="neutral">含用藥交互註記</Badge>
          )}
        </div>
      )}

      <p className="clinical-ind__overview-life">
        <span className="clinical-ind__overview-life-tag">生活影響</span>
        {card.lifeBenefit.headline}
      </p>

      <div className="clinical-ind__overview-foot">
        <details className="clinical-ind__details">
          <summary>展開完整數據、參考切點與關聯場次（{card.metrics.length} 項）</summary>
          <div className="clinical-ind__details-body">
            <p className="clinical-ind__summary">{card.summary}</p>
            {renderEvidenceDetails(card, onSelectSession)}
          </div>
        </details>
        {onAskAgent && (
          <button
            type="button"
            className="clinical-toggle clinical-ind__ask-btn"
            onClick={() => onAskAgent(card)}
          >
            由 AI Agent 協助解讀與共照建議
          </button>
        )}
      </div>
    </>
  );
}

function renderCardBody(
  card: ClinicalIndicatorCard,
  audience: 'medical' | 'caregiver' | 'elder',
  mode: 'full' | 'overview',
  compact: boolean,
  onSelectSession?: (sessionId: string) => void,
  onAskAgent?: (card: ClinicalIndicatorCard) => void,
) {
  if (audience !== 'medical') {
    return (
      <div className="clinical-ind__life">
        <p className="clinical-ind__life-headline">{card.lifeBenefit.headline}</p>
        {!compact && (
          <ul className="clinical-ind__list">
            {card.lifeBenefit.activities.map((activity, idx) => (
              <li key={idx}>{activity}</li>
            ))}
          </ul>
        )}
        <p className="clinical-ind__tip">
          {audience === 'elder' ? card.lifeBenefit.encouragementPrompt : card.lifeBenefit.caregiverWatchTip}
        </p>
      </div>
    );
  }

  if (mode === 'overview') {
    return renderOverviewBody(card, onSelectSession, onAskAgent);
  }

  return (
    <>
      <p className="clinical-ind__summary">{card.summary}</p>
      {!compact && (
        <>
          {renderEvidenceDetails(card, onSelectSession)}

          <div className="clinical-ind__life">
            <strong>生活功能幫助</strong>
            <p className="clinical-ind__life-headline">{card.lifeBenefit.headline}</p>
            <ul className="clinical-ind__list">
              {card.lifeBenefit.activities.map((activity, idx) => (
                <li key={idx}>{activity}</li>
              ))}
            </ul>
            <p className="clinical-ind__tip"><small>居服觀察建議：{card.lifeBenefit.caregiverWatchTip}</small></p>
          </div>
        </>
      )}
    </>
  );
}

export function ClinicalIndicatorsCard({
  report,
  audience = 'medical',
  mode = 'full',
  selectedFocus,
  onToggleFocus,
  onSelectSession,
  onAskAgent,
  medicationBadge,
  compact = false,
}: ClinicalIndicatorsCardProps) {
  const isOverview = audience === 'medical' && mode === 'overview';
  const focusKeys: readonly ClinicalFocusKey[] = isOverview
    ? INDICATOR_DIMENSION_KEYS
    : (['sarcopenia', 'metabolic', 'cardiac_resting_hr', 'medications'] as ClinicalFocusKey[]);

  return (
    <section
      className={`card clinical-ind ${compact ? 'clinical-ind--compact' : ''} ${isOverview ? 'clinical-ind--overview' : ''}`}
      aria-label={isOverview ? '臨床指標總覽' : '臨床指標報告與生活幫助'}
    >
      <div className="section-header">
        <CardTitle
          title={
            audience !== 'medical'
              ? '健康進步與生活幫助'
              : isOverview
                ? '臨床指標總覽'
                : '臨床指標與生活幫助'
          }
          detail={
            audience !== 'medical'
              ? '規律活動對日常生活的幫助'
              : isOverview
                ? `截止 ${report.evaluatedThrough ?? '尚無'}・客觀數據看板（跨項解讀與共照溝通建議請見右側醫療 AI Agent）`
                : `截止 ${report.evaluatedThrough ?? '尚無'}`
          }
          icon="heart"
        />
        <div className="clinical-ind__head-badges">
          {medicationBadge && (
            <button
              type="button"
              className={medicationBadge.warn ? 'clinical-ind__med-pill clinical-ind__med-pill--warn' : 'clinical-ind__med-pill'}
              onClick={medicationBadge.onClick}
              title="前往用藥關聯頁面檢視完整清冊與交叉提醒"
            >
              <span>{medicationBadge.label}</span>
              <span aria-hidden="true">↗</span>
            </button>
          )}
          <Badge tone={riskTone(report.overallRisk.level)}>
            {report.overallRiskWindowLabel}：{riskLabels[report.overallRisk.level]}
          </Badge>
        </div>
      </div>

      {onToggleFocus && selectedFocus && (
        <div className="clinical-focus-bar" role="group" aria-label="臨床指標焦點篩選">
          <span className="clinical-focus-bar__label">{isOverview ? '顯示維度：' : '焦點維度：'}</span>
          {focusKeys.map((key) => {
            const active = selectedFocus.includes(key);
            return (
              <button
                key={key}
                type="button"
                className={active ? 'clinical-chip clinical-chip--active' : 'clinical-chip'}
                aria-pressed={active}
                onClick={() => onToggleFocus(key)}
              >
                {CLINICAL_FOCUS_LABELS[key]}
              </button>
            );
          })}
        </div>
      )}

      {report.cards.length === 0 ? (
        <p className="muted clinical-ind__empty">
          未選取指標維度，可於上方勾選肌少症、代謝或休息心率。
        </p>
      ) : (
        <div className={`clinical-ind__grid ${compact ? 'clinical-ind__grid--compact' : ''} ${isOverview ? 'clinical-ind__grid--overview' : ''}`}>
          {report.cards.map((card) => (
            <article key={card.key} className={`clinical-ind__card clinical-ind__card--${card.status}`}>
              <header className="clinical-ind__card-head">
                <div>
                  <h4>{card.title}</h4>
                  {audience === 'medical' && (
                    <small className="muted">{card.clinicalDomain}・{card.windowLabel}</small>
                  )}
                </div>
                <Badge tone={statusTone(card.status)}>{card.statusLabel}</Badge>
              </header>
              {renderCardBody(card, audience, mode, compact, onSelectSession, onAskAgent)}
            </article>
          ))}
        </div>
      )}

      <p className="clinical-ind__disclaimer"><small>{report.disclaimer}</small></p>
    </section>
  );
}
