import { useCallback, useEffect, useRef, useState } from 'react';
import type { Account, AuthSession, AuthorizedSnapshot, RelationshipView } from '../shared/access.js';
import type { ActionRequest, Role, SessionDraft, VerifyMode, VerifyResult } from '../shared/demo.js';
import { AgentFocus } from './AgentFocus';
import { Assistant } from './Assistant';
import { casePath, RequestError, onSessionRejected, post, problemText, request } from './client';
import { CaseDirectory } from './CaseDirectory';
import { CareTeam } from './CareTeam';
import { ElderReminders, FamilyReminders } from './ElderReminders';
import { ExerciseEncouragement, ExerciseEncouragementAlert, ExerciseEncouragementInbox } from './ExerciseEncouragement';
import { CoachBaseline, CoachSessions, CoachTrends } from './CoachPages';
import { Icon } from './icon';
import { CoachAgentPage } from './CoachAgentPage';
import { FamilyAgentPage } from './FamilyAgentPage';
import { MedicalReport } from './MedicalReport';
import { findPage, homePage, rolePages, type PageId } from './pages';
import { StaffAgentPage } from './StaffAgentPage';
import { ElderBody, ElderHistory, ElderToday, FamilyOverview, FamilyWeekly } from './ReportViews';
import { latestFirst } from './sessionAnalytics';
import { AgentLog, DataFlow } from './ShowcasePages';
import { Sidebar } from './Sidebar';
import { SignIn, Wordmark, signInAccount } from './SignIn';
import { demoPasswords } from './demoAccounts';
import { accessToken, requireSupabase, signOutLocal } from './supabase';
import { roles, Seal, SkeletonPage } from './ui';
import { CareQueue, CareSafety, CareService, MedicalClinical, MedicalLedger, MedicalMedications } from './WorkflowViews';

type CaseState = 'loading' | 'ready' | 'unlinked' | 'failed';
const curtainMinimum = 900;
const expiredText = '登入已失效，請重新登入。';

export function App() {
  const [account, setAccount] = useState<Account | null>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [demoSwitch, setDemoSwitch] = useState(false);
  const [curtain, setCurtain] = useState<{ role: Role; leaving: boolean } | null>(null);
  // 登出或切換角色進行中：這段期間舊帳號請求的 401 不算「目前的登入失效」
  const transition = useRef(false);

  const loadAccount = useCallback(async () => {
    setError('');
    try {
      const { data } = await requireSupabase().auth.getSession();
      const [session, mode] = await Promise.all([
        data.session ? request<AuthSession>('/api/auth/session') : { account: null },
        request<{ enabled: boolean }>('/api/auth/demo-switch').catch(() => ({ enabled: false })),
      ]);
      setDemoSwitch(mode.enabled);
      // Supabase 有 session、後端卻說沒有這個帳號：登出並回登入頁，不卡在載入畫面
      if (data.session && !session.account) {
        await signOutLocal();
        setNotice(expiredText);
      }
      setAccount(session.account);
    } catch (problem) {
      setError(problemText(problem));
    }
  }, []);

  // failedToken 是被後端拒絕的 token（沒帶 token 時是 null）；只有它還是目前的 session 才算登入失效
  const expireSession = useCallback(async (failedToken: string | null) => {
    if (transition.current || await accessToken() !== failedToken || transition.current) return;
    const done = signOutLocal();
    setNotice(expiredText);
    setAccount(null);
    await done;
  }, []);

  const unauthorized = useCallback(() => { void expireSession(null); }, [expireSession]);

  useEffect(() => onSessionRejected((token) => { void expireSession(token); }), [expireSession]);

  useEffect(() => { void loadAccount(); }, [loadAccount]);

  function enter(next: Account) {
    setNotice('');
    setAccount(next);
  }

  async function signOut() {
    if (transition.current) return;
    transition.current = true;
    try {
      await signOutLocal();
      setNotice('');
      setAccount(null);
    } finally {
      transition.current = false;
    }
  }

  // 切換角色：先拉下暖簾，登出目前帳號、用目標角色的展示帳號登入，至少停留一段時間讓轉場完整
  async function switchRole(role: Role) {
    if (transition.current) return;
    transition.current = true;
    setCurtain({ role, leaving: false });
    const started = performance.now();
    // 舊工作台在第一個 await 之前就卸載（暖簾底下是啟動畫面）：登出進行中與新帳號就緒前，它的輪詢與 focus 事件都不會再送出請求
    setAccount(undefined);
    try {
      await signOutLocal();
      const next = await signInAccount(role, demoPasswords[role]);
      const wait = curtainMinimum - (performance.now() - started);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      enter(next);
    } catch (problem) {
      // 目前帳號已登出，換不成功就回登入頁
      setNotice(problemText(problem));
      setAccount(null);
    } finally {
      transition.current = false;
      // 先播放收起動畫，再移除暖簾
      setCurtain({ role, leaving: true });
      setTimeout(() => setCurtain(null), 420);
    }
  }

  // 暖簾與提示在三種畫面共用的外層：切換角色中途畫面換成啟動畫面時，暖簾仍是同一個實例，不會被卸載重掛
  const screen = account === undefined ? (
    <main className="startup">
      <div className="startup__mark"><Wordmark /></div>
      {error
        ? <><p role="alert">{error}</p><button className="button button--outline" type="button" onClick={() => void loadAccount()}>重新載入</button></>
        : <p className="startup__status" role="status"><span className="dots" aria-hidden="true"><i /><i /><i /></span>正在開啟 CareProof</p>}
    </main>
  ) : account === null
    ? <SignIn onSignIn={enter} notice={notice} />
    : <AccountWorkspace key={account.id} account={account} demoSwitch={demoSwitch} onSwitch={(role) => void switchRole(role)} onSignOut={signOut} onUnauthorized={unauthorized} />;

  return (
    <>
      {screen}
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
  onSignOut: () => Promise<void>;
  onUnauthorized: () => void;
};

function AccountWorkspace(props: WorkspaceProps) {
  const [caseId, setCaseId] = useState<string>();
  const [accessNotice, setAccessNotice] = useState('');
  const professional = props.account.role === 'care' || props.account.role === 'coach' || props.account.role === 'medical';
  const showCases = useCallback((notice = '') => {
    setAccessNotice(notice);
    setCaseId(undefined);
  }, []);
  if (professional && !caseId) return <CaseDirectory {...props} onOpen={setCaseId} accessNotice={accessNotice} />;
  return <CaseWorkspace key={caseId} {...props} caseId={caseId} onCases={professional ? showCases : undefined} />;
}

function CaseWorkspace({ account, demoSwitch, onSwitch, onSignOut, onUnauthorized, caseId, onCases }: WorkspaceProps & {
  caseId?: string;
  onCases?: (notice?: string) => void;
}) {
  const { role } = account;
  const friendly = role === 'elder' || role === 'family';
  const [page, setPage] = useState<PageId>(homePage[role]);
  const [caseState, setCaseState] = useState<CaseState>('loading');
  const [snapshot, setSnapshot] = useState<AuthorizedSnapshot>();
  // null 表示明確拒絕，undefined 表示尚未取得或暫時無法確認。
  const [team, setTeam] = useState<RelationshipView | null>();
  const [pickedSessionId, setPickedSessionId] = useState<string>();
  const [reviewDraft, setReviewDraft] = useState('');
  const [openReport, setOpenReport] = useState(false);
  const [sectionToOpen, setSectionToOpen] = useState<'care-handoff-report'>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const mounted = useRef(false);
  const mutationInProgress = useRef(false);
  const workspace = useRef<HTMLElement>(null);

  useEffect(() => {
    if (role !== 'elder') return;
    function openNotification() {
      if (location.hash !== '#reminders') return;
      history.replaceState(history.state, '', location.pathname + location.search);
      setPage('elder-reminders');
      window.scrollTo({ top: 0 });
      workspace.current?.focus({ preventScroll: true });
    }
    openNotification();
    window.addEventListener('hashchange', openNotification);
    return () => window.removeEventListener('hashchange', openNotification);
  }, [role]);

  const handleAccessError = useCallback((problem: unknown) => {
    if (!(problem instanceof RequestError)) return false;
    if (problem.status === 401) {
      // 有帶 token 的 401 由 client 通知 App 處理；這裡處理沒帶 token（登入狀態已不在）的情況
      onUnauthorized();
      return true;
    }
    if (problem.status === 403) {
      if (onCases) {
        onCases(problem.message);
        return true;
      }
      setSnapshot(undefined);
      setCaseState('unlinked');
      return true;
    }
    return false;
  }, [onUnauthorized, onCases]);

  const closeReportPrompt = useCallback(() => setOpenReport(false), []);
  const loadWorkspace = useCallback(async () => {
    if (mutationInProgress.current) return;
    const turn = ++sequence.current;
    // 同案的任何一輪讀取被拒都要立即退出。切案後，舊工作區的回應才可以忽略。
    function checkAccess(problem: unknown): never {
      if (caseId && mounted.current && handleAccessError(problem)) ++sequence.current;
      throw problem;
    }
    // 關係查詢一有結果就更新權限，避免個案資料讀取較慢時仍能編輯。
    async function loadTeam() {
      try {
        const view = await request<RelationshipView>(casePath('/api/relationships', caseId));
        if (turn === sequence.current) setTeam(view);
      } catch (problem) {
        if (turn === sequence.current) {
          setTeam(problem instanceof RequestError && [401, 403].includes(problem.status) ? null : undefined);
        }
        checkAccess(problem);
      }
    }
    const [data, relationships] = await Promise.allSettled([
      request<AuthorizedSnapshot>(casePath('/api/demo', caseId)).catch(checkAccess),
      loadTeam(),
    ]);
    if (turn !== sequence.current) return;
    if (data.status === 'fulfilled') {
      setSnapshot(data.value);
      setCaseState('ready');
      setError(relationships.status === 'rejected' ? problemText(relationships.reason) : '');
    } else if (!handleAccessError(data.reason)) {
      setCaseState('failed');
      setError(problemText(data.reason));
    }
  }, [handleAccessError, caseId]);

  const refreshExerciseAccess = useCallback(() => {
    if (mounted.current) void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (caseId) workspace.current?.focus();
  }, [caseId]);

  useEffect(() => {
    mounted.current = true;
    void loadWorkspace();
    const refreshOnReturn = () => { if (document.visibilityState === 'visible') void loadWorkspace(); };
    const interval = window.setInterval(refreshOnReturn, 15_000);
    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      mounted.current = false;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- 卸載時要對「當下」的 sequence 加一，讓還在飛的載入結果被丟棄；先存變數就拿不到最新值
      ++sequence.current;
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [loadWorkspace]);

  async function perform<T>(operation: () => Promise<T>) {
    if (mutationInProgress.current) return undefined;
    mutationInProgress.current = true;
    const turn = ++sequence.current;
    setBusy(true);
    setError('');
    try {
      const result = await operation();
      return turn === sequence.current ? result : undefined;
    } catch (problem) {
      // 切換個案會卸載舊工作區，舊操作不得重新查詢或關閉目前的個案。
      if (turn !== sequence.current) return undefined;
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
    return Boolean(result);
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
    await onSignOut();
  }

  function move(next: PageId, section?: 'care-handoff-report') {
    if (page === 'medical-ledger' && next !== 'medical-ledger') {
      setReviewDraft('');
    }
    setPage(next);
    setSectionToOpen(section);
    setError('');
    void loadWorkspace();
    window.scrollTo({ top: 0 });
    workspace.current?.focus({ preventScroll: true });
  }

  const session = snapshot?.sessions.find((item) => item.id === snapshot.scenarioSessionId);
  const keepFamilyEditor = page === 'family-reminders' && caseState === 'failed' && !!snapshot;
  const mayManage = team !== null && team?.links.some((link) => link.status === 'active' && link.scopes.includes('reminder-manage'));
  const currentLink = team?.links.find((link) => link.status === 'active' && link.account.id === account.id);
  const exerciseAccess = currentLink && currentLink.scopes.includes('exercise-summary') ? currentLink : undefined;
  const exerciseAccessKey = exerciseAccess && `${exerciseAccess.id}:${exerciseAccess.scopes.join(',')}`;
  const versionSession = snapshot?.sessions.find((item) => item.id === snapshot.versionSessionId);
  const latestSession = snapshot?.sessions.length ? latestFirst(snapshot.sessions)[0] : undefined;
  const hasVersionAlert = Boolean(
    versionSession && (
      versionSession.stoppedEarly ||
      versionSession.gap ||
      snapshot?.alerts.some((alert) => alert.sessionId === versionSession.id)
    ),
  );
  const defaultMedicalSession = hasVersionAlert ? versionSession : (latestSession ?? versionSession ?? session);
  const medicalSession = (pickedSessionId && snapshot?.sessions.find((item) => item.id === pickedSessionId))
    || defaultMedicalSession;
  const ledgerSession = versionSession ?? medicalSession ?? null;
  const entry = findPage(page);
  // 這些頁面自帶主視覺或標題，不另外顯示頁首
  const heroPage = page === 'elder-today' || page === 'elder-reminders' || page === 'family-overview'
    || page === 'family-reminders' || page === 'team';
  const actionable = (snapshot?.task && snapshot.task.status !== 'closed' ? 1 : 0) + (snapshot?.help?.status === 'notified' ? 1 : 0);
  const badges = role === 'care' ? { 'care-queue': actionable, 'care-safety': snapshot?.help?.status === 'notified' ? 1 : 0 } : {};
  const agentId = rolePages[role][0].id;
  const readKey = `careproof-agent-read:${role}:${caseId ?? account.id}`;
  const [agentRead, setAgentRead] = useState(() => sessionStorage.getItem(readKey) === '1');
  // 點開 Agent 頁就算讀過，側邊欄的驚嘆號消失
  useEffect(() => {
    if (role === 'family' || page !== agentId || agentRead) return;
    sessionStorage.setItem(readKey, '1');
    setAgentRead(true);
  }, [role, page, agentId, agentRead, readKey]);

  useEffect(() => {
    if (!sectionToOpen || caseState !== 'ready') return;
    const section = document.getElementById(sectionToOpen);
    section?.scrollIntoView({ block: 'start' });
    section?.focus({ preventScroll: true });
  }, [caseState, page, sectionToOpen]);

  const agentFocus = caseState === 'ready' && snapshot && page === agentId && role !== 'medical'
    ? <AgentFocus role={role} snapshot={snapshot} caseId={caseId} onNavigate={move} onAccessLost={handleAccessError} />
    : null;

  function renderPage() {
    if (!snapshot) return null;
    switch (page) {
      case 'elder-today': return session && <ElderToday snapshot={snapshot} session={session} runAction={runAction} busy={busy} openReport={openReport} onOpened={closeReportPrompt} onOpenBasis={() => move('agents')} />;
      case 'elder-history': return <ElderHistory snapshot={snapshot} />;
      case 'elder-body': return <ElderBody snapshot={snapshot} />;
      case 'family-overview': return <FamilyOverview snapshot={snapshot} notifications={team?.links.some((link) => link.status === 'active' && link.notifications)} onOpenTeam={() => move('team')} />;
      case 'family-weekly': return <FamilyWeekly snapshot={snapshot} />;
      case 'family-agent': return <FamilyAgentPage snapshot={snapshot} preferences={agentFocus} />;
      case 'family-reminders': return <FamilyReminders personName={snapshot.person.name}
        allowed={keepFamilyEditor && mayManage !== false ? undefined : mayManage}
        onRetry={() => void loadWorkspace()} />;
      case 'care-agent': return <StaffAgentPage snapshot={snapshot} caseId={caseId} onAccessLost={handleAccessError} onOpenQueue={() => move('care-queue')} />;
      case 'care-queue': return <CareQueue snapshot={snapshot} runAction={runAction} busy={busy} onOpenHandoff={() => move('care-agent', 'care-handoff-report')} />;
      case 'care-safety': return <CareSafety snapshot={snapshot} runAction={runAction} busy={busy} />;
      case 'care-service': return <CareService snapshot={snapshot} busy={busy} onLog={logSessions} />;
      case 'coach-sessions': return <CoachSessions snapshot={snapshot} />;
      case 'coach-trends': return <CoachTrends snapshot={snapshot} />;
      case 'coach-baseline': return <CoachBaseline snapshot={snapshot} />;
      case 'coach-agent': return <CoachAgentPage snapshot={snapshot} onNavigate={move} />;
      case 'exercise-encouragement': return exerciseAccess
        ? <ExerciseEncouragement key={exerciseAccessKey} caseId={caseId} plan={snapshot.plan} onAccessDenied={refreshExerciseAccess} />
        : <section className="card empty-state">
          <p role="status">{team ? '目前的分享範圍未包含運動摘要。' : '尚未確認運動資料的分享範圍。'}</p>
          {!team && <button className="button button--outline" type="button" onClick={refreshExerciseAccess}>重新確認</button>}
        </section>;
      case 'medical-clinical': return <MedicalClinical
        snapshot={snapshot}
        caseId={caseId}
        sessionId={medicalSession?.id ?? ''}
        link={currentLink}
        onSelect={setPickedSessionId}
        onOpenMedications={() => move('medical-medications')}
        onOpenLedger={() => move('medical-ledger')}
        onOpenReport={() => move('medical-report')}
        onHandoffReview={(targetSessionId, draft) => {
          setPickedSessionId(targetSessionId);
          setReviewDraft(draft);
          move('medical-ledger');
        }}
        onRefreshWorkspace={() => void loadWorkspace()}
        onAccessLost={handleAccessError}
      />;
      case 'medical-medications': return <MedicalMedications
        snapshot={snapshot}
        onJumpToClinical={(targetSessionId) => {
          setPickedSessionId(targetSessionId);
          move('medical-clinical');
        }}
      />;
      case 'medical-report': return <MedicalReport snapshot={snapshot} link={currentLink} onOpenClinical={() => move('medical-clinical')} onOpenLedger={() => move('medical-ledger')} />;
      case 'medical-ledger': return <MedicalLedger snapshot={snapshot} session={ledgerSession} verify={verify} busy={busy} review={review} onSelectSession={setPickedSessionId} initialDraft={reviewDraft} onConsumeDraft={() => setReviewDraft('')} />;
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
        onCases={onCases && (() => onCases())}
        caseLabel={snapshot ? { name: snapshot.person.name, detail: `${snapshot.person.age} 歲・${snapshot.person.id}` } : undefined}
        badges={badges}
        alerts={role === 'family' || agentRead ? {} : { [agentId]: true }}
        demoSwitch={demoSwitch}
        onSwitch={onSwitch}
        onSignOut={() => void signOut()}
        busy={busy}
      />
      <main id="workspace" className="suite-main" ref={workspace} tabIndex={-1}>
        {error && <div className="callout callout--error" role="alert"><Icon name="alert" size={19} /><p>{error}</p></div>}
        {role === 'elder' && caseState === 'ready' && (
          <ElderReminders page={page} onOpen={() => move('elder-reminders')} />
        )}
        <div key={page} className="page-enter">
          {!heroPage && (
            <header className="page-head">
              <div>
                <p className="eyebrow">{account.organization || 'CareProof 照護'}</p>
                <h1>{entry.title}</h1>
                <p className="page-head__lead">{entry.lead}</p>
              </div>
              {snapshot && !friendly && role !== 'medical' && (
                <div className="case-tag"><span className="team-avatar"><Icon name="elder" size={20} /></span><span><strong>{snapshot.person.name}</strong><small>{snapshot.person.age} 歲・{snapshot.person.condition}</small></span></div>
              )}
            </header>
          )}
          {page === 'team' && team && <CareTeam account={account} view={team} subjectName={snapshot?.person.name} caseId={caseId} onUpdate={(next) => { setTeam(next); void loadWorkspace(); }} onBack={() => move(homePage[role])} />}
          {page === 'team' && !team && <section className="card empty-state"><p role="status">尚未載入照護關係。</p><button className="button button--outline" type="button" onClick={() => void loadWorkspace()}>重新載入</button></section>}
          {page !== 'team' && caseState === 'unlinked' && (
            <section className="card access-welcome">
              <span className="section-mark"><Icon name="shield" size={28} /></span>
              <h2>{team?.links.some((link) => link.status === 'revoked') ? '分享已撤回' : team?.links.some((link) => link.status === 'expired') ? '分享已過期' : '尚未授權'}</h2>
              <p>{team?.links.some((link) => link.status === 'revoked')
                ? '長輩已撤回查閱。這頁不再顯示個案內容。若要再看，請請長輩重新邀請。'
                : team?.links.some((link) => link.status === 'expired')
                  ? '這份授權已過期，個案內容已從這頁移除。請請長輩重新建立邀請。'
                  : '長輩同意分享後才能查看。已有邀請碼時，請到照護團隊輸入。'}</p>
              <button className="button button--primary" type="button" onClick={() => move('team')}>{team?.links.length ? '查看照護團隊' : '輸入邀請碼'}<Icon name="arrow" size={18} /></button>
            </section>
          )}
          {page !== 'team' && caseState === 'loading' && <SkeletonPage />}
          {page !== 'team' && caseState === 'failed' && !keepFamilyEditor && (
            <div className="card empty-state"><p role="status">目前無法載入照護紀錄。</p><button className="button button--outline" type="button" onClick={() => void loadWorkspace()}>重新載入</button></div>
          )}
          {!friendly && agentFocus}
          {caseState === 'ready' && exerciseAccess && (page === 'care-queue' || page === 'coach-agent' || page === 'medical-clinical') && (
            <ExerciseEncouragementAlert key={exerciseAccessKey} caseId={caseId} onOpen={() => move('exercise-encouragement')} />
          )}
          {page !== 'team' && (caseState === 'ready' || keepFamilyEditor) && renderPage()}
          {role === 'elder' && caseState === 'ready' && (page === 'elder-today' || page === 'elder-reminders') && <ExerciseEncouragementInbox />}
        </div>
        {/* 同一位長輩切頁時保留聊天與儲存請求；離開帳號或失去個案權限時一併卸載。 */}
        {role === 'elder' && snapshot && caseState !== 'unlinked' && (
          <div className="dashboard-stack">
            <Assistant
              mode={page === 'elder-agent' && caseState === 'ready' ? 'page' : 'background'}
              onReturnToChat={() => move('elder-agent')}
              onAccessLost={handleAccessError}
              context={{ person: snapshot.person.name, session }}
              onFollow={(intent) => {
                if (intent === 'reminders') return move('elder-reminders');
                if (intent === 'report') setOpenReport(true);
                move(intent === 'status' ? 'agents' : 'elder-today');
              }}
            />
            {page === 'elder-agent' && agentFocus}
          </div>
        )}
      </main>
      {role === 'family' && page === 'family-overview' && caseState === 'ready' && snapshot && (session || snapshot.familyCanViewCareStatus) && (
        <Assistant
          key={`${session?.id ?? ''}-${!!snapshot.familyCanViewCareStatus}`}
          mode="floating"
          onAccessLost={handleAccessError}
          context={{ person: snapshot.person.name, session, canViewCareStatus: snapshot.familyCanViewCareStatus }}
          onFollow={() => move('family-overview')}
        />
      )}
    </div>
  );
}
