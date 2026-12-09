import { isAuthApiError } from '@supabase/supabase-js';
import { useState, type FormEvent } from 'react';
import type { Account, AuthSession } from '../shared/access.js';
import { Icon } from './icon';
import { problemText, request } from './client';
import { demoPasswords, emailOf } from './demoAccounts';
import { requireSupabase, signOutLocal } from './supabase';
import { roles } from './ui';

export function Wordmark() {
  return (
    <div className="wordmark">
      <span className="wordmark__stamp"><Icon name="home" size={25} /></span>
      <span><strong>CareProof<span> AI</span></strong><small>居家運動照護</small></span>
    </div>
  );
}

// 用 Supabase 登入，再向後端確認這個人在系統裡的帳號；沒有對應帳號時登出，不留下半個登入狀態
export async function signInAccount(username: string, password: string): Promise<Account> {
  const { error } = await requireSupabase().auth.signInWithPassword({ email: emailOf(username), password });
  if (error) {
    throw new Error(isAuthApiError(error) && error.code === 'invalid_credentials' ? '帳號或密碼不正確。' : '目前無法完成操作，請再試一次。');
  }
  try {
    const { account } = await request<AuthSession>('/api/auth/session');
    if (!account) throw new Error('這個帳號尚未開通。');
    return account;
  } catch (problem) {
    await signOutLocal();
    throw problem;
  }
}

export function SignIn({ onSignIn, notice = '' }: { onSignIn: (account: Account) => void; notice?: string }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(notice);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      onSignIn(await signInAccount(username, password));
    } catch (problem) {
      setError(problemText(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <header className="login__bar"><Wordmark /></header>
      <div className="login__spread">
        <section className="login__welcome">
          <div className="login__story"><p>在家動一動，<br />照護進度一起看。</p></div>
          <img className="login__art" src="/care-home.webp" alt="祖母在家記下運動，家人坐在身旁聽她分享" />
        </section>
        <section className="login__form" aria-labelledby="login-title">
          <h1 id="login-title">登入 CareProof</h1>
          <p>查閱運動紀錄與照護團隊的最新進度。</p>
          <form onSubmit={signIn}>
            <label className="field">帳號<input id="login-name" name="username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="輸入您的帳號" autoComplete="username" required /></label>
            <label className="field">密碼
              <span className="password-field">
                <input name="password" type={show ? 'text' : 'password'} autoComplete="current-password" value={password} placeholder="輸入密碼" onChange={(event) => setPassword(event.target.value)} required />
                <button type="button" aria-pressed={show} onClick={() => setShow(!show)}>{show ? '隱藏' : '顯示'}</button>
              </span>
            </label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button className="button button--primary login__submit" disabled={busy}>{busy ? '登入中…' : '登入'}<Icon name="arrow" size={19} /></button>
          </form>
          <details className="login__account-picker">
            <summary>查詢帳號名稱</summary>
            <div>{roles.map((role) => <button key={role.value} type="button" onClick={() => { setUsername(role.value); setPassword(demoPasswords[role.value]); setError(''); }}><Icon name={role.icon} size={16} />{role.label}<small>{role.value}</small></button>)}</div>
          </details>
        </section>
      </div>
    </main>
  );
}
