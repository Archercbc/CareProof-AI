import type { ChatResult } from '../shared/access.js';
import { reminderCopy, type Reminder, type ReminderDraft } from '../shared/reminders.js';

const kindWords: Record<Reminder['kind'], RegExp> = {
  water: /喝水|補水|飲水/,
  exercise: /去(?:做)?運動|做運動|運動/,
  medication: /吃藥|用藥|服藥/,
};
const daypart = /凌晨|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|晚間|深夜/;
const numeral = '[0-9零〇一二兩三四五六七八九十]+';
const clock = new RegExp(`(${daypart.source})?(${numeral})(?::([0-9]+)|[點時]鐘?(半|一刻|三刻|${numeral}分?)?整?)`, 'g');
const clockOnly = new RegExp(`^${clock.source}$`);
const changeTime = /^(?:請|麻煩)?(?:幫我)?(?:把?時間)?(?:改成|改到|改為|換成|調整到|調整為)/;

function clockNumber(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const digits = text.replace(/[〇兩]/g, (char) => char === '〇' ? '零' : '二')
    .replace(/[零一二三四五六七八九]/g, (char) => String('零一二三四五六七八九'.indexOf(char)));
  const tens = /^(\d?)十(\d?)$/.exec(digits);
  return tens ? Number(tens[1] || 1) * 10 + Number(tens[2] || 0) : Number(digits);
}

function hourOfDay(hour: number, period: string | undefined, digital: boolean): number | null {
  if (!Number.isInteger(hour) || hour > 23) return null;
  // 「九點」可能是上午或晚上；以冒號輸入的時間則使用 24 小時制。
  if (!period) return digital || hour === 0 || hour > 12 ? hour : null;
  if (period === '中午') {
    if (hour >= 11 && hour <= 13) return hour;
    return hour === 1 ? 13 : null;
  }
  if (period === '深夜') {
    if (hour === 12) return 0;
    if (hour <= 3 || hour >= 22) return hour;
    return hour === 10 || hour === 11 ? hour + 12 : null;
  }
  if (/下午|傍晚|晚上|晚間/.test(period)) {
    if (hour === 12) return period === '下午' ? 12 : period === '傍晚' ? null : 0;
    const value = hour > 0 && hour < 12 ? hour + 12 : hour;
    if (period === '下午') return value >= 13 && value <= 18 ? value : null;
    if (period === '傍晚') return value >= 16 && value <= 20 ? value : null;
    return value >= 17 ? value : null;
  }
  if (period === '凌晨') return hour === 12 ? 0 : hour <= 5 ? hour : null;
  if (period === '清晨' || period === '早晨') return hour >= 4 && hour <= 9 ? hour : null;
  if (period === '早上') return hour >= 4 && hour < 12 ? hour : null;
  return hour === 12 ? 0 : hour < 12 ? hour : null; // 上午
}

function clockTime(match: RegExpMatchArray): string | null {
  const [, period, hourText, digits, spoken] = match;
  const hour = hourOfDay(clockNumber(hourText), period, digits !== undefined);
  const quarters: Record<string, number> = { 半: 30, 一刻: 15, 三刻: 45 };
  const minute = digits !== undefined ? Number(digits) : quarters[spoken] ?? clockNumber(spoken?.replace(/分$/, '') || '0');
  if (hour === null || !Number.isInteger(minute) || minute > 59) return null;
  return [hour, minute].map((value) => String(value).padStart(2, '0')).join(':');
}

function confirmation(kind: Reminder['kind'], time: string | null): ChatResult {
  const label = reminderCopy[kind].label;
  return {
    intent: 'reminders',
    reply: (time ? `要每天 ${time} 提醒你${label}嗎？` : `請選擇每天提醒你${label}的時間。`) +
      (kind === 'medication' ? '吃藥時間請依藥袋或醫囑。' : ''),
    reminderDraft: { kind, time },
  };
}

/** 聊天只建立或修改每日單一時刻的草稿，確認卡才呼叫提醒儲存端點。 */
export function proposeReminder(message: string, pending?: ReminderDraft): ChatResult | undefined {
  const text = message.normalize('NFKC').replace(/\s+/g, '')
    .replace(/[,、。.!~]*(?:謝謝[你您]?|喔|哦|唷)?[。.!~]*$/, '');
  if (pending) {
    const match = clockOnly.exec(text.replace(changeTime, ''));
    if (match) {
      const time = clockTime(match);
      if (time) return confirmation(pending.kind, time);
    }
    if (match || changeTime.test(text)) {
      return { intent: 'chat', reply: '原來的提醒草稿已保留。請再說一次時段與時間，或直接修改確認卡上的時間。' };
    }
  }
  if (!/提醒|通知/.test(text)) return;
  const kinds = (Object.keys(kindWords) as Reminder['kind'][]).filter((kind) => kindWords[kind].test(text));
  if (!kinds.length) return;
  const times = [...text.matchAll(clock)];
  const politeRequest = /(?:可以|能否|能不能|可不可以|可否|麻煩|請幫我|請你).*(?:提醒我|通知我|幫我設)|(?:提醒我|通知我).*可以嗎/.test(text);
  if (/^請問|[?嗎呢]|是不是|是否|有沒有/.test(text) && !politeRequest) return;
  const asksToSet = /提醒我|通知我|設定|設置|新增|建立|安排/.test(text);
  const wantsAdd = asksToSet || text.includes('幫我')
    || (times.length > 0 && !/我的|(?:提醒|通知)在/.test(text));
  if (!wantsAdd || /取消|移除|刪除|修改|更改|改成|改到|查|哪些|何時|幾點|什麼時候|不[要用必]|別提醒/.test(text)) return;
  if (kinds.length > 1 || times.length > 1 || /明天|今天|後天|每週|每周|星期|禮拜|小時後|分鐘後|一次性|只提醒/.test(text)) {
    if (!asksToSet) return;
    return { intent: 'reminders', reply: '這裡一次可新增一個每天重複的提醒。請告訴我項目和時間，例如「每天早上九點提醒我喝水」。' };
  }
  const kind = kinds[0];
  // 只接受設定請求中的用語。未理解的藥量、日期、條件或其他人的姓名一律不帶入草稿。
  const withoutClock = text.replace(clock, '');
  const remainder = withoutClock.replace(kindWords[kind], '').replace(daypart, '')
    .replace(/每天|每日|天天|可不可以|可以|能不能|能否|可否|請問|請你|麻煩你?|幫忙|幫我|我想|想要|請|幫|我|要|在|新增|增加|設定|設置|建立|安排|設|一個|個|提醒|通知|記得|一下|時間|的|嗎|[，,、。.!?！～~]/g, '');
  if (remainder) return;

  // 時段和鐘點分開說或給了兩個時段時，避免把「晚上」一律解作前方鐘點的時段。
  const time = times.length && !daypart.test(withoutClock)
    ? clockTime(times[0]) : null;
  return confirmation(kind, time);
}
