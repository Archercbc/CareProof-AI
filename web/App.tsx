import { useCallback, useEffect, useRef, useState } from 'react';
import type { Account, AuthSession, AuthorizedSnapshot, RelationshipView } from '../shared/access.js';
import type { ActionRequest, Role, SessionDraft, VerifyMode, VerifyResult } from '../shared/demo.js';
import { Assistant } from './Assistant';
import { casePath, RequestError, post, problemText, request } from './client';
import { CaseDirectory } from './CaseDirectory';
import { CareTeam } from './CareTeam';
import { CoachBaseline, CoachSessions, CoachTrends } from './CoachPages';
import { Icon } from './icon';
import { findPage, rolePages, type PageId } from './pages';
import { ElderBody, ElderHistory, ElderToday, FamilyOverview, FamilyWeekly } from './ReportViews';
import { AgentLog, DataFlow } from './ShowcasePages';
import { Sidebar } from './Sidebar';
import { SignIn, Wordmark } from './SignIn';
import { roles, Seal, SkeletonPage } from './ui';
import { CareQueue, CareSafety, CareService, MedicalClinical, MedicalLedger } from './WorkflowViews';

type CaseState = 'loading' | 'ready' | 'unlinked' | 'failed';
const curtainMinimum = 900;

export function App() {
  const [account, setAccount] = useState<Account | null>();
  const [error, setError] = useState('');
  const [demoSwitch, setDemoSwitch] = useState(false);
  const [curtain, setCurtain] = useState<{ role: Role; leaving: boolean } | null>(null);
  const clearAccount = useCallback(() => setAccount(null), []);

  const loadAccount = useCallback(async () => {
    setError('');
    try {
      const [session, mode] = await Promise.all([
        request<AuthSession>('/api/auth/session'),
        request<{ enabled: boolean }>('/api/auth/demo-switch').catch(() => ({ enabled: false })),
      ]);
      setDemoSwitch(mode.enabled);
      setAccount(session.account);
    } catch (problem) {
      setError(problemText(problem));
    }
  }, []);

  useEffect(() => { void loadAccount(); }, [loadAccount]);

  // 切換角色：先拉下暖簾，再換帳號，至少停留一段時間讓轉場完整
  async function switchRole(role: Role) {
    setCurtain({ role, leaving: false });
    const started = performance.now();
    try {
      const { account: next } = await post<AuthSession>('/api/auth/demo-switch', { role });
      const wait = curtainMinimum - (performance.now() - started);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      setAccount(next);
    } catch (problem) {
      setError(problemText(problem));
    } finally {
      // 先播放收起動畫，再移除暖簾
      setCurtain({ role, leaving: true });
      setTimeout(() => setCurtain(null), 420);
    }
  }

  if (account === undefined) return (
    <main className="startup">
      <div className="startup__mark"><Wordmark /></div>
      {error
        ? <><p role="alert">{error}</p><button className="button button--outline" type="button" onClick={() => void loadAccount()}>重新載入</button></>
        : <p className="startup__status" role="status"><span className="dots" aria-hidden="true"><i /><i /><i /></span>正在開啟 CareProof</p>}
    </main>
  );

  return (
    <>
      {account === null
        ? <SignIn onSignIn={setAccount} />
        : <AccountWorkspace key={account.id} account={account} demoSwitch={demoSwitch} onSwitch={(role) => void switchRole(role)} onSignOut={clearAccount} />}
      {curtain && <Curtain role={curtain.role} leaving={curtain.leaving} />}
      {error && account !== undefined && <div className="toast" role="alert">{error}<button type="button" className="icon-button" aria-label="關閉" onClick={() => setError('')}><Icon name="close" size={16} /></button></div>}
    </>
  );
}

// 暖簾轉場：兩片布由上垂下，中央顯示角色印章
function Curtain({ role, leaving }: { role: Role; leaving: boolean }) {
  const entry = roles.find((item) => item.value === role)!;
  return (
    <div className={`curtain${leaving ? ' curtain--leaving' : ''}`} role="status" aria-label={`切換為${entry.label}`}>
      <span className="curtain__panel curtain__panel--left" />
      <span className="curtain__panel curtain__panel--right" />
      <div className="curtain__label">
        <Seal role={role} size="lg" />
        <strong>{entry.label}</strong>
        <small>{entry.view}</small>
      </div>
    </div>
  );
}

export type WorkspaceProps = {
  account: Account;
  demoSwitch: boolean;
  onSwitch: (role: Role) => void;
  onSignOut: () => void;
};

function AccountWorkspace(props: WorkspaceProps) {
  const [caseId, setCaseId] = useState<string>();
  const professional = props.account.role === 'care' || props.account.role === 'coach' || props.account.role === 'medical';
  const showCases = useCallback(() => setCaseId(undefined), []);
  if (professional && !caseId) return <CaseDirectory {...props} onOpen={setCaseId} />;
  return <CaseWorkspace key={caseId} {...props} caseId={caseId} onCases={professional ? showCases : undefined} />;
}

function CaseWorkspace({ account, demoSwitch, onSwitch, onSignOut, caseId, onCases }: WorkspaceProps & {
  caseId?: string;
  onCases?: () => void;
}) {
  const { role } = account;
  const friendly = role === 'elder' || role === 'family';
  const [page, setPage] = useState<PageId>(rolePages[role][0].id);
  const [caseState, setCaseState] = useState<CaseState>('loading');
  const [snapshot, setSnapshot] = useState<AuthorizedSnapshot>();
  const [team, setTeam] = useState<RelationshipView>();
  const [chatOpen, setChatOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const mutationInProgress = useRef(false);
  const workspace = useRef<HTMLElement>(null);

  const handleAccessError = useCallback((problem: unknown) => {
    if (!(problem instanceof RequestError)) return false;
    if (problem.status === 401) {
      onSignOut();
      return true;
    }
    if (problem.status === 403) {
      if (onCases) {
        onCases();
        return true;
      }
      setSnapshot(undefined);
      setChatOpen(false);
      setCaseState('unlinked');
      return true;
    }
    return false;
  }, [onSignOut, onCases]);

  const loadWorkspace = useCallback(async () => {
    if (mutationInProgress.current) return;
    const turn = ++sequence.current;
    const [data, relationships] = await Promise.allSettled([
      request<AuthorizedSnapshot>(casePath('/api/demo', caseId)),
      request<RelationshipView>(casePath('/api/relationships', caseId)),
    ]);
    if (turn !== sequence.current) return;
    setTeam(relationships.status === 'fulfilled' ? relationships.value : undefined);
    if (data.status === 'fulfilled') {
      setSnapshot(data.value);
      setCaseState('ready');
      setError(relationships.status === 'rejected' ? problemText(relationships.reason) : '');
    } else if (!handleAccessError(data.reason)) {
      setCaseState('failed');
      setError(problemText(data.reason));
    }
  }, [handleAccessError, caseId]);

  useEffect(() => {
    if (caseId) workspace.current?.focus();
  }, [caseId]);

  useEffect(() => {
    void loadWorkspace();
    const refreshOnReturn = () => { if (document.visibilityState === 'visible') void loadWorkspace(); };
    const interval = window.setInterval(refreshOnReturn, 15_000);
    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      ++sequence.current;
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [loadWorkspace]);

  async function perform<T>(operation: () => Promise<T>) {
    if (mutationInProgress.current) return undefined;
    mutationInProgress.current = true;
    ++sequence.current;
    setBusy(true);
    setError('');
    try {
      return await operation();
    } catch (problem) {
      if (!(problem instanceof RequestError && problem.status === 401 && handleAccessError(problem))) {
        setError(problemText(problem));
        if (problem instanceof RequestError && problem.status === 403) {
          mutationInProgress.current = false;
          void loadWorkspace();
        }
      }
    } finally {
      setBusy(false);
      mutationInProgress.current = false;
    }
  }

  async function runAction(input: ActionRequest) {
    const result = await perform(() => post<AuthorizedSnapshot>(casePath('/api/actions', caseId), input));
    if (result) setSnapshot(result);
  }

  async function logSessions(entries: SessionDraft[]) {
    const result = await perform(() => post<AuthorizedSnapshot>(casePath('/api/sessions', caseId), { entries }));
    if (result) setSnapshot(result);
    return Boolean(result);
  }

  function verify(versionId: string, mode: VerifyMode) {
    return perform(() => post<VerifyResult>(casePath('/api/verify', caseId), { role, versionId, mode }));
  }

  async function review(versionId: string, note: string) {
    const result = await perform(() => post<AuthorizedSnapshot>(casePath('/api/reviews', caseId), { versionId, note }));
    if (result) setSnapshot(result);
    return Boolean(result);
  }

  async function signOut() {
    const result = await perform(() => post<AuthSession>('/api/auth/logout', {}));
    if (result) onSignOut();
  }

  function move(next: PageId) {
    setPage(next);
    setError('');
    void loadWorkspace();
    window.scrollTo({ top: 0 });
    workspace.current?.focus({ preventScroll: true });
  }

  const session = snapshot?.sessions.find((item) => item.id === snapshot.scenarioSessionId);
  const entry = findPage(page);
  // 這些頁面自帶主視覺或標題，不另外顯示頁首
  const heroPage = page === 'elder-today' || page === 'family-overview' || page === 'team';
  const actionable = (snapshot?.task && snapshot.task.status !== 'closed' ? 1 : 0) + (snapshot?.help?.status === 'notified' ? 1 : 0);
  const badges = role === 'care' ? { 'care-queue': actionable, 'care-safety': snapshot?.help?.status === 'notified' ? 1 : 0 } : {};

  function renderPage() {
    if (!snapshot) return null;
    switch (page) {
      case 'elder-today': return session && <ElderToday snapshot={snapshot} session={session} runAction={runAction} busy={busy} />;
      case 'elder-history': return <ElderHistory snapshot={snapshot} />;
      case 'elder-body': return <ElderBody snapshot={snapshot} />;
      case 'family-overview': return <FamilyOverview snapshot={snapshot} session={session} notifications={team?.links.some((link) => link.status === 'active' && link.notifications) ?? false} onOpenTeam={() => move('team')} />;
      case 'family-weekly': return <FamilyWeekly snapshot={snapshot} />;
      case 'care-queue': return <CareQueue snapshot={snapshot} runAction={runAction} busy={busy} />;
      case 'care-safety': return <CareSafety snapshot={snapshot} runAction={runAction} busy={busy} />;
      case 'care-service': return <CareService snapshot={snapshot} busy={busy} onLog={logSessions} />;
      case 'coach-sessions': return <CoachSessions snapshot={snapshot} />;
      case 'coach-trends': return <CoachTrends snapshot={snapshot} />;
      case 'coach-baseline': return <CoachBaseline snapshot={snapshot} />;
      case 'medical-clinical': return session && <MedicalClinical snapshot={snapshot} />;
      case 'medical-ledger': return session && <MedicalLedger snapshot={snapshot} session={session} verify={verify} busy={busy} review={review} />;
      case 'flow': return <DataFlow snapshot={snapshot} />;
      case 'agents': return <AgentLog snapshot={snapshot} />;
      default: return null;
    }
  }

  return (
    <div className="suite" data-depth={friendly ? 'daily' : role === 'medical' ? 'clinical' : 'work'}>
      <a className="skip-link" href="#workspace">跳至主要內容</a>
      <Sidebar
        account={account}
        page={page}
        onSelect={move}
        onCases={onCases}
        caseLabel={snapshot ? { name: snapshot.person.name, detail: `${snapshot.person.age} 歲・${snapshot.person.id}` } : undefined}
        badges={badges}
        demoSwitch={demoSwitch}
        onSwitch={onSwitch}
        onSignOut={() => void signOut()}
        busy={busy}
      />
      <main id="workspace" className="suite-main" ref={workspace} tabIndex={-1}>
        {error && <div className="callout callout--error" role="alert"><Icon name="alert" size={19} /><p>{error}</p></div>}
        <div key={page} className="page-enter">
          {!heroPage && (
            <header className="page-head">
              <div>
                <p className="eyebrow">{account.organization || 'CareProof 照護'}</p>
                <h1>{entry.title}</h1>
                <p className="page-head__lead">{entry.lead}</p>
              </div>
              {snapshot && !friendly && (
                <div className="case-tag"><span className="team-avatar"><Icon name="elder" size={20} /></span><span><strong>{snapshot.person.name}</strong><small>{snapshot.person.age} 歲・{snapshot.person.condition}</small></span></div>
              )}
            </header>
          )}
          {page === 'team' && team && <CareTeam account={account} view={team} subjectName={snapshot?.person.name} caseId={caseId} onUpdate={(next) => { setTeam(next); void loadWorkspace(); }} onBack={() => move(rolePages[role][0].id)} />}
          {page === 'team' && !team && <section className="card empty-state"><p role="status">尚未載入照護關係。</p><button className="button button--outline" type="button" onClick={() => void loadWorkspace()}>重新載入</button></section>}
          {page !== 'team' && caseState === 'unlinked' && (
            <section className="card access-welcome">
              <span className="section-mark"><Icon name="shield" size={28} /></span>
              <h2>等待個案授權</h2>
              <p>長輩同意分享後，您可以查閱這位個案授權給您的紀錄。已有邀請碼時，請到照護團隊輸入。</p>
              <button className="button button--primary" type="button" onClick={() => move('team')}>輸入邀請碼<Icon name="arrow" size={18} /></button>
            </section>
          )}
          {page !== 'team' && caseState === 'loading' && <SkeletonPage />}
          {page !== 'team' && caseState === 'failed' && (
            <div className="card empty-state"><p role="status">目前無法載入照護紀錄。</p><button className="button button--outline" type="button" onClick={() => void loadWorkspace()}>重新載入</button></div>
          )}
          {page !== 'team' && caseState === 'ready' && renderPage()}
        </div>
      </main>
      {friendly && caseState === 'ready' && <Assistant open={chatOpen} setOpen={setChatOpen} onAccessLost={handleAccessError} />}
    </div>
  );
}
