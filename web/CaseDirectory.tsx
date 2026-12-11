import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaseSummary } from '../shared/access.js';
import type { WorkspaceProps } from './App';
import { AcceptCareInvite } from './CareTeam';
import { post, problemText, request, RequestError } from './client';
import { Icon } from './icon';
import { Sidebar } from './Sidebar';
import { Badge, SkeletonPage } from './ui';
import { riskLabels, type RiskLevel } from '../shared/risk.js';
import './case-risk.css';

const riskTone: Record<RiskLevel, 'red' | 'amber' | 'teal'> = { urgent: 'red', watch: 'amber', safe: 'teal' };

export function CaseDirectory({ account, demoSwitch, onSwitch, onSignOut, onUnauthorized, onOpen, accessNotice }: WorkspaceProps & {
  onOpen: (id: string) => void;
  accessNotice: string;
}) {
  const [cases, setCases] = useState<CaseSummary[]>();
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState(accessNotice);
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const main = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const result = await request<{ cases: CaseSummary[] }>('/api/cases');
      if (current !== sequence.current) return;
      setCases(result.cases);
      setLoadError('');
    } catch (problem) {
      if (current !== sequence.current) return;
      if (problem instanceof RequestError && problem.status === 401) return onUnauthorized();
      setCases(undefined);
      setLoadError(problemText(problem));
    }
  }, [onUnauthorized]);

  useEffect(() => {
    main.current?.focus();
    void refresh();
    const whenVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const interval = window.setInterval(whenVisible, 15_000);
    document.addEventListener('visibilitychange', whenVisible);
    window.addEventListener('focus', whenVisible);
    return () => {
      sequence.current += 1;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', whenVisible);
      window.removeEventListener('focus', whenVisible);
    };
  }, [refresh]);

  async function accept(code: string) {
    setNotice('');
    setActionError('');
    setBusy(true);
    try {
      await post('/api/relationships/accept', { code });
      await refresh();
      setNotice('已接受照護邀請。');
      return true;
    } catch (problem) {
      if (problem instanceof RequestError && problem.status === 401) onUnauthorized();
      else setActionError(problemText(problem));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await onSignOut();
    } catch (problem) {
      setActionError(problemText(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="suite" data-depth={account.role === 'medical' ? 'clinical' : 'work'}>
      <a className="skip-link" href="#workspace">跳至主要內容</a>
      <Sidebar account={account} page="cases" onCases={() => void refresh()} badges={{}} demoSwitch={demoSwitch}
        onSwitch={onSwitch} onSignOut={() => void signOut()} busy={busy} />
      <main id="workspace" className="suite-main" ref={main} tabIndex={-1}>
        <header className="suite-heading"><div><h1>服務個案</h1><p>選擇已授權的長輩查看照護紀錄，優先顯示需要留意的事件。</p></div></header>
        {notice && <p className="form-notice" role="status">{notice}</p>}
        {loadError ? <div className="card empty-state"><p role="alert">{loadError}</p>
          <button className="button button--outline" type="button" onClick={() => void refresh()}>重新載入</button></div>
          : !cases ? <SkeletonPage /> : cases.length === 0 ? (
            <section className="card empty-state"><h2>尚未授權</h2><p>有長輩的邀請碼時，請在下方輸入。</p></section>
          ) : (
            <>
              {/* 三種等級的個案數，讓人員先看到要優先處理的人 */}
              <ul className="case-risk-summary" aria-label="個案風險分布">
                {(['urgent', 'watch', 'safe'] as const).map((level) => (
                  <li key={level} className={`case-risk-summary__item case-risk-summary__item--${level}`}>
                    <span>{riskLabels[level]}</span><strong>{cases.filter(({ risk }) => risk === level).length}</strong>
                  </li>
                ))}
              </ul>
              <ul className="case-list" aria-label="已授權的長輩">
                {cases.map((person) => <li key={person.id}>
                  <button className={`card case-list__person case-list__person--${person.risk}${person.pendingHelp ? ' case-list__person--urgent' : ''}`}
                    type="button" onClick={() => onOpen(person.id)}>
                    <span className="team-avatar"><Icon name={person.pendingHelp ? 'help' : 'elder'} size={24} /></span>
                    <span>
                      <strong>{person.name}</strong><small>{person.age} 歲・{person.id}</small>
                      {person.risk && <span className="case-risk"><Badge tone={riskTone[person.risk]}>{riskLabels[person.risk]}</Badge>
                        <span className="case-risk__reason">{person.riskReasons?.[0]}</span></span>}
                    </span>
                    <span className="case-list__open" aria-live="polite">
                      {person.pendingHelp ? '求助待接手' : '查看個案'}<Icon name="arrow" size={17} />
                    </span>
                  </button>
                </li>)}
              </ul>
            </>
          )}
        <details className="case-list__invite team-invite"><summary>輸入照護邀請碼</summary>
          <AcceptCareInvite busy={busy} onAccept={accept} />
        </details>
        {actionError && <p className="form-error" role="alert">{actionError}</p>}
      </main>
    </div>
  );
}
