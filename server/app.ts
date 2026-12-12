import { randomUUID } from 'node:crypto';
import type { Account, AuthSession, ClinicalAgentAction, ShareDays } from '../shared/access.js';
import { CLINICAL_FOCUS_KEYS, type ClinicalFocusKey } from '../shared/clinical.js';
import type { ActionRequest, ApiError, Equipment, MedicationLogDraft, Role, SessionDraft, VerifyRequest } from '../shared/demo.js';
import { reminderCopy, reminderKinds, type ReminderDraft } from '../shared/reminders.js';
import { createAccess, defaultCaseId, hasScope } from './access.js';
import { readAgentFocus, saveAgentFocus } from './agent-focus.js';
import type { Authenticator } from './auth.js';
import { listCareHandoffs, saveCareHandoff } from './db/care-handoff-store.js';
import type { Db } from './db/db.js';
import { addReview, listReviews } from './db/review-store.js';
import { createDemo, DemoError, type Guard } from './demo.js';
import { canManageEncouragement, listEncouragement, parseEncouragementRule, readEncouragement, saveEncouragement } from './encouragement.js';
import { parseReminders, phoneEndpoint, phoneSubscription, type PhonePush } from './push.js';
import { readPushUsers } from './push-auth.js';
import { hasPhone, readReminders, saveReminders, saveRemindersIn, subscribePhone, testPhone, unsubscribePhone } from './reminders.js';
import { buildClinicalBrief, chatReply, clinicalAgentReply, project } from './workspace.js';

const actionRoles = {
  report: 'elder',
  accept: 'care',
  adjust: 'care',
  followup: 'care',
  close: 'care',
  help: 'elder',
  'accept-help': 'care',
  reset: 'elder',
} satisfies Record<ActionRequest['action'], Role>;

// 只認 Authorization 標頭：Bearer（不分大小寫）、一個空白、token
function bearerToken(request: Request) {
  return /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
}

function readObject(body: unknown) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new DemoError(400, '請傳送 JSON 物件。');
  }
  return body as Record<string, unknown>;
}

// 不成對的高位或低位代理字元（不加 u 旗標，逐個 UTF-16 單元比對）
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function readText(value: unknown, max: number, label: string) {
  const text = typeof value === 'string' ? value.trim() : '';
  // PostgreSQL 的 text 不收 NUL 與不成對的代理字元，進來時就擋掉
  if (!text || text.length > max || text.includes('\u0000') || loneSurrogate.test(text)) throw new DemoError(400, label);
  return text;
}

function rejectRoleMismatch(submitted: unknown, account: Account) {
  if (submitted !== undefined && submitted !== account.role) {
    throw new DemoError(403, '請使用有權限的帳號執行這項操作。');
  }
}

function readAction(input: unknown, account: Account): ActionRequest {
  const body = readObject(input);
  rejectRoleMismatch(body.role, account);
  if (typeof body.action !== 'string' || !Object.hasOwn(actionRoles, body.action)) {
    throw new DemoError(400, '找不到這項操作。');
  }
  const action = body.action as ActionRequest['action'];
  if (account.role !== actionRoles[action]) {
    throw new DemoError(403, '目前帳號沒有這項操作權限。');
  }
  if (action === 'report') {
    return { role: account.role, action, note: readText(body.note, 120, '請輸入 1 至 120 字的配戴情況。') };
  }
  return { role: account.role, action };
}

function readInteger(value: unknown, min: number, max: number, label: string) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new DemoError(400, label);
  }
  return value;
}

function readDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new DemoError(400, '請輸入有效日期。');
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new DemoError(400, '請輸入有效日期。');
  }
  return value;
}

function readClock(value: unknown) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new DemoError(400, '請輸入有效時間。');
  return value;
}

function readPendingReminder(input: unknown): ReminderDraft | undefined {
  if (input === undefined) return;
  const draft = readObject(input);
  const kind = reminderKinds.find((item) => item === draft.kind);
  if (!kind) throw new DemoError(400, '請確認提醒項目。');
  return { kind, time: draft.time === null ? null : readClock(draft.time) };
}

const VALID_FOCUS = new Set<string>(CLINICAL_FOCUS_KEYS);

function readFocusList(items: readonly string[]): ClinicalFocusKey[] {
  const unique: ClinicalFocusKey[] = [];
  for (const raw of items) {
    const key = raw.trim();
    if (!key || !VALID_FOCUS.has(key)) {
      throw new DemoError(400, '無效的臨床指標焦點');
    }
    const typed = key as ClinicalFocusKey;
    if (!unique.includes(typed)) unique.push(typed);
  }
  if (unique.length === 0) {
    throw new DemoError(400, '無效的臨床指標焦點');
  }
  return unique;
}

function readFocusQuery(request: Request): ClinicalFocusKey[] | undefined {
  const params = new URL(request.url).searchParams;
  if (!params.has('focus')) return undefined;
  const raw = params.get('focus') ?? '';
  if (raw.trim() === '') throw new DemoError(400, '無效的臨床指標焦點');
  return readFocusList(raw.split(','));
}

function readFocusBody(value: unknown): ClinicalFocusKey[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new DemoError(400, '無效的臨床指標焦點');
  }
  if (!value.every((item): item is string => typeof item === 'string')) {
    throw new DemoError(400, '無效的臨床指標焦點');
  }
  return readFocusList(value);
}

function readMedicationLogDraft(input: unknown): MedicationLogDraft {
  const body = readObject(input);
  const medicationId = readText(body.medicationId, 40, '請選擇現行用藥項目。');
  const date = readDate(body.date);
  const scheduledTime = readClock(body.scheduledTime);
  if (body.status !== 'taken' && body.status !== 'missed' && body.status !== 'delayed') {
    throw new DemoError(400, '請選擇有效的服藥狀態（taken、missed 或 delayed）。');
  }
  let note: string | undefined;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') {
      throw new DemoError(400, '服藥備註請輸入文字。');
    }
    if (body.note.trim().length > 0) {
      note = readText(body.note, 120, '服藥備註請在 120 字以內。');
    }
  }
  return { medicationId, date, scheduledTime, status: body.status, ...(note ? { note } : {}) };
}

function readEquipment(value: unknown): Equipment {
  if (value === 'cycle' || value === 'arm' || value === 'strength') return value;
  throw new DemoError(400, '請選擇騎乘訓練台、手搖機或數位重訓。');
}

function readOptionalBpm(value: unknown) {
  if (value === null) return null;
  return readInteger(value, 30, 220, '心率請留空，或輸入 30 至 220。');
}

function readSessionDraft(input: unknown): SessionDraft {
  const body = readObject(input);
  const equipment = readEquipment(body.equipment);
  const strength = equipment === 'strength' ? readObject(body.strength) : null;
  if (equipment !== 'strength' && body.strength != null) {
    throw new DemoError(400, '只有數位重訓需要填寫動作與公斤數。');
  }
  return {
    date: readDate(body.date),
    time: readClock(body.time),
    equipment,
    durationMinutes: readInteger(body.durationMinutes, 1, 180, '請輸入 1 至 180 的運動分鐘。'),
    resistance: equipment === 'strength' ? 0 : readInteger(body.resistance, 1, 40, '請輸入 1 至 40 的阻力。'),
    rpm: equipment === 'strength' ? null : readInteger(body.rpm, 1, 200, '請輸入 1 至 200 的踏頻。'),
    bpm: readOptionalBpm(body.bpm),
    rpe: readInteger(body.rpe, 0, 10, '請輸入 0 至 10 的自覺費力。'),
    strength: strength && {
      exercise: readText(strength.exercise, 40, '請輸入 1 至 40 字的動作名稱。'),
      concentricKg: readInteger(strength.concentricKg, 1, 200, '請輸入 1 至 200 的向心公斤。'),
      eccentricKg: readInteger(strength.eccentricKg, 1, 200, '請輸入 1 至 200 的離心公斤。'),
    },
  };
}

function readSessionDrafts(input: unknown) {
  const body = readObject(input);
  if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > 20) {
    throw new DemoError(400, '請登錄 1 至 20 筆運動場次。');
  }
  return body.entries.map((entry, index) => {
    try {
      return readSessionDraft(entry);
    } catch (error) {
      if (error instanceof DemoError) throw new DemoError(error.status, `第 ${index + 1} 筆：${error.message}`);
      throw error;
    }
  });
}

function readVerification(input: unknown, account: Account): VerifyRequest {
  const { role, versionId, mode } = readObject(input);
  rejectRoleMismatch(role, account);
  if (typeof versionId !== 'string' || !versionId
    || (mode !== 'original' && mode !== 'source' && mode !== 'care')) {
    throw new DemoError(400, '請選擇紀錄版本與查驗方式。');
  }
  return { role: account.role, versionId, mode };
}

function readDays(input: unknown): ShareDays {
  if (input === 7 || input === 30 || input === 90) return input;
  throw new DemoError(400, '請選擇 7、30 或 90 天的分享期限。');
}

function failure(error: string): ApiError {
  return { error };
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function handleError(error: unknown) {
  if (error instanceof DemoError) return json(failure(error.message), error.status);
  if (error instanceof SyntaxError) return json(failure('JSON 格式錯誤。'), 400);
  console.error(error);
  return json(failure('服務暫時無法完成操作，請再試一次。'), 500);
}

const bodyLimit = 8192;

// 以實際讀到的位元組數為準，不信 Content-Length
async function readLimitedText(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > bodyLimit) {
      await reader.cancel();
      throw new DemoError(413, '請縮短輸入內容。');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// 和 express.json 一樣：只有 POST 且 Content-Type 是 JSON 才解析（嚴格模式，只收物件與陣列）；其他情況沒有內文
async function readBody(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (request.method !== 'POST' || type !== 'application/json') return undefined;
  const text = await readLimitedText(request);
  if (text.length === 0) return {};
  const first = text.trimStart()[0];
  if (first !== '{' && first !== '[') throw new SyntaxError('JSON 格式錯誤。');
  return JSON.parse(text);
}

function rejectForeignOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (request.method !== 'POST' || !origin) return;
  const foreign = () => new DemoError(403, '請從工作台送出這項操作。');
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    throw foreign();
  }
  if (host !== request.headers.get('host')) throw foreign();
}

type Handler = (context: { request: Request; body: unknown }) => unknown;

export async function createApp({ db, authenticator, push, pushAuthDb = db, now = Date.now, demoSwitch = process.env.CAREPROOF_DEMO_SWITCH !== 'off' }: {
  db: Db;
  authenticator: Authenticator;
  push?: PhonePush;
  pushAuthDb?: Db;
  now?: () => number;
  demoSwitch?: boolean;
}) {
  const routes = new Map<string, Handler>();
  const route = (method: 'GET' | 'POST', path: string, handler: Handler) => {
    routes.set(method + ' /api' + path, handler);
  };
  const defaultDemo = await createDemo({ db, now, caseId: defaultCaseId });
  const defaultAccess = await createAccess(db, now, defaultCaseId, pushAuthDb);

  // 沒有 token、token 無效、或 token 對不到 profiles 的人都是 null；驗證服務連不上無法判斷，回 503，不放行
  async function findIdentity(request: Request) {
    const token = bearerToken(request);
    if (!token) return null;
    const verified = await authenticator.verify(token).catch((error: unknown) => {
      // 只記錯誤的種類：不記 token，也不記可能帶有網址或內容的完整訊息
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? ` ${error.code}` : '';
      console.error('[auth] 登入驗證服務失敗：' + (error instanceof Error ? error.name : typeof error) + code);
      throw new DemoError(503, '登入驗證服務暫時無法使用，請稍後再試。');
    });
    if (!verified) return null;
    const account = await defaultAccess.accountForAuthUser(verified.userId);
    return account ? { account, authUserId: verified.userId.toLowerCase() } : null;
  }

  async function requireIdentity(request: Request) {
    const identity = await findIdentity(request);
    if (!identity) throw new DemoError(401, '請先登入。');
    return identity;
  }

  async function requireAccount(request: Request) {
    return (await requireIdentity(request)).account;
  }

  async function caseAccess(request: Request, account: Account) {
    const url = new URL(request.url);
    const ids = url.searchParams.getAll('caseId');
    const caseId = ids[0] ?? defaultCaseId;
    const denied = () => new DemoError(403, '目前沒有這位長輩的有效分享授權。');
    if (ids.length > 1 || !caseId || caseId.includes('\u0000')) throw denied();
    const owner = defaultAccess.isOwner(account);
    if (owner && caseId !== defaultCaseId) throw denied();
    const access = caseId === defaultCaseId ? defaultAccess : await createAccess(db, now, caseId);
    const link = owner ? null : await access.activeLink(account.id);
    if (!owner && !link) {
      // 選案後授權失效時，只向原接收人說明自己的分享狀態。
      if (ids.length && (url.pathname === '/api/demo' || url.pathname === '/api/relationships')) {
        const previous = (await access.relationships(account)).links[0];
        if (previous?.status === 'revoked') throw new DemoError(403, '分享已撤回。若要再次查看，請長輩重新邀請。');
        if (previous?.status === 'expired') throw new DemoError(403, '分享已過期。請長輩重新建立邀請。');
      }
      throw denied();
    }
    return { account, caseId, access, owner, link };
  }

  async function requireCase(request: Request) {
    const { account, authUserId } = await requireIdentity(request);
    const context = await caseAccess(request, account);
    const demo = context.caseId === defaultCaseId ? defaultDemo : await createDemo({ db, now, caseId: context.caseId });
    return { ...context, demo, authUserId };
  }

  // 未選個案時也能查看自己的舊授權及接受邀請；指定個案時必須已有該案授權。
  async function relationshipContext(request: Request) {
    const account = await requireAccount(request);
    if (!new URL(request.url).searchParams.has('caseId')) return { account, access: defaultAccess };
    const context = await caseAccess(request, account);
    if (request.method !== 'GET' && context.caseId !== defaultCaseId) {
      throw new DemoError(403, '此帳號不能變更這位長輩的分享設定。');
    }
    return context;
  }

  async function requireMedicalVersionAccess(request: Request) {
    const context = await requireCase(request);
    if (context.account.role !== 'medical' || !hasScope(context.link, 'version-verify')) {
      throw deniedVersionAccess();
    }
    return context;
  }

  const deniedVersionAccess = () => new DemoError(403, '目前帳號沒有紀錄版本的存取權限。');
  const deniedCareWork = () => new DemoError(403, '目前帳號沒有照護工作權限。');

  route('GET', '/health', () => ({ status: 'ok' }));
  route('GET', '/auth/session', async ({ request }) => {
    return { account: (await findIdentity(request))?.account ?? null } satisfies AuthSession;
  });
  route('GET', '/auth/demo-switch', () => ({ enabled: demoSwitch }));
  async function reminderIdentity(request: Request) {
    const identity = await requireIdentity(request);
    const ids = new URL(request.url).searchParams.getAll('caseId');
    if (ids.length > 1 || (ids.length && ids[0] !== defaultCaseId)) throw new DemoError(403, '不能管理這位長輩的提醒。');
    return identity;
  }

  async function reminderOwner(request: Request) {
    const { account, authUserId } = await reminderIdentity(request);
    if (account.role !== 'elder' || !defaultAccess.isOwner(account)) throw new DemoError(403, '只有長輩本人可以管理提醒。');
    return { id: account.id, authUserId };
  }

  const pushUnavailable = () => new DemoError(503, '尚未設定手機推播，仍可使用站內提醒。');
  route('GET', '/reminders', async ({ request }) => {
    const owner = await reminderOwner(request);
    // 每次載入都重新確認推播資格，Auth 分庫短暫連不上時仍提供站內提醒。
    const users = push && await readPushUsers(pushAuthDb, [owner.authUserId]).catch(() => null);
    return {
      reminders: await readReminders(db, owner),
      publicKey: push && users?.has(owner.authUserId) ? push.publicKey : null,
    };
  });
  route('POST', '/reminders', async ({ request, body }) => {
    const owner = await reminderOwner(request);
    const input = readObject(body);
    const reminders = parseReminders(input.reminders);
    await saveReminders(db, owner, reminders, parseReminders(input.previous));
    return { reminders };
  });
  route('GET', '/family/reminders', async ({ request }) => {
    const { account, authUserId } = await reminderIdentity(request);
    return defaultAccess.withFamilyReminders(account, authUserId, async (tx, owner) => ({
      reminders: await readReminders(tx, owner),
    }));
  });
  route('POST', '/family/reminders', async ({ request, body }) => {
    const { account, authUserId } = await reminderIdentity(request);
    return defaultAccess.withFamilyReminders(account, authUserId, async (tx, owner) => {
      const input = readObject(body);
      const reminders = parseReminders(input.reminders);
      await saveRemindersIn(tx, owner, reminders, parseReminders(input.previous));
      return { reminders };
    });
  });
  route('POST', '/reminders/subscribe', async ({ request, body }) => {
    const owner = await reminderOwner(request);
    if (!push) throw pushUnavailable();
    await subscribePhone(db, owner, phoneSubscription(readObject(body).subscription), pushAuthDb);
    return { subscribed: true };
  });
  route('POST', '/reminders/status', async ({ request, body }) => {
    const owner = await reminderOwner(request);
    return { subscribed: await hasPhone(db, owner, phoneSubscription(readObject(body).subscription), pushAuthDb) };
  });
  route('POST', '/reminders/unsubscribe', async ({ request, body }) => {
    const owner = await reminderOwner(request);
    await unsubscribePhone(db, owner, phoneEndpoint(readObject(body).endpoint));
    return { subscribed: false };
  });
  route('POST', '/reminders/test', async ({ request, body }) => {
    const owner = await reminderOwner(request);
    if (!push) throw pushUnavailable();
    await testPhone(db, owner, phoneEndpoint(readObject(body).endpoint), push.send, now(), pushAuthDb);
    return { sent: true };
  });
  route('GET', '/cases', async ({ request }) => ({
    cases: await defaultAccess.authorizedCases(await requireAccount(request)),
  }));
  route('GET', '/relationships', async ({ request }) => {
    const { account, access } = await relationshipContext(request);
    return await access.relationships(account);
  });
  route('POST', '/relationships/invite', async ({ request, body: input }) => {
    const { account, access } = await relationshipContext(request);
    access.requireOwner(account);
    const body = readObject(input);
    const accountId = readText(body.accountId, 80, '請選擇要邀請的對象。');
    return await access.issue(account, accountId, readDays(body.days));
  });
  route('POST', '/relationships/accept', async ({ request, body: input }) => {
    const { account, access } = await relationshipContext(request);
    const body = readObject(input);
    const code = readText(body.code, 20, '請輸入邀請碼。').toUpperCase();
    if (!/^[0-9A-F]{12}$/.test(code)) throw new DemoError(400, '請輸入 12 位英數邀請碼。');
    if (body.notifications !== undefined && typeof body.notifications !== 'boolean') {
      throw new DemoError(400, '請確認是否接收站內通知。');
    }
    return await access.accept(account, code, body.notifications === true);
  });
  route('POST', '/relationships/revoke', async ({ request, body: input }) => {
    const { account, access } = await relationshipContext(request);
    access.requireOwner(account);
    const body = readObject(input);
    const linkId = readText(body.linkId, 80, '請選擇要撤回的分享授權。');
    return await access.revoke(account, linkId);
  });
  route('POST', '/relationships/reminders', async ({ request, body }) => {
    const { account, authUserId } = await reminderIdentity(request);
    defaultAccess.requireOwner(account);
    const { linkId, enabled } = readObject(body);
    if (typeof enabled !== 'boolean') throw new DemoError(400, '請選擇是否允許家屬協助設定提醒。');
    return defaultAccess.setReminderAccess(account, authUserId, readText(linkId, 80, '請選擇家屬。'), enabled);
  });
  route('POST', '/relationships/notifications', async ({ request, body }) => {
    const { account, access } = await relationshipContext(request);
    const { enabled } = readObject(body);
    if (typeof enabled !== 'boolean') throw new DemoError(400, '請選擇是否接收站內通知。');
    return await access.setNotifications(account, enabled);
  });

  route('GET', '/demo', async ({ request }) => {
    const { owner, link, demo, caseId } = await requireCase(request);
    return project(await demo.snapshot(), owner, link, await listReviews(db, caseId));
  });

  route('GET', '/agent-focus', async ({ request }) => readAgentFocus(db, await requireCase(request)));
  route('POST', '/agent-focus', async ({ request, body }) => saveAgentFocus(db, await requireCase(request), body));

  async function careHandoffContext(request: Request) {
    const context = await requireCase(request);
    if (context.account.role !== 'care' || !hasScope(context.link, 'care-workflow')) throw deniedCareWork();
    return context;
  }

  route('GET', '/care-handoffs', async ({ request }) => {
    const { caseId } = await careHandoffContext(request);
    return { reports: await listCareHandoffs(db, caseId) };
  });
  route('POST', '/care-handoffs', async ({ request, body }) => {
    const { account, authUserId, access, caseId, demo } = await careHandoffContext(request);
    const input = readObject(body);
    const note = readText(input.note, 3_000, '請輸入 1 至 3000 字的交班報告。');
    const id = readText(input.requestId, 36, '請重新開啟交班報告後再儲存。').toLowerCase();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
      throw new DemoError(400, '請重新開啟交班報告後再儲存。');
    }
    const report = await demo.withCase(async (tx) => {
      const [profile] = await tx.query<{ name: string }>(
        "select name from profiles where id = $1 and auth_user_id = $2 and role = 'care' for share",
        [account.id, authUserId],
      );
      if (!profile || !await access.hasScopeIn(tx, account.id, 'care-workflow')) throw deniedCareWork();
      return saveCareHandoff(tx, caseId, {
        id, authorId: account.id, authorName: profile.name, savedAt: new Date(now()).toISOString(), note,
      });
    });
    return { report };
  });

  const deniedEncouragement = () => new DemoError(403, '目前帳號沒有這位長輩的運動提醒設定權限。');
  route('GET', '/exercise-encouragement', async ({ request }) => {
    const { account, caseId, link } = await requireCase(request);
    if (!['care', 'coach', 'medical'].includes(account.role) || !hasScope(link, 'exercise-summary')) throw deniedEncouragement();
    return readEncouragement(db, caseId, now(), canManageEncouragement(account, link), hasScope(link, 'care-workflow'));
  });
  route('POST', '/exercise-encouragement', async ({ request, body }) => {
    const { account, authUserId, caseId, link } = await requireCase(request);
    if (!canManageEncouragement(account, link)) throw deniedEncouragement();
    const checkedAt = now();
    await saveEncouragement(db, caseId, account, authUserId, parseEncouragementRule(body), checkedAt, pushAuthDb);
    return readEncouragement(db, caseId, checkedAt, true, hasScope(link, 'care-workflow'));
  });
  route('GET', '/exercise-encouragement/inbox', async ({ request }) => {
    const { account, authUserId, owner, caseId } = await requireCase(request);
    if (!owner || account.role !== 'elder') throw new DemoError(403, '只有長輩本人可以讀取運動鼓勵。');
    return { events: await listEncouragement(db, caseId, authUserId, pushAuthDb) };
  });

  route('POST', '/sessions', async ({ request, body }) => {
    const { account, owner, link, demo, caseId, access } = await requireCase(request);
    if (account.role !== 'care' || !hasScope(link, 'care-workflow')) throw deniedCareWork();
    const entries = readSessionDrafts(body);
    // 交易外的檢查負責快速拒絕；撤回可能插在中間，所以在上鎖的交易裡用 tx 再查一次
    const updated = await demo.recordSessions(entries, async (tx) => {
      if (!await access.hasScopeIn(tx, account.id, 'care-workflow')) throw deniedCareWork();
    });
    return project(updated, owner, link, await listReviews(db, caseId));
  });
  route('POST', '/actions', async ({ request, body }) => {
    const { account, owner, link, demo, caseId, access } = await requireCase(request);
    const action = readAction(body, account);
    if (action.action === 'reset' && !demoSwitch) {
      throw new DemoError(403, '非展示模式已停用資料重設功能，以保護已簽署紀錄。');
    }
    if (actionRoles[action.action] === 'elder' && !owner) throw new DemoError(403, '這項操作只限個案本人。');
    if (account.role === 'care' && !hasScope(link, 'care-workflow')) throw deniedCareWork();
    // 檢查和寫入在同一個上鎖的交易裡，撤回居服員連結的人不會插在中間
    const guard: Guard = async (tx, state) => {
      if (account.role === 'care' && !await access.hasScopeIn(tx, account.id, 'care-workflow')) throw deniedCareWork();
      if (((action.action === 'report' && !state.task) || (action.action === 'help' && !state.help))
        && !await access.activeLinkIn(tx, 'care')) {
        throw new DemoError(409, '目前沒有可接收站內通知的居服員，請先完成照護連結。');
      }
    };
    const updated = await demo.apply(action, guard);
    return project(updated, owner, link, await listReviews(db, caseId));
  });
  route('POST', '/verify', async ({ request, body }) => {
    const { account, demo } = await requireMedicalVersionAccess(request);
    return await demo.verify(readVerification(body, account));
  });
  route('POST', '/reviews', async ({ request, body: input }) => {
    const { account, owner, link, demo, caseId, access } = await requireMedicalVersionAccess(request);
    const body = readObject(input);
    const versionId = readText(body.versionId, 30, '請選擇查閱的紀錄版本。');
    const note = readText(body.note, 500, '請輸入 1 至 500 字的查閱紀錄。');
    // 版本存在的檢查、寫入、回應用的資料都在同一個上鎖的交易裡，reset 不會插在中間
    const { snapshot, reviews } = await demo.withCase(async (tx, state) => {
      if (!await access.hasScopeIn(tx, account.id, 'version-verify')) throw deniedVersionAccess();
      const storedVersion = state.versions.find(({ view }) => view.id === versionId);
      if (!storedVersion) {
        throw new DemoError(404, '找不到這筆紀錄版本。');
      }
      const inserted = await addReview(tx, caseId, {
        id: randomUUID(),
        versionId,
        author: { id: account.id, name: account.name, organization: account.organization },
        recordedAt: new Date(now()).toISOString(),
        note,
        versionDigest: storedVersion.view.versionDigest,
        sessionCount: state.sessions.length,
        medLogCount: state.medicationLogs.length,
      });
      if (!inserted) {
        throw new DemoError(409, '相同版本與內容的具名覆核已存在，無需重複送出。');
      }
      return { snapshot: await demo.view(state, tx), reviews: await listReviews(tx, caseId) };
    });
    return project(snapshot, owner, link, reviews);
  });
  route('POST', '/chat', async ({ request, body }) => {
    const { account, authUserId, owner, link, demo, caseId } = await requireCase(request);
    if (account.role !== 'elder' && account.role !== 'family') {
      throw new DemoError(403, '此照護助理開放長輩與家屬使用。');
    }
    const input = readObject(body);
    const message = readText(input.message, 240, '請輸入 1 至 240 字的訊息。');
    const pending = owner && account.role === 'elder' ? readPendingReminder(input.pendingReminder) : undefined;
    const context = project(await demo.snapshot(), owner, link, await listReviews(db, caseId));
    const result = chatReply(message, context, owner, link, pending);
    if (owner && account.role === 'elder' && result.intent === 'reminders' && !result.reminderDraft) {
      const reminders = await readReminders(db, { id: account.id, authUserId });
      const times = reminders.map(({ time, kind }) => time + ' ' + reminderCopy[kind].label).join('、');
      result.reply = (times ? '每天的提醒有 ' + times + '。' : '目前尚未設定提醒。') + result.reply;
    }
    return result;
  });
  route('GET', '/clinical-brief', async ({ request }) => {
    const { account, owner, link, demo, caseId } = await requireCase(request);
    if (account.role !== 'medical') {
      throw new DemoError(403, '此專業資料預審僅開放醫療人員使用。');
    }
    if (!hasScope(link, 'exercise-summary')) {
      throw new DemoError(403, '這份個案授權未包含運動摘要，無法進行專業資料預審。');
    }
    const focus = readFocusQuery(request);
    const snapshot = project(await demo.snapshot(), owner, link, await listReviews(db, caseId));
    return buildClinicalBrief(snapshot, link, new Date(now()).toISOString(), { focus });
  });
  route('POST', '/clinical-brief/run', async ({ request, body }) => {
    const { account, owner, link, demo, caseId, access } = await requireCase(request);
    if (account.role !== 'medical') {
      throw new DemoError(403, '此專業資料預審僅開放醫療人員使用。');
    }
    if (!hasScope(link, 'exercise-summary')) {
      throw new DemoError(403, '這份個案授權未包含運動摘要，無法進行專業資料預審。');
    }
    const parsedBody = body === undefined ? {} : readObject(body);
    const focus = readFocusBody(parsedBody.focus);
    const at = new Date(now()).toISOString();
    const current = project(await demo.snapshot(), owner, link, await listReviews(db, caseId));
    let brief = buildClinicalBrief(current, link, at, { focus });
    await demo.logAgent({
      time: at,
      agent: 'medical',
      kind: 'agent',
      title: '專業資料 Agent 主動完成回診預審',
      detail: `${brief.trigger}；完成 ${brief.steps.length} 項受控工具檢核（標註 ${brief.highlights.length} 項回診焦點），${brief.handoff.pendingReview ? `移交 ${brief.handoff.versionId?.toUpperCase()} 具名覆核給醫師。` : '版本已確認覆核狀態。'}`,
    }, async (tx, state) => {
      if (!await access.hasScopeIn(tx, account.id, 'exercise-summary')) {
        throw new DemoError(403, '這份個案授權已失效。');
      }
      const lockedSnap = project(await demo.view(state, tx), owner, link, await listReviews(tx, caseId));
      brief = buildClinicalBrief(lockedSnap, link, at, { focus });
    });
    return brief;
  });
  route('POST', '/clinical-agent', async ({ request, body }) => {
    const { account, owner, link, demo, caseId, access } = await requireCase(request);
    if (account.role !== 'medical') {
      throw new DemoError(403, '此專業資料助理僅開放醫療人員使用。');
    }
    if (!hasScope(link, 'exercise-summary')) {
      throw new DemoError(403, '這份個案授權未包含運動摘要，無法使用專業資料助理。');
    }
    const input = readObject(body);
    const validActions: ClinicalAgentAction[] = [
      'summary', 'alerts', 'vitals', 'strength', 'baselines', 'versions', 'indicators', 'medications', 'prescription',
    ];
    const action = typeof input.action === 'string' && validActions.includes(input.action as ClinicalAgentAction)
      ? input.action as ClinicalAgentAction
      : undefined;
    const rawMessage = typeof input.message === 'string' ? input.message.trim() : '';
    if (!action && !rawMessage) throw new DemoError(400, '請選擇快捷指令或輸入臨床查詢內容。');
    const message = rawMessage ? readText(rawMessage, 240, '查詢內容請在 240 字以內。') : '';
    const focus = readFocusBody(input.focus);
    const at = new Date(now()).toISOString();
    const rawSnapshot = await demo.snapshot();
    const snapshot = project(rawSnapshot, owner, link, await listReviews(db, caseId));
    const reply = clinicalAgentReply({ action, message, focus }, snapshot, link, at, {
      guardMedications: rawSnapshot.medications,
    });
    // 日誌防洩漏不變量：medications 查詢禁止將藥名與漏服細節寫入 agent_log_entries
    const logDetail = reply.action === 'medications'
      ? '已彙整授權用藥與近期服藥遵從統計（明細見授權用藥視圖）。'
      : reply.summary;
    await demo.logAgent({
      time: at,
      agent: 'medical',
      kind: reply.blocked ? 'rule' : 'agent',
      title: reply.blocked ? '安全護欄：攔截處方／診斷請求' : `專業資料 Agent：${reply.title}`,
      detail: logDetail,
    }, async (tx) => {
      if (!await access.hasScopeIn(tx, account.id, 'exercise-summary')) {
        throw new DemoError(403, '這份個案授權已失效。');
      }
    });
    return reply;
  });
  route('POST', '/medication-logs', async ({ request, body }) => {
    const { account, owner, link, demo, caseId, access } = await requireCase(request);
    const canLog = owner || (account.role === 'care' && hasScope(link, 'care-workflow'));
    if (!canLog) {
      throw new DemoError(403, '僅長輩本人或具居服工作流授權之居服員可登錄服藥紀錄。');
    }
    const draft = readMedicationLogDraft(body);
    const recordedBy = owner ? `${account.name}（長輩自記）` : `${account.name}（居服員）`;
    const at = new Date(now()).toISOString();
    const updated = await demo.recordMedicationLog(draft, recordedBy, at, owner ? undefined : async (tx) => {
      if (!await access.hasScopeIn(tx, account.id, 'care-workflow')) {
        throw new DemoError(403, '這份個案授權已失效。');
      }
    }, { demoSwitch });
    return project(updated, owner, link, await listReviews(db, caseId));
  });

  const notFound = () => json(failure('找不到這個 API。'), 404);

  async function respond(request: Request) {
    const { pathname } = new URL(request.url);
    if (pathname !== '/api' && !pathname.startsWith('/api/')) return notFound();
    rejectForeignOrigin(request);
    const body = await readBody(request);
    const handler = routes.get(request.method + ' ' + pathname);
    return handler ? json(await handler({ request, body })) : notFound();
  }

  return {
    async handle(request: Request): Promise<Response> {
      try {
        return await respond(request);
      } catch (error) {
        return handleError(error);
      }
    },
  };
}
