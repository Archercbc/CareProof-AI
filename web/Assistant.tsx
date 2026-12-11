import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatResult } from '../shared/access.js';
import { Icon } from './icon';
import { post, problemText } from './client';
import './elder-chat.css';

type Entry = { message: string; kind: 'helper' | 'mine'; intent?: ChatResult['intent'] };
const elderPrompts = ['這場運動怎麼了？', '照護進度', '我的提醒', '陪我聊聊'];
const chatPrompts = ['今天很開心', '有點孤單', '幫我加油', '說個笑話', '我的提醒'];
const followLabel: Partial<Record<ChatResult['intent'], string>> = {
  record: '打開這場紀錄',
  status: '查看照護進度',
  report: '打開回報',
  help: '回到求助',
  reminders: '查看我的提醒',
};

export function Assistant({ onAccessLost, context, onFollow }: {
  onAccessLost: (error: unknown) => boolean;
  context: { person: string; sessionId?: string; when?: string };
  onFollow: (intent: ChatResult['intent']) => void;
}) {
  const [messages, setMessages] = useState<Entry[]>([
    { kind: 'helper', message: `${context.person}，我可以幫你查運動紀錄、看提醒，也可以陪你聊聊。` },
  ]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const prompts = messages.at(-1)?.intent === 'chat' ? chatPrompts : elderPrompts;

  useEffect(() => { if (history.current) history.current.scrollTop = history.current.scrollHeight; }, [messages]);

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
    <section className="card chat-panel chat-panel--page" aria-labelledby="chat-title">
      <header className="chat-panel__header">
        <span className="chat-avatar"><Icon name="chat" size={22} /></span>
        <div>
          <h2 id="chat-title">照護小幫手</h2>
          <p>{context.sessionId ? `正在查看 ${context.person}・${context.when}・${context.sessionId}` : `正在查看 ${context.person}的工作區`}</p>
        </div>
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
        {busy && <p className="chat-bubble chat-bubble--helper">正在查閱紀錄…</p>}
      </div>
      <div className="chat-panel__prompts">{prompts.map((prompt) => <button type="button" key={prompt} disabled={busy} onClick={() => void ask(prompt)}>{prompt}</button>)}</div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <form onSubmit={send} className="chat-panel__form">
        <input ref={input} aria-label="想說的話" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={120} placeholder="想問什麼，或聊聊今天的心情？" />
        <button type="submit" className="button button--primary" disabled={busy || !query.trim()} aria-label="送出問題"><Icon name="arrow" size={21} /></button>
      </form>
    </section>
  );
}
