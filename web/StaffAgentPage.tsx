import { useRef, useState, type FormEvent } from 'react';
import type { AuthorizedSnapshot } from '../shared/access.js';
import { CardTitle } from './ui';

const options = [
  { ask: '下次回訪要先問什麼？', reply: '11/18 她騎到第 11 分鐘說「心跳好快、很喘，沒辦法繼續運動。」先問當時有沒有胸悶、頭暈，再量血壓、血氧和脈搏，並問睡眠、進食、服藥有沒有變化。' },
  { ask: '這是資料不見嗎？', reply: '不是。心跳紀錄是完整的，而且有超過醫療團隊設定的上限，所以設備請她停下來。' },
] as const;

export function StaffAgentPage({ snapshot }: { snapshot: AuthorizedSnapshot }) {
  const mine = snapshot.agentLog.filter((entry) => entry.agent === 'care');
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<{ id: number; ask: string; reply: string }[]>([]);
  const box = useRef<HTMLInputElement>(null);
  const answer = (text: string) => options.find((item) => item.ask === text)?.reply
    ?? '我可以幫你看下次回訪要問什麼，以及這次是不是資料不見。';
  const send = (event?: FormEvent) => {
    event?.preventDefault();
    const ask = draft.trim();
    if (!ask) return;
    setTurns((list) => [...list, { id: list.length + 1, ask, reply: answer(ask) }]);
    setDraft('');
  };
  return (
    <div className="dashboard-stack">
      <section className="card">
        <CardTitle title="居服 Agent 已送出的訊息" icon="agent" />
        {mine.length === 0 ? <p className="status-message">目前沒有新的訊息。</p> : (
          <ul className="session-list">
            {mine.map((entry) => (
              <li key={entry.id}><strong>{entry.title}</strong><small>{entry.detail}</small></li>
            ))}
          </ul>
        )}
      </section>
      <section className="card">
        <CardTitle title="跟居服 Agent 說" icon="chat" />
        <ol className="family-agent__chat" aria-live="polite" aria-label="對話">
          {turns.map((turn) => (
            <li key={turn.id}>
              <div className="family-chat__question"><strong>你：</strong>{turn.ask}</div>
              <div className="family-chat__answer"><strong>居服 Agent：</strong>{turn.reply}</div>
            </li>
          ))}
        </ol>
        <div className="family-agent__chips" role="group" aria-label="快速帶入">
          {options.map((item) => (
            <button key={item.ask} type="button" className="button button--outline" onClick={() => { setDraft(item.ask); box.current?.focus(); }}>{item.ask}</button>
          ))}
        </div>
        <form className="family-agent__form" onSubmit={send}>
          <label className="field">
            <input ref={box} aria-label="想說的話" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="輸入想問的話" />
          </label>
          <button type="submit" className="button button--primary" disabled={!draft.trim()}>送出</button>
        </form>
      </section>
    </div>
  );
}
