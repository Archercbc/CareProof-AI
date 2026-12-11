import type { Role } from '../shared/demo.js';
import type { IconName } from './icon';

export type PageId =
  | 'elder-today' | 'elder-history' | 'elder-body' | 'elder-reminders'
  | 'family-overview' | 'family-weekly' | 'family-reminders'
  | 'care-queue' | 'care-safety' | 'care-service'
  | 'coach-sessions' | 'coach-trends' | 'coach-baseline'
  | 'medical-clinical' | 'medical-report' | 'medical-ledger'
  | 'flow' | 'agents' | 'team';

export type PageEntry = { id: PageId; label: string; icon: IconName; title: string; lead: string };

// 每個角色在側邊欄看到的工作頁面
export const rolePages: Record<Role, PageEntry[]> = {
  elder: [
    { id: 'elder-today', label: '今天的運動', icon: 'home', title: '今天的運動', lead: '這場運動了幾分鐘、有沒有沒收到心跳、要不要補充當時情形。' },
    { id: 'elder-reminders', label: '我的提醒', icon: 'help', title: '我的提醒', lead: '依照每天的作息，設定喝水、運動和吃藥時間。' },
    { id: 'elder-history', label: '運動日曆', icon: 'calendar', title: '運動日曆', lead: '這個月每一天動了什麼。' },
    { id: 'elder-body', label: '身體變化', icon: 'body', title: '身體變化', lead: '看看最近的量測，和第一次相比有什麼變化。' },
  ],
  family: [
    { id: 'family-overview', label: '家人近況', icon: 'family', title: '家人近況', lead: '最近是否持續運動、有沒有需要注意的事。' },
    { id: 'family-weekly', label: '本週報告', icon: 'file', title: '本週報告', lead: '查看家屬協作 Agent 整理的運動趨勢、歷週紀錄與資料說明。' },
    { id: 'family-reminders', label: '協助提醒', icon: 'clock', title: '協助提醒', lead: '協助長輩設定每天的喝水、運動和吃藥時間。' },
  ],
  care: [
    { id: 'care-queue', label: '照護工作台', icon: 'care', title: '照護工作台', lead: '今天要處理的事、誰接手、何時回訪。' },
    { id: 'care-safety', label: '安全事件', icon: 'stop', title: '安全事件', lead: '停止運動提示與求助，從通知到接手的完整紀錄。' },
    { id: 'care-service', label: '服務紀錄', icon: 'file', title: '服務紀錄與匯出', lead: '整理成可查核的服務紀錄，供核銷或自費評估使用。' },
  ],
  coach: [
    { id: 'coach-sessions', label: '場次分析', icon: 'pulse', title: '場次分析', lead: '每一場的心率、踏頻、功率與阻力。' },
    { id: 'coach-trends', label: '趨勢與負荷', icon: 'coach', title: '趨勢與負荷', lead: '運動頻率、強度與同條件下的進步。' },
    { id: 'coach-baseline', label: '前後測', icon: 'body', title: '前測與追蹤', lead: '體組成、握力、心肺與下肢肌力的變化。' },
  ],
  medical: [
    { id: 'medical-clinical', label: '臨床摘要', icon: 'medical', title: '臨床摘要', lead: '運動安排遵從情形、生理反應與安全事件。' },
    { id: 'medical-report', label: '回診報表', icon: 'file', title: '回診專業報表', lead: '依授權範圍自動彙整的臨床回診報告，附資料品質、雙層存證與具名覆核。' },
    { id: 'medical-ledger', label: '來源與版本', icon: 'chain', title: '來源與版本查驗', lead: '每一筆紀錄的來源、處理歷程與雙層驗證。' },
  ],
};

// 所有角色都看得到的特色展示頁
export const showcasePages: PageEntry[] = [
  { id: 'flow', label: '資料怎麼流動', icon: 'flow', title: '從設備到五種角色', lead: '一筆運動紀錄進入系統後，如何被檢查、派工、產生報表並存證。' },
  { id: 'agents', label: 'Agent 活動', icon: 'agent', title: 'Agent 活動紀錄', lead: '哪些工作由 Agent 在規則內自主完成，哪些交給人。' },
];

export const teamPage: PageEntry = { id: 'team', label: '照護團隊', icon: 'shield', title: '照護團隊', lead: '分享對象、範圍與期限。' };

export function findPage(id: PageId) {
  return [...Object.values(rolePages).flat(), ...showcasePages, teamPage].find((page) => page.id === id)!;
}
