import { useCallback, useEffect, useRef, useState } from 'react';
import { reminderCopy, reminderKinds, reminderLimit, type Reminder, type ReminderSettings } from '../shared/reminders.js';
import { post, problemText, request, RequestError } from './client';
import { Icon } from './icon';
import type { PageId } from './pages';
import { currentPhone, disablePhone, enablePhone, phoneIssue, testPhone, usesPhoneKey } from './phonePush';
import './elder-reminders.css';

const icons = { water: 'drop', exercise: 'bike', medication: 'pill' } as const;
const hints = { water: '按平常的習慣補充水分。', exercise: '看看今天安排了哪些運動。', medication: '請依藥袋或醫囑設定時間。' };
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function PhoneControls({ publicKey }: { publicKey: string | null }) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const issue = publicKey ? phoneIssue() : '伺服器尚未設定手機推播，仍可使用站內提醒。';

  useEffect(() => {
    let active = true;
    async function check() {
      try {
        const phone = await currentPhone();
        const result = phone && await post<{ subscribed: boolean }>('/api/reminders/status', {
          subscription: { endpoint: phone.endpoint, keys: phone.toJSON().keys },
        });
        if (!active) return;
        if (phone && publicKey && result?.subscribed && !usesPhoneKey(phone, publicKey)) {
          setNotice('推播設定已更新，請重新開啟手機通知。');
          setEnabled(false);
        } else {
          setNotice('');
          setEnabled(Boolean(result?.subscribed));
        }
      } catch (problem) {
        if (active) setError(problemText(problem));
      } finally {
        if (active) setBusy(false);
      }
    }
    void check();
    return () => { active = false; };
  }, [publicKey]);

  async function change(action: 'enable' | 'disable' | 'test') {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      if (action === 'test') {
        await testPhone();
        setNotice('測試通知已送出，請查看這台裝置的通知。');
      } else if (action === 'disable') {
        await disablePhone();
        setEnabled(false);
        setNotice('這台裝置的手機通知已關閉。');
      } else if (publicKey) {
        await enablePhone(publicKey);
        setEnabled(true);
        setNotice('手機通知已開啟，可以先傳送一則測試通知。');
      }
    } catch (problem) {
      if (problem instanceof RequestError && [404, 410].includes(problem.status)) setEnabled(false);
      setError(problem instanceof DOMException ? '無法開啟推播，請確認網路與通知權限後再試。' : problemText(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card reminder-phone">
      <div className="reminder-line">
        <span className="reminder-icon"><Icon name="help" size={30} /></span>
        <div>
          <h2>{enabled ? '已開啟手機通知' : '手機通知'}</h2>
          <p>{issue ?? '關掉網頁或登出後，這台裝置仍會收到提醒。請在自己的手機上開啟。'}</p>
        </div>
        <div className="section-actions">
          {enabled && <button className="button button--primary" disabled={busy || !!issue} onClick={() => void change('test')}>傳送測試通知</button>}
          <button className={'button ' + (enabled ? 'button--outline' : 'button--primary')} disabled={busy || (!enabled && !!issue)}
            onClick={() => void change(enabled ? 'disable' : 'enable')}>{enabled ? '關閉手機通知' : '開啟手機通知'}</button>
        </div>
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function RetryAccess({ onRetry }: { onRetry: () => void }) {
  return (
    <p role="alert">暫時無法確認協助權限，請重新讀取後再儲存。
      <button type="button" className="button button--outline" onClick={onRetry}>重新讀取</button>
    </p>
  );
}

function Schedule({ reminders, onSave, family = false, retryAccess }: {
  reminders: Reminder[]; onSave: (next: Reminder[], previous: Reminder[]) => Promise<void>; family?: boolean;
  retryAccess?: () => void;
}) {
  const [editing, setEditing] = useState<Reminder & { previous: Reminder[] }>();
  const [time, setTime] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const medicationHint = family ? '請依藥袋或醫囑設定時間。收到提醒不代表已經服藥。' : hints.medication;

  function edit(item: Reminder) {
    setEditing({ ...item, previous: reminders });
    setTime(item.time);
    setError('');
    dialog.current?.showModal();
  }

  async function save(remove = false) {
    if (!editing || busy || retryAccess) return;
    const next = editing.previous.filter((item) => item.kind !== editing.kind || item.time !== editing.time);
    if (!remove) next.push({ kind: editing.kind, time });
    setBusy(true);
    try {
      await onSave(next, editing.previous);
      dialog.current?.close();
    } catch (problem) {
      setError(problemText(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card reminder-schedule">
      <h2>每天的提醒</h2>
      <p>時間以台灣時間為準。點選時間就能修改或移除。</p>
      {reminderKinds.map((kind) => {
        const items = reminders.filter((item) => item.kind === kind);
        const { label } = reminderCopy[kind];
        return (
          <div className="reminder-line" key={kind}>
            <span className={'reminder-icon reminder-icon--' + kind}><Icon name={icons[kind]} size={32} /></span>
            <div><h3>{label}</h3><p>{kind === 'medication' ? medicationHint : hints[kind]}</p></div>
            <div className="section-actions">
              {!items.length && <span>尚未設定</span>}
              {items.map((item) => (
                <button key={item.time} className="button reminder-time" aria-label={'修改' + label + '時間 ' + item.time}
                  disabled={!!retryAccess} onClick={() => edit(item)}>{item.time}<Icon name="chevron" size={17} /></button>
              ))}
              <button className="button button--outline" aria-label={'新增' + label + '時間'} disabled={!!retryAccess || reminders.length >= reminderLimit}
                onClick={() => edit({ kind, time: '' })}>＋ 新增時間</button>
            </div>
          </div>
        );
      })}
      {reminders.length >= reminderLimit && <p>每天最多可設定 {reminderLimit} 個時間，請先移除不需要的提醒。</p>}
      <dialog className="reminder-editor" ref={dialog} aria-labelledby="time-editor-title" onCancel={(event) => { if (busy) event.preventDefault(); }}>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <h2 id="time-editor-title">{editing?.time ? '修改' : '新增'}{editing && reminderCopy[editing.kind].label}時間</h2>
          {editing?.kind === 'medication' && <p>{medicationHint}</p>}
          <label>提醒時間<input type="time" required value={time} onChange={(event) => setTime(event.target.value)} /></label>
          {retryAccess && <RetryAccess onRetry={retryAccess} />}
          {error && <p role="alert">{error}</p>}
          <div className="section-actions">
            <button type="submit" className="button button--primary" disabled={!time || busy || !!retryAccess}>儲存</button>
            <button type="button" className="button button--outline" disabled={busy} onClick={() => dialog.current?.close()}>取消</button>
            {editing?.time && <button type="button" className="button button--danger" disabled={busy || !!retryAccess} onClick={() => void save(true)}>移除這個時間</button>}
          </div>
        </form>
      </dialog>
    </section>
  );
}

function sameReminders(a: Reminder[], b: Reminder[]) {
  return a.length === b.length && a.every(({ kind, time }, i) => kind === b[i].kind && time === b[i].time);
}

function useReminders<T extends { reminders: Reminder[] }>(path: string, onDenied?: () => void, enabled = true) {
  const [settings, setSettings] = useState<T>();
  const [error, setError] = useState('');
  const [synced, setSynced] = useState(false);
  const [reload, setReload] = useState(0);
  const version = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      const current = ++version.current;
      try {
        const value = await request<T>(path, { signal: controller.signal });
        if (controller.signal.aborted || version.current !== current) return;
        setSettings(value);
        setError('');
        setSynced(false);
      } catch (problem) {
        if (controller.signal.aborted) return;
        if (problem instanceof RequestError && problem.status === 403) {
          setSettings(undefined);
          onDenied?.();
        }
        if (version.current === current) {
          setSynced(false);
          setError(problemText(problem));
        }
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('careproof:reminders-changed', refresh);
    document.addEventListener('visibilitychange', refresh);
    if (onDenied) window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('careproof:reminders-changed', refresh);
      controller.abort();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [path, onDenied, reload, enabled]);

  function retry() {
    setReload((count) => count + 1);
  }

  async function save(reminders: Reminder[], previous: Reminder[]) {
    const current = ++version.current;
    setSynced(false);
    try {
      const saved = await post<{ reminders: Reminder[] }>(path, { reminders, previous });
      const overlap = current !== version.current;
      if (overlap) {
        // 讓尚未回來的舊讀取失效，並在儲存完成後再讀一次。
        ++version.current;
        retry();
      }
      setSettings((value) => {
        if (!value) return value;
        // 只有儲存期間已套用、且內容不同於編輯前的設定，才可能比儲存結果更新。
        if (value !== settings && !sameReminders(value.reminders, previous)) return value;
        return { ...value, reminders: saved.reminders };
      });
      setError('');
      setSynced(!overlap);
    } catch (problem) {
      if (problem instanceof RequestError && problem.status === 403) {
        setSettings(undefined);
        setError(problemText(problem));
        onDenied?.();
      }
      if (problem instanceof RequestError && problem.status === 409) retry();
      throw problem;
    }
  }

  return { settings, error, synced, retry, save };
}

function FamilySchedule({ personName, allowed, onDenied, onRetry }: {
  personName: string; allowed: boolean; onDenied: () => void; onRetry: () => void;
}) {
  const { settings, error, synced, retry, save } = useReminders('/api/family/reminders', onDenied, allowed);
  return (
    <>
      {!allowed && <RetryAccess onRetry={onRetry} />}
      {allowed && error && <div role="alert">{error} <button className="button button--outline" onClick={() => { onRetry(); retry(); }}>重新讀取</button></div>}
      {allowed && !settings && !error && <p role="status">正在讀取提醒…</p>}
      {allowed && settings && (
        <div className="callout family-reminder-sync" role="status">
          <Icon name={synced ? 'check' : 'info'} size={22} />
          {synced ? `已儲存，提醒時間已同步到${personName}的帳號。` : `儲存後，提醒時間會同步到${personName}的帳號，可在「我的提醒」查看。`}
        </div>
      )}
      {settings && <Schedule reminders={settings.reminders} onSave={save} family retryAccess={allowed ? undefined : onRetry} />}
    </>
  );
}

export function FamilyReminders({ personName, allowed, onRetry }: {
  personName: string; allowed: boolean | undefined; onRetry: () => void;
}) {
  const [denied, setDenied] = useState(false);
  const deny = useCallback(() => setDenied(true), []);
  return (
    <div className="dashboard-stack elder-reminders">
      <header className="suite-heading"><h1>幫{personName}設定提醒</h1></header>
      {allowed === false || denied ? (
        <section className="card access-welcome">
          <span className="section-mark"><Icon name="shield" size={28} /></span>
          <h2>需要長輩同意</h2>
          <p role="status">請{personName}到「照護團隊」，為您開啟「協助設定提醒」，再按下方按鈕重新讀取。</p>
          <button type="button" className="button button--primary" onClick={() => { onRetry(); setDenied(false); }}>重新讀取</button>
        </section>
      ) : (
        <FamilySchedule personName={personName} allowed={!!allowed} onDenied={deny} onRetry={onRetry} />
      )}
    </div>
  );
}

export function ElderReminders({ page, onOpen }: { page: PageId; onOpen: () => void }) {
  const { settings, error, retry, save } = useReminders<ReminderSettings>('/api/reminders');
  const [now, setNow] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState<{ minute: number; kinds: Reminder['kind'][] }>();
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 10_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  const time = clock.format(now);
  const minute = Math.floor(now / 60_000);
  const reminders = settings?.reminders ?? [];
  const today = reminders.find((item) => item.time > time);
  const next = today ?? reminders[0];
  const acknowledged = dismissed?.minute === minute ? dismissed.kinds : [];
  const due = reminders.filter((item) => item.time === time && !acknowledged.includes(item.kind));
  const previewOnly = preview && !due.length;
  const alerts = previewOnly ? [{ kind: 'water' as const, time }] : due;

  return (
    <>
      {alerts.length > 0 && (
        <div className="card reminder-alert" role="alert">
          {alerts.map(({ kind, time }) => (
            <div key={kind} className="reminder-line">
              <span className={'reminder-icon reminder-icon--' + kind}><Icon name={icons[kind]} size={30} /></span>
              <div><strong>{previewOnly ? '預覽' : time} · {reminderCopy[kind].title}</strong><p>{reminderCopy[kind].body}</p></div>
            </div>
          ))}
          <button className="button button--primary" onClick={() => {
            setPreview(false);
            if (!previewOnly) setDismissed({ minute, kinds: [...acknowledged, ...due.map((item) => item.kind)] });
          }}>我知道了</button>
        </div>
      )}
      {page === 'elder-today' && (
        <button className="reminder-next" onClick={onOpen}>
          <Icon name="help" size={24} />
          <span>{next ? '下次提醒' : '我的提醒'}{next && <strong>{today ? '今天' : '明天'} {next.time} · {reminderCopy[next.kind].label}</strong>}</span>
          <span>管理提醒<Icon name="chevron" /></span>
        </button>
      )}
      {page === 'elder-reminders' && (
        <div className="dashboard-stack elder-reminders">
          <header className="suite-heading">
            <h1>我的提醒</h1>
            <button className="button button--outline" onClick={() => setPreview(true)}><Icon name="help" />預覽提醒</button>
          </header>
          {error && <div role="alert">{error} <button className="button button--outline" onClick={retry}>重新載入</button></div>}
          {!settings && !error && <p role="status">正在讀取提醒…</p>}
          {settings && (
            <>
              <PhoneControls publicKey={settings.publicKey} />
              <Schedule reminders={settings.reminders} onSave={save} />
            </>
          )}
        </div>
      )}
    </>
  );
}
