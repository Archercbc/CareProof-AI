import { expect, test } from '@playwright/test';
import type { DemoSnapshot } from '../shared/demo.js';
import { expectWorkspace, mainNav, signIn } from './helpers';

test('長輩可從六張量測卡查看對應的臨床指標與生活說明', async ({ page }) => {
  await signIn(page, 'elder');
  await mainNav(page).getByRole('button', { name: '身體變化', exact: true }).click();

  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: '臨床指標報告', exact: true })).toBeVisible();
  const cards = main.locator('article.body-measure');
  await expect(cards).toHaveCount(6);

  const topics = [
    { target: '#body-strength', measures: ['手的握力', '從椅子站起來', '肌肉量'], everyday: /瓶蓋|買菜|菜籃|提菜|起身|從椅子/, summary: '握力多了 1.7 公斤，30 秒內多站起 3 次。' },
    { target: '#body-metabolism', measures: ['心肺耐力', '體脂肪比例'], everyday: /散步|樓梯|走路|走到|走一段|市場/, summary: '這次測到的心肺耐力比第一次高。' },
    { target: '#body-heart', measures: ['休息時的心跳'], everyday: /走路|走同一段|喘|腳腫/, summary: '休息心跳每分鐘少了 4 下。' },
  ];
  for (const { target, measures, everyday, summary } of topics) {
    const section = main.locator(target);
    for (const name of measures) {
      const card = cards.filter({ has: page.getByRole('heading', { name, exact: true }) });
      const link = card.getByRole('link');
      await expect(link).toHaveAttribute('href', target);
      await link.click();
      await expect(page).toHaveURL(new RegExp(target + '$'));
      await expect(section).toBeInViewport();
    }
    const disclosure = section.locator('summary', { hasText: '量測數字與說明' });
    const scene = section.getByRole('img');
    await expect(scene).toHaveAccessibleName(/奶奶/);
    await expect.poll(() => scene.evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const table = section.getByRole('table');
    await expect(table).toBeHidden();
    await expect(section.locator('.body-report__summary')).toHaveText(summary);
    await expect(section).toContainText(everyday, { useInnerText: true });
    await disclosure.click();
    await expect(table).toBeVisible();
    await expect(section.locator('details').getByRole('link')).toBeVisible();
    for (const name of measures) {
      const card = cards.filter({ has: page.getByRole('heading', { name, exact: true }) });
      const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
      const readings = await card.locator('dd').allTextContents();
      await expect(row.getByRole('cell')).toHaveText(readings.map((reading) => reading.trim()));
    }
    await disclosure.click();
    await expect(table).toBeHidden();
  }
  await expectWorkspace(page, 'elder');
});

test('指標下降、持平或缺值時顯示對應的變化', async ({ page }) => {
  await page.route('**/api/demo', async (route) => {
    const data = await (await route.fetch()).json() as DemoSnapshot;
    const [first, latest] = data.baselines;
    await route.fulfill({ json: { ...data, baselines: [first, {
      ...latest, gripKg: first.gripKg - 2, sitToStand: first.sitToStand, vo2max: first.vo2max, restingBpm: null,
    }] } });
  });
  await signIn(page, 'elder');
  await mainNav(page).getByRole('button', { name: '身體變化', exact: true }).click();
  await expect(page.locator('#body-strength .body-report__summary')).toHaveText('握力少了 2 公斤，30 秒內站起來的次數和第一次一樣。');
  await expect(page.locator('#body-metabolism .body-report__summary')).toHaveText('心肺耐力和第一次一樣。');
  await expect(page.locator('#body-heart .body-report__summary')).toHaveText('休息心跳資料不足，暫時無法比較。');
  await page.unrouteAll({ behavior: 'wait' });
});
