import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import type { Account, AuthSession, AuthorizedSnapshot, CaseSummary, ChatResult, RelationshipView, ShareDays } from '../shared/access.js';
import type { ActionRequest, ApiError, Role, VerifyMode, VerifyResult } from '../shared/demo.js';
import { createApp } from './app.js';

const note = '手環好像鬆了';
const day = 24 * 60 * 60 * 1000;
const passwords: Record<Role, string> = {
  elder: 'Elder@CareProof26',
  family: 'Family@CareProof26',
  care: 'Care@CareProof26',
  coach: 'Coach@CareProof26',
  medical: 'Medical@CareProof26',
};

async function fixture(t: TestContext, now?: () => number) {
  const server = createApp({ now }).listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/api';

  async function raw(path: string, body?: unknown, cookie?: string) {
    const headers = new Headers();
    if (cookie) headers.set('Cookie', cookie);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: JSON.stringify(body),
    });
  }

  async function json<T>(path: string, body?: unknown, status = 200, cookie?: string): Promise<T> {
    const response = await raw(path, body, cookie);
    assert.equal(response.status, status, path + ' HTTP 狀態');
    return await response.json() as T;
  }

  async function login(role: Role) {
    const response = await raw('/auth/login', { username: role, password: passwords[role] });
    assert.equal(response.status, 200);
    const setCookie = response.headers.get('Set-Cookie');
    assert(setCookie);
    const cookie = setCookie.split(';')[0];
    const { account } = await response.json() as AuthSession;
    assert(account);
    return {
      account: account as Account,
      setCookie,
      cookie,
      request: <T>(path: string, body?: unknown, status = 200) => json<T>(path, body, status, cookie),
      snapshot: () => json<AuthorizedSnapshot>('/demo', undefined, 200, cookie),
      relationships: () => json<RelationshipView>('/relationships', undefined, 200, cookie),
      action: (body: ActionRequest) => json<AuthorizedSnapshot>('/actions', body, 200, cookie),
      verify: (versionId: string, mode: VerifyMode) =>
        json<VerifyResult>('/verify', { role, versionId, mode }, 200, cookie),
    };
  }

  return { raw, json, login };
}

type Client = Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['login']>>;

async function caseIds(client: Client) {
  const { cases } = await client.request<{ cases: CaseSummary[] }>('/cases');
  return cases.map((item) => item.id);
}

async function invite(elder: Client, accountId: string, days: ShareDays = 7) {
  const relationships = await elder.request<RelationshipView>('/relationships/invite', { accountId, days });
  const created = relationships.invitations.find(({ code }) => code);
  assert(created?.code);
  return { ...created, code: created.code };
}

async function connect(elder: Client, other: Client, notifications = false) {
  const { code } = await invite(elder, other.account.id);
  return other.request<RelationshipView>('/relationships/accept', { code, notifications });
}

test('登入核對帳密與 Cookie，登出立即解除原有會話', async (t) => {
  const api = await fixture(t);
  assert.deepEqual(await api.json<AuthSession>('/auth/session'), { account: null });
  await api.json<ApiError>('/auth/login', { username: 'elder', password: '錯誤密碼' }, 401);
  await api.json<ApiError>('/demo', undefined, 401);
  await api.json<ApiError>('/actions', { role: 'elder', action: 'help' }, 401);
  const elder = await api.login('elder');
  assert.equal(elder.account.role, 'elder');
  assert.match(elder.setCookie, /HttpOnly/i);
  assert.match(elder.setCookie, /SameSite=Strict/i);
  assert.equal((await elder.request<AuthSession>('/auth/session')).account?.id, elder.account.id);
  assert.deepEqual(await elder.request<AuthSession>('/auth/logout', {}), { account: null });
  await elder.request<ApiError>('/demo', undefined, 401);
});

test('展示模式切換角色需先登入，切換後依新帳號授權讀取', async (t) => {
  const api = await fixture(t);
  await api.json<ApiError>('/auth/demo-switch', { role: 'coach' }, 401);
  const elder = await api.login('elder');
  await elder.request<ApiError>('/auth/demo-switch', { role: 'admin' }, 400);
  const response = await api.raw('/auth/demo-switch', { role: 'family' }, elder.cookie);
  assert.equal(response.status, 200);
  const cookie = response.headers.get('Set-Cookie')?.split(';')[0];
  assert(cookie);
  assert.equal((await response.json() as AuthSession).account?.role, 'family');
  await api.json<ApiError>('/demo', undefined, 401, elder.cookie);
  const snapshot = await api.json<AuthorizedSnapshot>('/demo', undefined, 200, cookie);
  assert(snapshot.sessions.every(({ samples }) => samples.length === 0));
  const medical = await api.raw('/auth/demo-switch', { role: 'medical' }, cookie);
  await api.json<ApiError>('/demo', undefined, 403, medical.headers.get('Set-Cookie')?.split(';')[0]);
});

test('關閉展示模式時無法切換角色', async (t) => {
  const server = createApp({ demoSwitch: false }).listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const response = await fetch('http://127.0.0.1:' + address.port + '/api/auth/demo-switch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'care' }),
  });
  assert.equal(response.status, 404);
});

test('點名邀請綁定帳號，接收後可明確撤回', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const medical = await api.login('medical');
  const family = await api.login('family');
  await medical.request<ApiError>('/demo', undefined, 403);
  await medical.request<ApiError>('/verify', { role: 'medical', versionId: 'v1', mode: 'original' }, 403);
  await family.request<ApiError>('/relationships/invite', { accountId: 'medical', days: 30 }, 403);
  await elder.request<ApiError>('/relationships/invite', { accountId: 'other-provider', days: 30 }, 404);

  const invitation = await invite(elder, medical.account.id);
  assert.deepEqual(await caseIds(medical), ['CP-003', 'CP-004']);
  assert.equal(invitation.account.id, medical.account.id);
  assert.equal(invitation.days, 7);
  assert.equal(invitation.caseId, 'CP-001');
  await family.request<ApiError>('/relationships/accept', { code: invitation.code }, 403);

  const accepted = await medical.request<RelationshipView>('/relationships/accept', { code: invitation.code });
  assert.deepEqual(await caseIds(medical), ['CP-001', 'CP-003', 'CP-004']);
  assert.equal(accepted.directory.length, 0);
  const link = accepted.links.find((item) => item.account.id === medical.account.id);
  assert.equal(link?.status, 'active');
  assert.equal(Date.parse(link.expiresAt) - Date.parse(link.grantedAt), 7 * day);
  assert.equal((await medical.snapshot()).versions.length, 1);
  await medical.request<ApiError>('/relationships/accept', { code: invitation.code }, 409);

  const revoke = await elder.request<RelationshipView>('/relationships/revoke', { linkId: link.id });
  assert.deepEqual(await caseIds(medical), ['CP-003', 'CP-004']);
  assert.equal(revoke.links.find((item) => item.id === link.id)?.status, 'revoked');
  await medical.request<ApiError>('/demo', undefined, 403);
});

test('邀請與授權各自到期，有效登入無法讀取逾期個案', async (t) => {
  let time = Date.parse('2026-12-06T14:00:00+08:00');
  const api = await fixture(t, () => time);
  const elder = await api.login('elder');
  const medical = await api.login('medical');
  const first = await invite(elder, medical.account.id);
  time = Date.parse(first.expiresAt) + 1;
  await medical.request<ApiError>('/relationships/accept', { code: first.code }, 409);

  const accepted = await connect(elder, medical);
  const active = accepted.links.find((item) => item.status === 'active');
  assert(active);
  time = Date.parse(active.expiresAt) + 1;
  assert.deepEqual(await medical.request<AuthSession>('/auth/session'), { account: null });
  const renewed = await api.login('medical');
  await renewed.request<ApiError>('/demo', undefined, 403);
  assert.deepEqual(await caseIds(renewed), ['CP-003', 'CP-004']);
  time += 30 * day;
  assert.deepEqual(await caseIds(await api.login('medical')), []);
});

test('專業帳號只收到可開啟的長輩卡片，未授權者不得查閱名單或個案', async (t) => {
  const api = await fixture(t);
  await api.json<ApiError>('/cases', undefined, 401);
  for (const role of ['elder', 'family'] as const) {
    const client = await api.login(role);
    await client.request<ApiError>('/cases', undefined, 403);
    await client.request<ApiError>('/demo?caseId=CP-002', undefined, 403);
  }

  const expected = {
    care: ['CP-001', 'CP-002', 'CP-003'],
    coach: ['CP-001', 'CP-002', 'CP-004'],
    medical: ['CP-003', 'CP-004'],
  };
  for (const role of ['care', 'coach', 'medical'] as const) {
    const client = await api.login(role);
    const { cases } = await client.request<{ cases: CaseSummary[] }>('/cases');
    assert.deepEqual(cases.map(({ id }) => id), expected[role]);
    for (const card of cases) {
      const { person } = await client.request<AuthorizedSnapshot>('/demo?caseId=' + card.id);
      assert.deepEqual(card, { id: person.id, name: person.name, age: person.age });
    }
    for (const id of ['CP-001', 'CP-002', 'CP-003', 'CP-004'].filter((id) => !expected[role].includes(id))) {
      await client.request<ApiError>('/demo?caseId=' + id, undefined, 403);
      await client.request<ApiError>('/relationships?caseId=' + id, undefined, 403);
    }
  }
});

test('個案的照護關係、醫療查驗與具名查閱紀錄各自獨立', async (t) => {
  const api = await fixture(t);
  const medical = await api.login('medical');
  const elder = await api.login('elder');
  const team = await medical.request<RelationshipView>('/relationships?caseId=CP-003');
  assert.deepEqual(team.links.map(({ caseId, account }) => [caseId, account.id]), [['CP-003', 'medical']]);
  await elder.request<ApiError>('/relationships/revoke', { linkId: team.links[0].id }, 404);
  const family = await api.login('family');
  await family.request<ApiError>('/relationships/notifications?caseId=CP-003', { enabled: true }, 403);
  assert.equal((await family.relationships()).links[0].notifications, false);
  const review = { versionId: 'v1', note: '已查閱林阿姨的運動紀錄。' };
  await medical.request<ApiError>('/reviews?caseId=CP-001', review, 403);
  const verified = await medical.request<VerifyResult>('/verify?caseId=CP-003', { versionId: 'v1', mode: 'original' });
  assert.ok(verified.sourceValid && verified.versionValid);
  await medical.request<AuthorizedSnapshot>('/reviews?caseId=CP-003', review);
  const saved = await medical.request<AuthorizedSnapshot>('/demo?caseId=CP-003');
  const other = await medical.request<AuthorizedSnapshot>('/demo?caseId=CP-004');
  assert.equal(saved.reviews?.[0]?.note, review.note);
  assert.deepEqual(other.reviews, []);
  assert.notEqual(saved.versions[0].sourceDigest, other.versions[0].sourceDigest);
});

test('保留運動時間與心率缺口，教練可查逐分鐘資料', async (t) => {
  const api = await fixture(t);
  const coach = await api.login('coach');
  const snapshot = await coach.snapshot();
  assert.equal(snapshot.sessions.length, 13);
  assert.equal(snapshot.task, null);
  assert.equal(snapshot.help, null);
  assert.deepEqual(snapshot.timeline, []);
  assert.deepEqual(snapshot.versions, []);
  const target = snapshot.sessions.find((session) => session.id === snapshot.scenarioSessionId);
  assert(target);
  assert.equal(target.durationMinutes, 20);
  assert.equal(target.missingMinutes, 4);
  assert.deepEqual(target.gap, { fromMinute: 8, toMinute: 12 });
  assert.deepEqual(target.samples.filter(({ bpm }) => bpm === null).map(({ minute }) => minute), [8, 9, 10, 11]);
  assert.equal(typeof target.samples.find(({ minute }) => minute === 12)?.bpm, 'number');
  assert(snapshot.sessions.some((session) => session.id === snapshot.followUpSessionId));
  // 手環缺測時，訓練台的踏頻與功率仍保留
  assert(target.samples.filter(({ bpm }) => bpm === null).every(({ rpm, watts }) => rpm !== null && watts !== null));
  assert.deepEqual(new Set(snapshot.sessions.map(({ equipment }) => equipment)), new Set(['cycle', 'arm', 'strength']));
  assert(snapshot.sessions.some(({ strength }) => strength.length > 0));
  assert.equal(snapshot.baselines.length, 2);
  const stop = snapshot.alerts.find(({ level }) => level === 'stop');
  const stopped = snapshot.sessions.find(({ id }) => id === stop?.sessionId);
  assert(stop && stopped?.stoppedEarly && snapshot.plan);
  assert((stopped.peakBpm ?? 0) > snapshot.plan.bpmCeiling);
  assert.deepEqual(new Set(snapshot.intake.map(({ check }) => check)), new Set(['complete', 'gap', 'time-mismatch', 'duplicate', 'unknown-source']));
});

test('家屬只收到運動與接續摘要，接收求助通知取決於本人選擇', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  await elder.action({ role: 'elder', action: 'report', note });
  await elder.action({ role: 'elder', action: 'help' });
  const snapshot = await family.snapshot();
  assert.equal(snapshot.sessions.length, 13);
  assert(snapshot.sessions.every((session) => session.samples.length === 0 && !session.source));
  assert(snapshot.sessions.every((session) => session.avgBpm === null && session.before === null && session.avgMets > 0));
  assert.deepEqual(snapshot.baselines, []);
  assert(snapshot.agentLog.every(({ agent }) => agent === 'family'));
  assert.equal(snapshot.sessions.find(({ id }) => id === snapshot.scenarioSessionId)?.missingMinutes, 4);
  assert.equal((await elder.snapshot()).sessions.length, 13);
  assert.equal(snapshot.task?.status, 'pending');
  assert.equal(snapshot.task?.report, '');
  assert.equal(snapshot.help, null);
  assert.deepEqual(snapshot.versions, []);

  const familyLink = (await elder.relationships()).links.find((item) => item.account.id === family.account.id);
  assert(familyLink);
  await elder.request<RelationshipView>('/relationships/revoke', { linkId: familyLink.id });
  await connect(elder, family, true);
  assert.equal((await family.snapshot()).help?.status, 'notified');

  await family.request<RelationshipView>('/relationships/notifications', { enabled: false });
  assert.equal((await family.snapshot()).help, null);
  const updated = await family.request<RelationshipView>('/relationships/notifications', { enabled: true });
  assert.equal(updated.links.find(({ status }) => status === 'active')?.notifications, true);
  assert.equal((await family.snapshot()).help?.status, 'notified');
  await elder.request<ApiError>('/relationships/notifications', { enabled: true }, 403);
});

test('本人重送配戴回報時，只留下單一待辦與通知', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const care = await api.login('care');
  const body = { role: 'elder', action: 'report', note } satisfies ActionRequest;
  const first = await elder.action(body);
  assert.equal(first.task?.status, 'pending');
  assert.equal(first.task?.report, note);
  assert.match(first.task?.owner ?? '', /.+/);
  assert.match(first.task?.due ?? '', /.+/);
  assert.equal(first.help, null);
  assert.deepEqual(await elder.action(body), first);
  assert.equal((await care.snapshot()).timeline.filter(({ title }) => title === '已建立配戴確認待辦').length, 1);
});

test('API 拒絕跨角色操作、跳過回訪與不合法內容', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const care = await api.login('care');
  await elder.request<ApiError>('/actions', { role: 'elder', action: 'pretend' }, 400);
  await elder.request<ApiError>('/actions', { role: 'elder', action: 'report', note: '   ' }, 400);
  await elder.action({ role: 'elder', action: 'report', note });
  await family.request<ApiError>('/actions', { role: 'care', action: 'accept' }, 403);
  await family.request<ApiError>('/actions', { action: 'accept' }, 403);
  await family.request<ApiError>('/verify', { role: 'medical', versionId: 'v1', mode: 'original' }, 403);
  const disorder = await care.request<ApiError>('/actions', { role: 'care', action: 'close' }, 409);
  assert.match(disorder.error, /回訪/);
  assert.equal((await care.snapshot()).task?.status, 'pending');
});

test('居服員接手到回訪結案，醫療端可核對並具名記錄版本', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const care = await api.login('care');
  const medical = await api.login('medical');
  await connect(elder, medical);
  await elder.action({ role: 'elder', action: 'report', note });
  const accepted = await care.action({ role: 'care', action: 'accept' });
  assert.equal(accepted.task?.status, 'accepted');
  assert.deepEqual(accepted.versions, []);
  const medicalSnapshot = await medical.snapshot();
  const original = medicalSnapshot.versions.find(({ id }) => id === 'v1');
  const correction = medicalSnapshot.versions.find(({ previousId }) => previousId === original?.id);
  assert(original && correction);
  assert.equal(correction.sourceDigest, original.sourceDigest);
  assert.notEqual(correction.versionDigest, original.versionDigest);

  assert.equal((await care.action({ role: 'care', action: 'adjust' })).task?.status, 'adjusted');
  assert.equal((await care.action({ role: 'care', action: 'followup' })).task?.status, 'followup');
  const closed = await care.action({ role: 'care', action: 'close' });
  assert.equal(closed.task?.status, 'closed');

  const closedHistory = await medical.snapshot();
  assert.equal(closedHistory.versions.length, 5);
  for (const { id } of closedHistory.versions) {
    assert.deepEqual(await medical.verify(id, 'original'), {
      versionId: id, mode: 'original', sourceValid: true, versionValid: true,
    });
  }
  const checked = await medical.request<AuthorizedSnapshot>('/reviews', {
    versionId: 'v2', note: '已查閱第二版紀錄及缺測資料來源。',
  });
  assert.equal(checked.reviews?.[0].author.id, medical.account.id);
  assert.equal(checked.reviews?.[0].versionId, 'v2');
  assert(checked.reviews[0].recordedAt);
  assert.equal((await care.snapshot()).reviews, undefined);
});

test('兩種篡改副本分開查驗，歷史版本原樣保留', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const care = await api.login('care');
  const medical = await api.login('medical');
  await connect(elder, medical);
  await elder.action({ role: 'elder', action: 'report', note });
  await care.action({ role: 'care', action: 'accept' });
  const before = await medical.snapshot();
  const latest = before.versions[0];
  assert(latest);
  assert.deepEqual(await medical.verify(latest.id, 'source'), {
    versionId: latest.id, mode: 'source', sourceValid: false, versionValid: true,
  });
  assert.deepEqual(await medical.verify(latest.id, 'care'), {
    versionId: latest.id, mode: 'care', sourceValid: true, versionValid: false,
  });
  assert.deepEqual(await medical.snapshot(), before);
});

test('問答讀取授權中的紀錄且不自動送出求助或回報', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const family = await api.login('family');
  const coach = await api.login('coach');
  const explanation = await family.request<ChatResult>('/chat', { message: '為什麼心率有缺口？' });
  assert.equal(explanation.intent, 'record');
  assert.match(explanation.reply, /4 分鐘/);
  assert.equal((await elder.request<ChatResult>('/chat', { message: '我要求助' })).intent, 'help');
  assert.equal((await elder.request<ChatResult>('/chat', { message: '手環好像鬆了' })).intent, 'report');
  assert.equal((await family.request<ChatResult>('/chat', { message: '我可以看到什麼授權資料？' })).intent, 'scope');
  const unrelated = await family.request<ChatResult>('/chat', { message: '幫我寫一段推銷文案' });
  assert.equal(unrelated.intent, 'scope');
  assert.doesNotMatch(unrelated.reply, /王奶奶|20 分鐘/);
  await coach.request<ApiError>('/chat', { message: '回報' }, 403);
  const snapshot = await elder.snapshot();
  assert.equal(snapshot.task, null);
  assert.equal(snapshot.help, null);
});

test('主動求助等候居服接手，重設個案活動保留授權', async (t) => {
  const api = await fixture(t);
  const elder = await api.login('elder');
  const care = await api.login('care');
  await elder.action({ role: 'elder', action: 'report', note });
  const requested = await elder.action({ role: 'elder', action: 'help' });
  assert.equal(requested.help?.status, 'notified');
  assert.equal(requested.task?.status, 'pending');
  assert.deepEqual(await elder.action({ role: 'elder', action: 'help' }), requested);
  const accepted = await care.action({ role: 'care', action: 'accept-help' });
  assert.equal(accepted.help?.status, 'accepted');
  assert.equal(accepted.task?.status, 'pending');
  await care.request<ApiError>('/actions', { action: 'reset' }, 403);
  const relationships = await elder.relationships();
  const reset = await elder.action({ role: 'elder', action: 'reset' });
  assert.equal(reset.task, null);
  assert.equal(reset.help, null);
  assert.deepEqual(await elder.relationships(), relationships);
});

test('居服員可登錄新場次，重設後回到原本 13 場', async (t) => {
  const api = await fixture(t);
  const care = await api.login('care');
  const family = await api.login('family');
  const coach = await api.login('coach');
  const elder = await api.login('elder');
  const draft = {
    date: '2026-12-08',
    time: '09:40',
    equipment: 'cycle',
    durationMinutes: 20,
    resistance: 2,
    rpm: 48,
    bpm: 96,
    rpe: 4,
    strength: null,
  };
  await coach.request<ApiError>('/sessions', { entries: [draft] }, 403);
  await care.request<ApiError>('/sessions', { entries: [] }, 400);
  const logged = await care.request<AuthorizedSnapshot>('/sessions', { entries: [draft] });
  assert.equal(logged.sessions.length, 14);
  const familyView = (await family.snapshot()).sessions.find((item) => item.date === '2026-12-08');
  assert(familyView);
  assert.equal(familyView.time, '09:40');
  assert.equal(familyView.durationMinutes, 20);
  assert.equal(familyView.samples.length, 0);
  assert.equal(familyView.avgBpm, null);
  const coachView = (await coach.snapshot()).sessions.find((item) => item.id === 'TSX-014');
  assert(coachView);
  assert.equal(coachView.avgBpm, 96);
  assert.equal(coachView.samples[0]?.bpm, 96);
  assert.ok(coachView.samples.length > 1);
  await care.request<ApiError>('/sessions', { entries: [draft] }, 409);
  assert.equal((await care.snapshot()).sessions.length, 14);
  const reset = await elder.action({ role: 'elder', action: 'reset' });
  assert.equal(reset.sessions.length, 13);
  assert.equal(reset.sessions.some((item) => item.date === '2026-12-08'), false);
});
