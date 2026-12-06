import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatResult } from '../shared/access.js';
import { Icon } from './icon';
import { post, problemText } from './client';

type Entry = { message: string; kind: 'helper' | 'mine' };
const starter = { kind: 'helper', message: '你好，我可以幫你查這場運動的完成情形、心率紀錄和照護進度。' } as const;
const prompts = ['這次運動完成了嗎？', '為什麼心率有缺口？', '照護人員接手了嗎？'];

export function Assistant({ open, setOpen, onAccessLost }: {
  open: boolean;
  setOpen: (value: boolean) => void;
  onAccessLost: (error: unknown) => boolean;
}) {
  const [messages, setMessages] = useState<Entry[]>([starter]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);

  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  useEffect(() => { if (open && history.current) history.current.scrollTop = history.current.scrollHeight; }, [messages, open]);

  function close() {
    setOpen(false);
    launcher.current?.focus();
  }

  async function ask(message: string) {
    const cleaned = message.trim();
    if (!cleaned || busy) return;
    setBusy(true);
    setError('');
    setMessages((items) => [...items.slice(-13), { kind: 'mine', message: cleaned }]);
    try {
      const { reply } = await post<ChatResult>('/api/chat', { message: cleaned });
      setMessages((items) => [...items, { kind: 'helper', message: reply }]);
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
        <section role="dialog" aria-labelledby="chat-title" className="chat-panel" onKeyDown={(event) => { if (event.key === 'Escape') close(); }}>
          <header className="chat-panel__header">
            <span className="chat-avatar"><Icon name="chat" size={22} /></span>
            <div><h2 id="chat-title">照護小幫手</h2><p>運動紀錄與照護進度</p></div>
            <button className="icon-button" type="button" aria-label="關閉照護小幫手" onClick={close}><Icon name="close" size={20} /></button>
          </header>
          <div className="chat-panel__messages" ref={history} role="log" aria-live="polite" aria-relevant="additions">
            {messages.map((entry, index) => <p key={index} className={'chat-bubble chat-bubble--' + entry.kind}>{entry.message}</p>)}
            {busy && <p className="chat-bubble chat-bubble--helper">正在查閱紀錄…</p>}
          </div>
          <div className="chat-panel__prompts">{prompts.map((prompt) => <button type="button" key={prompt} disabled={busy} onClick={() => void ask(prompt)}>{prompt}</button>)}</div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <form onSubmit={send} className="chat-panel__form">
            <input ref={input} aria-label="想查詢的內容" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={120} placeholder="輸入想查詢的問題" />
            <button type="submit" className="button button--primary" disabled={busy || !query.trim()} aria-label="送出問題"><Icon name="arrow" size={21} /></button>
          </form>
        </section>
      )}
      <button ref={launcher} className="chat-launcher" type="button" aria-label={open ? '收起小幫手' : '照護小幫手'} aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
        <Icon name={open ? 'close' : 'chat'} size={24} /><span>{open ? '收起小幫手' : '照護小幫手'}</span>
      </button>
    </div>
  );
}
