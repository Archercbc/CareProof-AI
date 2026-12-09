import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaseSummary } from '../shared/access.js';
import type { WorkspaceProps } from './App';
import { AcceptCareInvite } from './CareTeam';
import { post, problemText, request, RequestError } from './client';
import { Icon } from './icon';
import { Sidebar } from './Sidebar';
import { SkeletonPage } from './ui';

export function CaseDirectory({ account, demoSwitch, onSwitch, onSignOut, onOpen }: WorkspaceProps & {
  onOpen: (id: string) => void;
}) {
  const [cases, setCases] = useState<CaseSummary[]>();
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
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
      if (problem instanceof RequestError && problem.status === 401) return onSignOut();
      setCases(undefined);
      setLoadError(problemText(problem));
    }
  }, [onSignOut]);

  useEffect(() => {
    main.current?.focus();
    void refresh();
    const whenVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const interval = window.setInterval(whenVisible, 15_000);
    document.addEventListener('visibilitychange', whenVisible);
    window.addEventListener('focus', whenVisible);
    return () => {
      ++sequence.current;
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
      if (problem instanceof RequestError && problem.status === 401) onSignOut();
      else setActionError(problemText(problem));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await post('/api/auth/logout', {});
      onSignOut();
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
        <header className="suite-heading"><div><h1>服務個案</h1><p>選擇已授權的長輩，查看照護紀錄。</p></div></header>
        {loadError ? <div className="card empty-state"><p role="alert">{loadError}</p>
          <button className="button button--outline" type="button" onClick={() => void refresh()}>重新載入</button></div>
          : !cases ? <SkeletonPage /> : cases.length === 0 ? <p className="card empty-state">目前沒有可查看的個案。</p> : (
            <ul className="case-list" aria-label="已授權的長輩">
              {cases.map((person) => <li key={person.id}>
                <button className="card case-list__person" type="button" onClick={() => onOpen(person.id)}>
                  <span className="team-avatar"><Icon name="elder" size={24} /></span>
                  <span><strong>{person.name}</strong><small>{person.age} 歲・{person.id}</small></span>
                  <span className="case-list__open">查看個案<Icon name="arrow" size={17} /></span>
                </button>
              </li>)}
            </ul>
          )}
        <details className="case-list__invite team-invite"><summary>輸入照護邀請碼</summary>
          <AcceptCareInvite busy={busy} onAccept={accept} />
        </details>
        {actionError && <p className="form-error" role="alert">{actionError}</p>}
        {notice && <p className="form-notice" role="status">{notice}</p>}
      </main>
    </div>
  );
}
