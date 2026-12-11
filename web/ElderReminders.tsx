import { useEffect, useRef, useState } from 'react';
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

function Schedule({ settings, onSave, onConflict }: {
  settings: ReminderSettings; onSave: (value: ReminderSettings) => void; onConflict: () => void;
}) {
  const [editing, setEditing] = useState<Reminder & { previous: Reminder[] }>();
  const [time, setTime] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const { reminders } = settings;

  function edit(item: Reminder) {
    setEditing({ ...item, previous: reminders });
    setTime(item.time);
    setError('');
    dialog.current?.showModal();
  }

  async function save(remove = false) {
    if (!editing || busy) return;
    const next = editing.previous.filter((item) => item.kind !== editing.kind || item.time !== editing.time);
    if (!remove) next.push({ kind: editing.kind, time });
    setBusy(true);
    try {
      const saved = await post<{ reminders: Reminder[] }>('/api/reminders', { reminders: next, previous: editing.previous });
      onSave({ ...settings, reminders: saved.reminders });
      dialog.current?.close();
    } catch (problem) {
      if (problem instanceof RequestError && problem.status === 409) onConflict();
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
            <div><h3>{label}</h3><p>{hints[kind]}</p></div>
            <div className="section-actions">
              {!items.length && <span>尚未設定</span>}
              {items.map((item) => (
                <button key={item.time} className="button reminder-time" aria-label={'修改' + label + '時間 ' + item.time}
                  onClick={() => edit(item)}>{item.time}<Icon name="chevron" size={17} /></button>
              ))}
              <button className="button button--outline" aria-label={'新增' + label + '時間'} disabled={reminders.length >= reminderLimit}
                onClick={() => edit({ kind, time: '' })}>＋ 新增時間</button>
            </div>
          </div>
        );
      })}
      {reminders.length >= reminderLimit && <p>每天最多可設定 {reminderLimit} 個時間，請先移除不需要的提醒。</p>}
      <dialog className="reminder-editor" ref={dialog} aria-labelledby="time-editor-title" onCancel={(event) => { if (busy) event.preventDefault(); }}>
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <h2 id="time-editor-title">{editing?.time ? '修改' : '新增'}{editing && reminderCopy[editing.kind].label}時間</h2>
          {editing?.kind === 'medication' && <p>{hints.medication}</p>}
          <label>提醒時間<input type="time" required value={time} onChange={(event) => setTime(event.target.value)} /></label>
          {error && <p role="alert">{error}</p>}
          <div className="section-actions">
            <button type="submit" className="button button--primary" disabled={!time || busy}>儲存</button>
            <button type="button" className="button button--outline" disabled={busy} onClick={() => dialog.current?.close()}>取消</button>
            {editing?.time && <button type="button" className="button button--danger" disabled={busy} onClick={() => void save(true)}>移除這個時間</button>}
          </div>
        </form>
      </dialog>
    </section>
  );
}

export function ElderReminders({ page, onOpen }: { page: PageId; onOpen: () => void }) {
  const [settings, setSettings] = useState<ReminderSettings>();
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState<number>();
  const [preview, setPreview] = useState(false);
  const [reload, setReload] = useState(0);
  const version = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      const current = ++version.current;
      try {
        const value = await request<ReminderSettings>('/api/reminders', { signal: controller.signal });
        if (version.current !== current) return;
        setSettings(value);
        setError('');
      } catch (problem) {
        if (!controller.signal.aborted && version.current === current) setError(problemText(problem));
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [reload]);

  function saved(value: ReminderSettings) {
    // 切回前景時可能還在重讀設定，不讓較早的回應蓋過這次儲存。
    ++version.current;
    setSettings(value);
    setError('');
  }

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
  const due = dismissed === minute ? [] : reminders.filter((item) => item.time === time);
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
          <button className="button button--primary" onClick={() => { setPreview(false); if (!previewOnly) setDismissed(minute); }}>我知道了</button>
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
          {error && <div role="alert">{error} <button className="button button--outline" onClick={() => setReload(reload + 1)}>重新載入</button></div>}
          {!settings && !error && <p role="status">正在讀取提醒…</p>}
          {settings && (
            <>
              <PhoneControls publicKey={settings.publicKey} />
              <Schedule settings={settings} onSave={saved} onConflict={() => setReload((count) => count + 1)} />
            </>
          )}
        </div>
      )}
    </>
  );
}
