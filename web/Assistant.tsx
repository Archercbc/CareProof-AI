import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatResult } from '../shared/access.js';
import type { Session } from '../shared/demo.js';
import { reminderCopy, reminderLimit, type ReminderSettings } from '../shared/reminders.js';
import { Icon } from './icon';
import { post, problemText, request, RequestError } from './client';
import './elder-chat.css';

type Entry = { message: string; kind: 'helper' | 'mine'; intent?: ChatResult['intent'] };
const exercisePrompts = ['這次運動完成了嗎？', '為什麼心率有缺口？'];
const elderPrompts = ['每天早上九點提醒我喝水', '這場運動怎麼了？', '照護進度', '我的提醒', '陪我聊聊'];
const chatPrompts = ['今天很開心', '有點孤單', '幫我加油', '說個笑話', '我的提醒'];
const followLabel: Partial<Record<ChatResult['intent'], string>> = {
  record: '打開這場紀錄',
  status: '查看照護進度',
  report: '打開回報',
  help: '回到求助',
  reminders: '查看我的提醒',
};

export function Assistant({ mode, onAccessLost, context, onFollow, onReturnToChat }: {
  mode: 'page' | 'background' | 'floating';
  onReturnToChat?: () => void;
  onAccessLost: (error: unknown) => boolean;
  context: { person: string; session?: Pick<Session, 'id' | 'date' | 'time'>; canViewCareStatus?: boolean };
  onFollow: (intent: ChatResult['intent']) => void;
}) {
  const { person, session, canViewCareStatus } = context;
  const floating = mode === 'floating';
  const topics = [session && '這場運動的完成情形、心率紀錄', canViewCareStatus && '照護進度'].filter(Boolean);
  const [messages, setMessages] = useState<Entry[]>([{
    kind: 'helper',
    message: floating ? `你好，我可以幫你查${topics.join('和')}。` : `${person}，告訴我每天幾點提醒你喝水、運動或吃藥。我也可以陪你聊天、查運動紀錄。`,
  }]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activity, setActivity] = useState<'idle' | 'asking' | 'saving'>('idle');
  const busy = activity !== 'idle';
  const [draft, setDraft] = useState<ChatResult['reminderDraft']>();
  const activeRequest = useRef<AbortController | null>(null);
  const [error, setError] = useState<{ action: 'ask' | 'save'; message: string }>();
  const input = useRef<HTMLInputElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const scrollY = useRef(0);
  const prompts = floating
    ? [...(session ? exercisePrompts : []), ...(canViewCareStatus ? ['照護人員接手了嗎？'] : [])]
    : messages.at(-1)?.intent === 'chat' ? chatPrompts : elderPrompts;
  const contextLabel = session
    ? `${person}・${session.date} ${session.time}・${session.id}`
    : `${person}的${floating ? '照護進度' : '工作區'}`;

  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  useEffect(() => { if (history.current) history.current.scrollTop = history.current.scrollHeight; }, [messages, open, mode]);
  useEffect(() => () => activeRequest.current?.abort(), []);

  function close() {
    setOpen(false);
    window.scrollTo(0, scrollY.current);
    launcher.current?.focus();
  }

  function openPanel() {
    scrollY.current = window.scrollY;
    setOpen(true);
  }

  async function ask(message: string) {
    const cleaned = message.trim();
    if (!cleaned || busy || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setActivity('asking');
    setError(undefined);
    setMessages((items) => [...items.slice(-13), { kind: 'mine', message: cleaned }]);
    try {
      const { reply, intent, reminderDraft } = await post<ChatResult>('/api/chat', {
        message: cleaned, pendingReminder: floating ? undefined : draft,
      }, controller.signal);
      if (controller.signal.aborted) return;
      const proposal = floating ? undefined : reminderDraft;
      if (proposal) setDraft(proposal);
      setMessages((items) => [...items, { kind: 'helper', message: reply, intent: proposal ? undefined : intent }]);
    } catch (problem) {
      if (!controller.signal.aborted && !onAccessLost(problem)) setError({ action: 'ask', message: problemText(problem) });
    } finally {
      activeRequest.current = null;
      if (!controller.signal.aborted) setActivity('idle');
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (query.trim()) {
      void ask(query);
      setQuery('');
    }
  }

  function cancelReminder() {
    setDraft(undefined);
    setError(undefined);
    setMessages((items) => [...items, { kind: 'helper', message: '已取消這次提醒。' }]);
  }

  async function confirmReminder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft?.time || busy || activeRequest.current) return;
    const item = { kind: draft.kind, time: draft.time };
    const label = reminderCopy[item.kind].label;
    const controller = new AbortController();
    activeRequest.current = controller;
    setActivity('saving');
    setError(undefined);
    try {
      const { reminders } = await request<ReminderSettings>('/api/reminders', { signal: controller.signal });
      if (controller.signal.aborted) return;
      const exists = reminders.some(({ kind, time }) => kind === item.kind && time === item.time);
      if (!exists) {
        if (reminders.length >= reminderLimit) throw new Error(`每天最多可設定 ${reminderLimit} 個提醒。請到「我的提醒」調整。`);
        await post('/api/reminders', { previous: reminders, reminders: [...reminders, item] }, controller.signal);
      }
      if (controller.signal.aborted) return;
      window.dispatchEvent(new Event('careproof:reminders-changed'));
      setDraft(undefined);
      setMessages((items) => [...items, {
        kind: 'helper', intent: 'reminders',
        message: exists ? `「我的提醒」裡已經有每天 ${item.time} 的${label}提醒。` : `已儲存：每天 ${item.time} 提醒您${label}。`,
      }]);
    } catch (problem) {
      if (!controller.signal.aborted && !onAccessLost(problem)) {
        const message = problem instanceof RequestError && problem.status === 409
          ? '其他裝置剛更新了提醒。請再按「確認新增」，會保留最新的提醒時間。'
          : problemText(problem);
        setError({ action: 'save', message });
      }
    } finally {
      activeRequest.current = null;
      if (!controller.signal.aborted) setActivity('idle');
    }
  }

  if (mode === 'background') {
    if (activity === 'saving') return <p className="toast" role="status">正在儲存提醒…</p>;
    if (error?.action === 'save') return (
      <div className="toast" role="alert">
        <span>{error.message}</span>
        <button type="button" className="button button--outline" onClick={onReturnToChat}>回到照護小幫手</button>
      </div>
    );
    return null;
  }

  const panel = (
    <section
      className={floating ? 'chat-panel' : 'card chat-panel chat-panel--page'}
      role={floating ? 'dialog' : undefined}
      aria-labelledby="chat-title"
      onKeyDown={floating ? (event) => { if (event.key === 'Escape') close(); } : undefined}
    >
      <header className="chat-panel__header">
        <span className="chat-avatar"><Icon name="chat" size={22} /></span>
        <div>
          <h2 id="chat-title">照護小幫手</h2>
          <p>正在查看 {contextLabel}</p>
        </div>
        {floating && <button className="icon-button" type="button" aria-label="關閉照護小幫手" onClick={close}><Icon name="close" size={20} /></button>}
      </header>
      <div className="chat-panel__messages" ref={history} role="log" aria-live="polite" aria-relevant="additions">
        {messages.map((entry, index) => (
          <div key={index}>
            <p className={'chat-bubble chat-bubble--' + entry.kind}>{entry.message}</p>
            {entry.intent && followLabel[entry.intent] && (
              <button type="button" className="text-button" onClick={() => {
                if (floating) setOpen(false);
                onFollow(entry.intent!);
              }}>{followLabel[entry.intent]}</button>
            )}
          </div>
        ))}
        {activity === 'asking' && <p className="chat-bubble chat-bubble--helper">正在查閱紀錄…</p>}
      </div>
      {!floating && draft && (
        <form className="chat-reminder" aria-label={`確認${reminderCopy[draft.kind].label}提醒`} onSubmit={confirmReminder}>
          <div className="chat-reminder__header">
            <strong>{reminderCopy[draft.kind].label}提醒</strong><span>每天（台灣時間）</span>
          </div>
          {draft.kind === 'medication' && <p>請依藥袋或醫囑確認用藥時間。</p>}
          <p>可以直接修改下方時間，或告訴我「改成晚上九點」。</p>
          <label>提醒時間<input type="time" required value={draft.time ?? ''} disabled={busy}
            onChange={(event) => { setDraft({ ...draft, time: event.target.value || null }); setError(undefined); }} /></label>
          <div className="section-actions">
            <button type="submit" className="button button--primary" disabled={busy || !draft.time}>{activity === 'saving' ? '儲存中…' : '確認新增'}</button>
            <button type="button" className="button button--outline" disabled={busy} onClick={cancelReminder}>取消</button>
          </div>
          {error && <p className="form-error" role="alert">{error.message}</p>}
        </form>
      )}
      <div className="chat-panel__prompts">{prompts.map((prompt) => <button type="button" key={prompt} disabled={busy} onClick={() => void ask(prompt)}>{prompt}</button>)}</div>
      {error && !draft && <p className="form-error" role="alert">{error.message}</p>}
      <form onSubmit={send} className="chat-panel__form">
        <input ref={input} aria-label={floating ? '想查詢的內容' : '想說的話'} value={query} onChange={(event) => setQuery(event.target.value)} maxLength={120} placeholder={floating ? '輸入想查詢的問題' : '想問什麼，或聊聊今天的心情？'} />
        <button type="submit" className="button button--primary" disabled={busy || !query.trim()} aria-label="送出問題"><Icon name="arrow" size={21} /></button>
      </form>
    </section>
  );

  if (!floating) return panel;
  return (
    <div className="assistant-float">
      {open && panel}
      <button ref={launcher} className="chat-launcher" type="button" aria-label={open ? '收起小幫手' : '照護小幫手'} aria-expanded={open} onClick={open ? close : openPanel}>
        <Icon name={open ? 'close' : 'chat'} size={24} /><span>{open ? '收起小幫手' : '照護小幫手'}</span>
      </button>
    </div>
  );
}
