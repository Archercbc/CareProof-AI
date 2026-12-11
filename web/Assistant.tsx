import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatResult } from '../shared/access.js';
import type { Session } from '../shared/demo.js';
import { Icon } from './icon';
import { post, problemText } from './client';
import './elder-chat.css';

type Entry = { message: string; kind: 'helper' | 'mine'; intent?: ChatResult['intent'] };
const exercisePrompts = ['這次運動完成了嗎？', '為什麼心率有缺口？'];
const elderPrompts = ['陪我聊聊', '我的提醒', '這次運動完成了嗎？', '照護進度'];
const chatPrompts = ['今天很開心', '有點孤單', '幫我加油', '說個笑話'];
const followLabel: Partial<Record<ChatResult['intent'], string>> = {
  record: '打開這場紀錄',
  status: '查看照護進度',
  report: '打開回報',
  help: '回到求助',
  reminders: '查看我的提醒',
};

export function Assistant({ open, setOpen, onAccessLost, context, onFollow, isElder }: {
  open: boolean;
  isElder: boolean;
  setOpen: (value: boolean) => void;
  onAccessLost: (error: unknown) => boolean;
  context: { person: string; session?: Pick<Session, 'id' | 'date' | 'time'>; canViewCareStatus?: boolean };
  onFollow: (intent: ChatResult['intent']) => void;
}) {
  const { person, session, canViewCareStatus } = context;
  const topics = [session && '這場運動的完成情形、心率紀錄', canViewCareStatus && '照護進度'].filter(Boolean);
  const [messages, setMessages] = useState<Entry[]>([{
    kind: 'helper', message: isElder ? `${person}，今天過得怎麼樣？` : `你好，我可以幫你查${topics.join('和')}。`,
  }]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const scrollY = useRef(0);
  const prompts = isElder ? (messages.at(-1)?.intent === 'chat' ? chatPrompts : elderPrompts)
    : [...(session ? exercisePrompts : []), ...(canViewCareStatus ? ['照護人員接手了嗎？'] : [])];

  useEffect(() => {
    if (open && (!isElder || window.matchMedia('(pointer: fine)').matches)) input.current?.focus();
  }, [open, isElder]);
  useEffect(() => { if (open && history.current) history.current.scrollTop = history.current.scrollHeight; }, [messages, open]);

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
    if (!cleaned || busy) return;
    setBusy(true);
    setError('');
    setMessages((items) => [...items.slice(-13), { kind: 'mine', message: cleaned }]);
    try {
      const { reply, intent } = await post<ChatResult>('/api/chat', { message: cleaned });
      setMessages((items) => [...items, { kind: 'helper', message: reply, intent }]);
    } catch (problem) {
      if (!onAccessLost(problem)) setError(problemText(problem));
    } finally {
      setBusy(false);
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (query.trim()) {
      void ask(query);
      setQuery('');
    }
  }

  return (
    <div className="assistant-float">
      {open && (
        <section role="dialog" aria-labelledby="chat-title" className={isElder ? 'chat-panel chat-panel--elder' : 'chat-panel'} onKeyDown={(event) => { if (event.key === 'Escape') close(); }}>
          <header className="chat-panel__header">
            <span className="chat-avatar"><Icon name="chat" size={22} /></span>
            <div>
              <h2 id="chat-title">照護小幫手</h2>
              <p>{isElder ? '陪你聊天、查提醒和運動紀錄' : session
                ? `正在查看 ${person}・${session.date} ${session.time}・${session.id}` : `正在查看 ${person}的照護進度`}</p>
            </div>
            <button className="icon-button" type="button" aria-label="關閉照護小幫手" onClick={close}><Icon name="close" size={20} /></button>
          </header>
          <div className="chat-panel__messages" ref={history} role="log" aria-live="polite" aria-relevant="additions">
            {messages.map((entry, index) => (
              <div key={index}>
                <p className={'chat-bubble chat-bubble--' + entry.kind}>{entry.message}</p>
                {entry.intent && followLabel[entry.intent] && (
                  <button type="button" className="text-button" onClick={() => onFollow(entry.intent!)}>{followLabel[entry.intent]}</button>
                )}
              </div>
            ))}
            {busy && <p className="chat-bubble chat-bubble--helper">正在回覆…</p>}
          </div>
          <div className="chat-panel__prompts">{prompts.map((prompt) => <button type="button" key={prompt} disabled={busy} onClick={() => void ask(prompt)}>{prompt}</button>)}</div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <form onSubmit={send} className="chat-panel__form">
            <input ref={input} aria-label={isElder ? '想說的話' : '想查詢的內容'} value={query} onChange={(event) => setQuery(event.target.value)} maxLength={120} placeholder={isElder ? '想聊什麼呢？' : '輸入想查詢的問題'} />
            <button type="submit" className="button button--primary" disabled={busy || !query.trim()} aria-label="送出問題"><Icon name="arrow" size={21} /></button>
          </form>
        </section>
      )}
      <button ref={launcher} className="chat-launcher" type="button" aria-label={open ? '收起小幫手' : '照護小幫手'} aria-expanded={open} onClick={() => open ? close() : openPanel()}>
        <Icon name={open ? 'close' : 'chat'} size={24} /><span>{open ? '收起小幫手' : '照護小幫手'}</span>
      </button>
    </div>
  );
}
