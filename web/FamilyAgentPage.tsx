import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { AuthorizedSnapshot } from '../shared/access.js';
import { answerFamilyQuestion, familyAgentReport, type FamilyAnswer, type FamilyNotice, type FamilyNotification } from '../shared/familyAgent.js';
import { Badge, CardTitle, displayTime } from './ui';
import './family-agent.css';

const noticeTone: Record<FamilyNotice, 'red' | 'amber' | 'neutral'> = { urgent: 'red', watch: 'amber', info: 'neutral' };
const noticeLabels: Record<FamilyNotice, string> = { urgent: '安全事件', watch: '需留意', info: '近況' };
type Turn = { id: number; question: string; answer: FamilyAnswer };

function EventCard({ note, waiting = false }: { note: FamilyNotification; waiting?: boolean }) {
  return (
    <article className={`family-note family-note--${note.level}`}>
      <div className="family-note__meta">
        <Badge tone={noticeTone[note.level]}>{waiting ? '求助待接手' : noticeLabels[note.level]}</Badge>
        {note.time && <time dateTime={note.time}>{displayTime(note.time.slice(0, 16))}</time>}
      </div>
      <h3>{note.title}</h3>
      <p>{note.message}</p>
      <div className="family-note__suggestion"><strong>可以這樣做</strong><p>{note.suggestion}</p></div>
    </article>
  );
}

export function FamilyAgentPage({ snapshot, preferences }: { snapshot: AuthorizedSnapshot; preferences: ReactNode }) {
  const report = useMemo(() => familyAgentReport(snapshot), [snapshot]);
  const call = /(奶奶|爺爺|伯伯|阿姨)$/.exec(snapshot.person.name)?.[1] ?? snapshot.person.name;
  const hasExercise = report.input.sessionCount > 0;
  const hasCareStatus = snapshot.familyCanViewCareStatus === true;
  const quickQuestions = [
    ...(hasExercise ? [
      `${call}最近一次為什麼停下來？`,
      '上週有沒有類似的情況？',
      '本週運動了幾次？',
    ] : []),
    ...(hasCareStatus ? ['照護人員接手了嗎？'] : []),
  ];
  const topic = hasExercise
    ? hasCareStatus ? '可以問運動、事件和照護進度，也可以直接輸入日期。' : '可以問運動和事件，也可以直接輸入日期。'
    : hasCareStatus ? '可以問照護人員有沒有接手，或是否已回訪。' : '可以了解目前已分享的事件。';
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const { notifications, recentSummary } = report;
  const pendingHelp = snapshot.help?.status === 'notified';
  const focus = (pendingHelp ? notifications.find((note) => note.id === 'FN-help') : undefined)
    ?? notifications.find((note) => note.level === 'urgent' && note.time.slice(0, 10) >= recentSummary.from)
    ?? notifications[0];
  const history = notifications.filter((note) => note.id !== focus?.id);
  const nextCare = snapshot.help?.status === 'accepted'
    ? '先前的求助已由居服員接手。'
    : '照護待辦有進展時，會在這裡更新。';

  const ask = (question: string) => {
    const text = question.trim();
    if (!text) return;
    setTurns((list) => [...list, { id: list.length + 1, question: text, answer: answerFamilyQuestion(text, snapshot) }]);
    setDraft('');
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    ask(draft);
  };

  return (
    <div className="dashboard-stack family-agent">
      <div className="dashboard-grid dashboard-grid--two">
        <section className="card">
          <CardTitle title="先看需要留意的事" detail={recentSummary.to ? `運動紀錄截至 ${displayTime(recentSummary.to)}` : undefined} icon="help" />
          {focus ? <EventCard note={focus} waiting={pendingHelp && focus.id === 'FN-help'} /> : <p className="status-message">目前沒有可顯示的事件紀錄。</p>}
          {hasCareStatus && !pendingHelp && <div className="family-agent__care">
            <h3>照護進度</h3>
            <p>{recentSummary.careProgress ? `${recentSummary.careProgress}。` : nextCare}</p>
          </div>}
        </section>

        <section className="card">
          <CardTitle title="問家人的近況" detail={topic} icon="chat" />
          <ol className="family-agent__chat" aria-live="polite" aria-label="對話">
            {turns.map((turn) => (
              <li key={turn.id}>
                <div className="family-chat__question">{turn.question}</div>
                <div className="family-chat__answer">
                  {turn.answer.reply}
                  {turn.answer.sources.length > 0 && <details className="family-agent__sources">
                    <summary>查看紀錄依據</summary>
                    <small>{turn.answer.sources.join('、')}</small>
                  </details>}
                </div>
              </li>
            ))}
          </ol>
          <div className="family-agent__chips" role="group" aria-label="建議問題">
            {quickQuestions.map((question) => (
              <button key={question} type="button" className="button button--outline" onClick={() => ask(question)}>{question}</button>
            ))}
          </div>
          <form className="family-agent__form" onSubmit={submit}>
            <label className="field">
              <input aria-label="想問的事" maxLength={250} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={hasExercise ? '例如 11/18 發生什麼事' : '輸入你的問題'} />
            </label>
            <button type="submit" className="button button--primary" disabled={!draft.trim()}>送出</button>
          </form>
        </section>
      </div>

      {preferences}
      {history.length > 0 && <details className="card family-agent__history">
        <summary>其他站內事件 <Badge>{history.length} 則</Badge></summary>
        <ol className="family-agent__inbox">
          {history.map((note) => <li key={note.id}><EventCard note={note} /></li>)}
        </ol>
      </details>}
    </div>
  );
}
