import { expect, test } from '@playwright/test';
import type { RelationshipView } from '../shared/access.js';
import type { DemoSnapshot } from '../shared/demo.js';
import { mainNav, openCase, signIn } from './helpers';

test('家屬只有照護進度授權時仍看得到待辦、求助通知，並能詢問進度', async ({ page }) => {
  await page.route('**/api/relationships', async (route) => {
    const team = await (await route.fetch()).json() as RelationshipView;
    const link = team.links.find((item) => item.status === 'active')!;
    link.scopes = ['care-status'];
    link.notifications = true;
    await route.fulfill({ json: team });
  });
  await page.route('**/api/demo', async (route) => {
    const data = await (await route.fetch()).json() as DemoSnapshot;
    await route.fulfill({ json: {
      ...data, familyCanViewCareStatus: true, scenarioSessionId: '', familyReportThrough: '', versionSessionId: '',
      sessions: [], plan: null, alerts: [], intake: [], agentLog: [],
      task: { id: '', status: 'pending', report: '', owner: '', due: '' }, help: { status: 'notified', recipient: '' },
    } });
  });
  await page.route('**/api/chat', (route) => route.fulfill({ json: { intent: 'status', reply: '配戴回報已登記，正在等候居服員接手。' } }));
  await signIn(page, 'family');
  await expect(page.getByText(/本人已回報，正在等照護人員接手/)).toBeVisible();
  await expect(page.getByText(/求助通知已送出，等待照護人員接手/)).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(/等待共享授權|最近的運動|運動分鐘/);
  await page.getByRole('button', { name: '照護小幫手' }).click();
  const chat = page.getByRole('dialog');
  await expect(chat).not.toContainText(/運動|心率|TSX-/);
  await chat.getByRole('button', { name: '照護人員接手了嗎？' }).click();
  await Promise.all([
    page.waitForResponse('**/api/demo'),
    page.waitForResponse('**/api/relationships'),
    chat.getByRole('button', { name: '查看照護進度' }).click(),
  ]);
  await expect(page.getByText(/本人已回報，正在等照護人員接手/)).toBeVisible();
});

test('家屬只有運動摘要授權時不推測照護進度', async ({ page }) => {
  await page.route('**/api/demo', async (route) => {
    const data = await (await route.fetch()).json() as DemoSnapshot;
    await route.fulfill({ json: { ...data, familyCanViewCareStatus: false, alerts: [], agentLog: [], task: null } });
  });
  await signIn(page, 'family');
  await expect(page.getByRole('heading', { name: /王奶奶這週/ })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(/尚未有回報|沒有待處理的照護事項/);
  await page.getByRole('button', { name: '照護小幫手' }).click();
  const chat = page.getByRole('dialog');
  await expect(chat.getByRole('button', { name: '這次運動完成了嗎？' })).toBeVisible();
  await expect(chat).not.toContainText(/照護進度|照護人員接手/);
});

test('同一天先登下午再補登早上，最近運動、缺測與週報都以實際時間排序', async ({ page }) => {
  await page.route('**/api/demo', async (route) => {
    const data = await (await route.fetch()).json() as DemoSnapshot;
    const base = data.sessions.find(({ id }) => id === data.scenarioSessionId)!;
    const date = '2026-12-08';
    data.sessions = [
      { ...base, id: 'am', date, time: '07:15', durationMinutes: 13, gap: null, missingMinutes: 0 },
      { ...base, id: 'pm', date, time: '16:15', durationMinutes: 38, gap: { fromMinute: 0, toMinute: 38 }, missingMinutes: 38 },
    ];
    data.scenarioSessionId = 'am';
    data.familyReportThrough = date;
    await route.fulfill({ json: data });
  });
  await signIn(page, 'family');
  await expect(page.locator('.family-hero__sub')).toContainText(/最近一次是.*38 分鐘/);
  await expect(page.getByText(/這場 38 分鐘沒收到心跳/)).toBeVisible();
  await Promise.all([
    page.waitForResponse('**/api/demo'),
    mainNav(page).getByRole('button', { name: '本週報告' }).click(),
  ]);
  await expect(page.locator('.family-report__facts')).toContainText('51 分鐘');
  await expect(page.locator('.family-report__activity li').first()).toContainText('16:15');
});

test('教練查看跨期紀錄時，計畫前的週次保留運動量且不套用目前目標', async ({ page }) => {
  await signIn(page, 'coach');
  await openCase(page, '王奶奶');
  await mainNav(page).getByRole('button', { name: '趨勢與負荷' }).click();
  const columns = page.locator('.dose-chart__col');
  const old = columns.filter({ hasText: '10/19' });
  await expect(old).toContainText('4 次・53 分');
  await expect(old).toContainText('計畫前');
  await expect(old.locator('.dose-chart__target')).toHaveCount(0);
  await expect(columns.filter({ hasText: '11/02' })).toContainText('4 / 4 次');
});

test('家屬回看歷史週報，數字、場次和 Agent 資料說明會一起切換', async ({ page }) => {
  await signIn(page, 'family');
  await mainNav(page).getByRole('button', { name: '本週報告' }).click();
  const picker = page.getByRole('combobox', { name: '選擇週報' });
  const current = await picker.inputValue();
  await picker.selectOption('2026-10-19');
  const facts = page.locator('.family-report__facts');
  await expect(facts).toContainText('4 次');
  await expect(facts).toContainText('53 分鐘');
  await expect(page.getByText(/心跳共缺測 3 分鐘/)).toBeVisible();
  await expect(page.getByText(/TSX-H006/)).toBeVisible();
  await expect(page.getByText(/TSX-012/)).toHaveCount(0);
  await page.getByText('資料說明與計算方式').click();
  await expect(page.getByText(/每筆運動紀錄算一次/)).toBeVisible();
  await picker.selectOption('2026-11-09');
  await expect(facts).toContainText('76 分鐘');
  await expect(page.getByText(/TSX-H006/)).toHaveCount(0);
  await page.getByRole('button', { name: '回到本週' }).click();
  await expect(picker).toHaveValue(current);
});

test('王奶奶能單獨關閉及恢復家屬協助提醒，不影響週報分享', async ({ page, browser, baseURL }) => {
  const elder = await browser.newPage({ baseURL });
  await signIn(elder, 'elder');
  await mainNav(elder).getByRole('button', { name: '照護團隊' }).click();
  const permission = elder.getByRole('checkbox', { name: /協助設定提醒/ });
  await expect(permission).toBeChecked();
  await signIn(page, 'family');
  const reminders = mainNav(page).getByRole('button', { name: '協助提醒' });
  try {
    await permission.click();
    await expect(permission).not.toBeChecked();
    await expect(elder.getByRole('status').filter({ hasText: /已關閉.*提醒設定權限/ })).toBeVisible();
    await reminders.click();
    await expect(page.getByRole('heading', { name: '需要長輩同意' })).toBeVisible();
    await expect(page.getByRole('button', { name: '新增喝水時間' })).toHaveCount(0);
    await mainNav(page).getByRole('button', { name: '本週報告' }).click();
    await expect(page.getByRole('combobox', { name: '選擇週報' })).toBeVisible();
  } finally {
    if (!await permission.isChecked()) {
      await permission.click();
      await expect(permission).toBeChecked();
      await expect(elder.getByRole('status').filter({ hasText: /已允許.*協助設定提醒/ })).toBeVisible();
    }
    await elder.close();
  }
  await reminders.click();
  await expect(page.getByRole('button', { name: '新增喝水時間' })).toBeVisible();
});
