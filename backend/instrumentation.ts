// 由常駐 Node.js 啟動，重新部署後不必等使用者開啟第一個分頁。
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NEXT_PHASE !== 'phase-production-build') {
    const { startReminderScheduler } = await import('../server/host.js');
    startReminderScheduler();
  }
}
