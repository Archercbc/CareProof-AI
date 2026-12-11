import type { Account } from '../shared/access.js';
import type { Role } from '../shared/demo.js';
import { Icon } from './icon';
import { rolePages, showcasePages, teamPage, type PageEntry, type PageId } from './pages';
import { Wordmark } from './SignIn';
import { roles, Seal } from './ui';

function NavItem({ page, current, badge, alert, onSelect }: {
  page: PageEntry; current: boolean; badge?: number; alert?: boolean; onSelect: (id: PageId) => void;
}) {
  return (
    <li>
      <button type="button" className="side-nav__item" aria-current={current ? 'page' : undefined} onClick={() => onSelect(page.id)}>
        <Icon name={page.icon} size={19} />
        <span>{page.label}</span>
        {alert ? <b className="side-nav__badge" aria-label="有新訊息">!</b> : badge ? <b className="side-nav__badge">{badge}</b> : null}
      </button>
    </li>
  );
}

export function Sidebar({ account, page, onSelect, onCases, caseLabel, badges, alerts = {}, demoSwitch, onSwitch, onSignOut, busy }: {
  account: Account;
  page: PageId | 'cases';
  onSelect?: (id: PageId) => void;
  onCases?: () => void;
  caseLabel?: { name: string; detail: string };
  badges: Partial<Record<PageId, number>>;
  // 有未讀的 Agent 訊息時，該項目顯示驚嘆號
  alerts?: Partial<Record<PageId, boolean>>;
  demoSwitch: boolean;
  onSwitch: (role: Role) => void;
  onSignOut: () => void;
  busy: boolean;
}) {
  const identity = roles.find((item) => item.value === account.role)!;
  return (
    <aside className="sidebar" aria-label="側邊導覽">
      <div className="sidebar__brand"><Wordmark /></div>

      {caseLabel && (
        <div className="sidebar__case">
          <span className="sidebar__case-avatar"><Icon name="elder" size={20} /></span>
          <span><strong>{caseLabel.name}</strong><small>{caseLabel.detail}</small></span>
        </div>
      )}

      <nav className="side-nav" aria-label="主要導覽">
        <p className="side-nav__group">{identity.label}的工作</p>
        <ul>
          {onCases && <li><button type="button" className="side-nav__item" aria-current={page === 'cases' ? 'page' : undefined} onClick={onCases}>
            <Icon name="family" size={19} /><span>服務個案</span>
          </button></li>}
          {onSelect && rolePages[account.role].map((entry) => (
            <NavItem key={entry.id} page={entry} current={page === entry.id} badge={badges[entry.id]} alert={alerts[entry.id]} onSelect={onSelect} />
          ))}
          {onSelect && <NavItem page={teamPage} current={page === 'team'} onSelect={onSelect} />}
        </ul>
        {onSelect && <><p className="side-nav__group">CareProof 特色</p>
        <ul>
          {showcasePages.map((entry) => (
            <NavItem key={entry.id} page={entry} current={page === entry.id} onSelect={onSelect} />
          ))}
        </ul></>}
      </nav>

      {demoSwitch && (
        <section className="role-switch" aria-labelledby="role-switch-title">
          <p id="role-switch-title" className="side-nav__group">展示模式・切換角色</p>
          <div className="role-switch__list">
            {roles.map((role) => (
              <button key={role.value} type="button" className="role-switch__item" disabled={busy}
                aria-pressed={role.value === account.role} title={role.label} onClick={() => role.value !== account.role && onSwitch(role.value)}>
                <Seal role={role.value} size="sm" />
                <small>{role.label}</small>
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="sidebar__account">
        <Seal role={account.role} />
        <span><strong>{account.name}</strong><small><span className="sidebar__role">{identity.label}</span>{account.organization ? <span className="sidebar__org">・{account.organization}</span> : null}</small></span>
        <button className="icon-button sidebar__logout" type="button" disabled={busy} aria-label="登出" title="登出" onClick={onSignOut}><Icon name="logout" size={18} /></button>
      </div>
    </aside>
  );
}
