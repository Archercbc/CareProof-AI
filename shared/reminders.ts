export const reminderKinds = ['water', 'exercise', 'medication'] as const;
export type Reminder = { kind: typeof reminderKinds[number]; time: string };
export type ReminderDraft = { kind: Reminder['kind']; time: string | null };
export type PhoneSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
export type ReminderSettings = { reminders: Reminder[]; publicKey: string | null };

// 每天的提醒時間一律採台灣時間。吃藥時間由本人依藥袋或醫囑設定。
export const defaultReminders: Reminder[] = [
  { kind: 'water', time: '10:00' },
  { kind: 'exercise', time: '16:00' },
];
export const reminderLimit = 12;
export const reminderCopy = {
  water: { label: '喝水', title: '喝水時間到了', body: '休息一下，記得按平時的安排補充水分。' },
  exercise: { label: '運動', title: '看看今天的運動', body: '打開今天的運動安排，看看還有哪些活動。' },
  medication: { label: '吃藥', title: '用藥時間提醒', body: '請對照藥袋和用藥紀錄，確認這次的安排。' },
};
