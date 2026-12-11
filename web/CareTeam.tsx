import { useEffect, useRef, useState, type FormEvent } from 'react';
import { scopeLabels, type Account, type DirectoryAccount, type Link, type RelationshipView, type ShareDays } from '../shared/access.js';
import { casePath, post, problemText } from './client';
import { Icon } from './icon';
import { Badge, roles } from './ui';

const terms = [7, 30, 90] as const;
const dateFormat = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeZone: 'Asia/Taipei' });
const roleFor = (account: Account) => roles.find((entry) => entry.value === account.role)!;

function sharingDate(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? dateFormat.format(time) : '日期不明';
}

function Scopes({ scopes }: { scopes: Link['scopes'] }) {
  return <ul className="scope-list">{scopes.map((scope) => <li key={scope}><Icon name="check" size={14} />{scopeLabels[scope]}</li>)}</ul>;
}

function PersonCard({ link, editable, subjectName, onRevoke, onReminderAccess, busy }: {
  link: Link;
  editable: boolean;
  subjectName?: string;
  onRevoke: () => void;
  onReminderAccess?: (enabled: boolean) => void;
  busy?: boolean;
}) {
  const role = roleFor(link.account);
  return (
    <article className="team-person">
      <div className="team-person__top">
        <span className="team-avatar"><Icon name={role.icon} size={22} /></span>
        <div><h3>{editable ? link.account.name : subjectName ?? link.caseId}</h3><p>{role.label}{link.account.organization && ' ・ ' + link.account.organization}</p></div>
        <Badge tone={link.status === 'active' ? 'teal' : 'neutral'}>{link.status === 'active' ? '分享中' : link.status === 'expired' ? '已到期' : '已撤回'}</Badge>
      </div>
      <Scopes scopes={link.scopes} />
      {editable && link.account.role === 'family' && onReminderAccess && (
        <label className="checkbox-field team-reminder-access">
          <input type="checkbox" disabled={busy} checked={link.scopes.includes('reminder-manage')}
            onChange={(event) => onReminderAccess(event.target.checked)} />
          <span>協助設定提醒<small>允許這位家屬查看和修改您的喝水、運動與吃藥時間。手機通知仍由您自己開啟。</small></span>
        </label>
      )}
      <div className="team-person__foot">
        <span>{link.status === 'revoked' && link.revokedAt ? '撤回於 ' + sharingDate(link.revokedAt) : '授權至 ' + sharingDate(link.expiresAt)}</span>
        {editable && link.status === 'active' && <button className="text-button text-button--danger" type="button" onClick={onRevoke}>撤回授權</button>}
      </div>
    </article>
  );
}

export function AcceptCareInvite({ onAccept, family = false, busy }: {
  onAccept: (code: string, notifications: boolean) => Promise<boolean>;
  family?: boolean;
  busy: boolean;
}) {
  const [inviteCode, setInviteCode] = useState('');
  const [notifications, setNotifications] = useState(false);

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = inviteCode.trim().toUpperCase();
    if (code && !busy && await onAccept(code, notifications)) {
      setInviteCode('');
      setNotifications(false);
    }
  }

  return (
    <form onSubmit={accept}>
      <label className="field">邀請碼<input value={inviteCode} onChange={(event) => setInviteCode(event.target.value)} placeholder="輸入邀請碼" autoComplete="off" maxLength={30} required /></label>
      {family && <label className="checkbox-field"><input type="checkbox" checked={notifications} onChange={(event) => setNotifications(event.target.checked)} />願意接收此個案的站內協助通知</label>}
      <button className="button button--primary" disabled={busy || !inviteCode.trim()}>接受邀請<Icon name="arrow" size={18} /></button>
    </form>
  );
}

export function CareTeam({ account, view, subjectName, caseId, onUpdate, onBack }: {
  account: Account;
  view: RelationshipView;
  subjectName?: string;
  caseId?: string;
  onUpdate: (view: RelationshipView) => void;
  onBack: () => void;
}) {
  const owner = account.role === 'elder';
  const active = view.links.filter((link) => link.status === 'active');
  const notificationPreference = account.role === 'family' ? active[0]?.notifications : undefined;
  const history = view.links.filter((link) => link.status !== 'active');
  const available = view.directory.filter((person) => !active.some((link) => link.account.id === person.id));
  const pending = view.invitations.filter((invite) => invite.status === 'pending');
  const [selection, setSelection] = useState('');
  const [days, setDays] = useState<ShareDays>(30);
  const [issued, setIssued] = useState<{ code: string; recipient: DirectoryAccount }>();
  const [revokeTarget, setRevokeTarget] = useState<Link>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const confirm = useRef<HTMLDialogElement>(null);
  const recipient = available.find((person) => person.id === selection);

  useEffect(() => { if (revokeTarget) confirm.current?.showModal(); }, [revokeTarget]);

  async function run(action: string, body: unknown) {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const updated = await post<RelationshipView>(casePath('/api/relationships/' + action, caseId), body);
      onUpdate(updated);
      return updated;
    } catch (problem) {
      setError(problemText(problem));
    } finally {
      setBusy(false);
    }
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!recipient || busy) return;
    const updated = await run('invite', { accountId: recipient.id, days });
    const code = updated?.invitations.find((item) => item.code)?.code;
    if (code) setIssued({ code, recipient });
  }

  async function accept(code: string, notifications: boolean) {
    const updated = await run('accept', { code, notifications });
    if (updated) setNotice('已加入照護團隊。');
    return Boolean(updated);
  }

  async function revoke() {
    if (!revokeTarget || busy) return;
    const updated = await run('revoke', { linkId: revokeTarget.id });
    if (updated) {
      setNotice('已撤回 ' + revokeTarget.account.name + ' 的授權。');
      setRevokeTarget(undefined);
      confirm.current?.close();
    }
  }

  async function changeReminderAccess(link: Link, enabled: boolean) {
    if (busy) return;
    const updated = await run('reminders', { linkId: link.id, enabled });
    if (updated) setNotice(enabled ? `已允許${link.account.name}協助設定提醒。` : `已關閉${link.account.name}的提醒設定權限，保留原本的提醒時間。`);
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setNotice('邀請碼已複製。');
    } catch {
      setNotice('請選取畫面上的邀請碼後複製。');
    }
  }

  return (
    <div className="dashboard-stack">
      <header className="suite-heading team-heading">
        <div><p className="eyebrow"><Icon name="family" size={18} />{caseId && subjectName ? `服務個案・${subjectName}` : '照護關係與資料分享'}</p><h1>照護團隊</h1><p>{owner ? '看誰正在陪伴您，也能設定他們可以看哪些紀錄。' : '查看您在個案中的授權與可查閱範圍。'}</p></div>
        <button type="button" className="button button--outline" onClick={onBack}>回照護總覽</button>
      </header>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-notice" role="status">{notice}</p>}
      <div className="team-grid">
        <section className="card team-roster">
          <div className="section-header"><h2>{owner ? '正在陪伴您的人' : '目前可查閱的個案授權'}</h2>{active.length > 0 && <span className="section-count">{active.length}</span>}</div>
          {active.length ? active.map((link) => (
            <PersonCard key={link.id} link={link} editable={owner} subjectName={subjectName} busy={busy}
              onReminderAccess={(enabled) => void changeReminderAccess(link, enabled)}
              onRevoke={() => setRevokeTarget(link)} />
          )) : <p className="empty-state">目前沒有有效的分享授權。</p>}
          {history.length > 0 && <details className="team-history"><summary>查看過往授權（{history.length}）</summary>{history.map((link) => <PersonCard key={link.id} link={link} editable={owner} subjectName={subjectName} onRevoke={() => {}} />)}</details>}
          {owner && pending.length > 0 && <div className="pending-list"><h3>等待對方接受</h3>{pending.map((item) => <p key={item.id}><strong>{item.account.name}</strong><span>{roleFor(item.account).label} ・ 分享 {item.days} 天</span></p>)}</div>}
        </section>
        {owner ? (
          <section className="card team-invite">
            <span className="section-mark"><Icon name="link" size={22} /></span>
            <h2>邀請照護夥伴</h2>
            <p>從已安排的名單選擇對象，確認分享範圍與期限，再把邀請碼交給本人。</p>
            {available.length > 0 ? <form onSubmit={invite}>
              <label className="field">邀請對象
                <select value={selection} onChange={(event) => { setSelection(event.target.value); setIssued(undefined); }} required>
                  <option value="">選擇照護夥伴</option>
                  {available.map((person) => <option value={person.id} key={person.id}>{person.name} · {roleFor(person).label}{person.organization ? ' · ' + person.organization : ''}</option>)}
                </select>
              </label>
              {recipient && <div className="scope-preview"><h3>對方可查閱</h3><Scopes scopes={recipient.scopes} /></div>}
              <fieldset className="term-selector">
                <legend>分享期限</legend>
                <div>{terms.map((term) => <label key={term}><input type="radio" name="share-term" checked={term === days} onChange={() => setDays(term)} />{term} 天</label>)}</div>
              </fieldset>
              <button className="button button--primary" disabled={busy || !recipient}>建立邀請碼<Icon name="arrow" size={18} /></button>
            </form> : <p className="empty-state">名單中的照護夥伴皆已獲得授權。</p>}
            {issued && <div className="invite-result">
              <h3>交給 {issued.recipient.name} 的邀請碼</h3><p>請提醒對方用自己的帳號登入，並在 15 分鐘內輸入。</p>
              <div><output aria-label="邀請碼">{issued.code}</output><button className="button button--outline" type="button" onClick={() => void copyCode(issued.code)}>複製</button></div>
            </div>}
          </section>
        ) : notificationPreference !== undefined ? (
          <section className="card team-invite">
            <span className="section-mark"><Icon name="help" size={22} /></span>
            <h2>協助通知</h2>
            <p>開啟後，可以在家人近況查看長輩主動聯絡照護人員的進度。</p>
            <label className="checkbox-field">
              <input type="checkbox" checked={notificationPreference} disabled={busy} onChange={(event) => {
                void run('notifications', { enabled: event.target.checked });
              }} />
              接收這位長輩的站內協助通知
            </label>
          </section>
        ) : active.length > 0 ? (
          <section className="card team-invite">
            <span className="section-mark"><Icon name="shield" size={22} /></span>
            <h2>資料分享已生效</h2>
            <p>在照護總覽查閱授權中的紀錄。分享期限與範圍可在這裡核對。</p>
            <button className="button button--primary" type="button" onClick={onBack}>前往照護總覽<Icon name="arrow" size={18} /></button>
          </section>
        ) : account.role === 'family' ? (
          <section className="card team-invite">
            <span className="section-mark"><Icon name="link" size={22} /></span>
            <h2>接受照護邀請</h2>
            <p>輸入由長輩提供的邀請碼，連結您的照護帳號。</p>
            <AcceptCareInvite onAccept={accept} family busy={busy} />
          </section>
        ) : null}
      </div>
      <dialog className="confirm-dialog" ref={confirm} onClose={() => setRevokeTarget(undefined)} aria-labelledby="revoke-title">
        {revokeTarget && <><h2 id="revoke-title">撤回 {revokeTarget.account.name} 的授權？</h2><p>撤回後，對方將無法繼續查閱這位個案的紀錄。</p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="section-actions"><button className="button button--outline" type="button" onClick={() => confirm.current?.close()}>取消</button><button className="button button--danger" type="button" disabled={busy} onClick={() => void revoke()}>確認撤回</button></div>
        </>}
      </dialog>
    </div>
  );
}
