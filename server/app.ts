import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type Request } from 'express';
import type { Account, AuthSession, CaseSummary, Review, ShareDays } from '../shared/access.js';
import type { ActionRequest, ApiError, Equipment, Role, SessionDraft, VerifyRequest } from '../shared/demo.js';
import { caseId, createAccess, requireOwner, sessionLifetime } from './access.js';
import { createDemo, demoCaseSeeds, DemoError } from './demo.js';
import { chatReply, project } from './workspace.js';

const cookieName = 'careproof_session';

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

function sessionToken(request: Request) {
  const cookie = request.headers.cookie;
  if (!cookie) return undefined;
  return cookie.match(/(?:^|;\s*)careproof_session=([a-f0-9]{64})(?=;|$)/)?.[1];
}

function sessionCookie(request: Request) {
  return { httpOnly: true, sameSite: 'strict' as const, path: '/', secure: request.secure };
}

function readObject(body: unknown) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new DemoError(400, '請傳送 JSON 物件。');
  }
  return body as Record<string, unknown>;
}

function readText(value: unknown, max: number, label: string) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw new DemoError(400, label);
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

const handleError: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
  if (error instanceof DemoError) {
    response.status(error.status).json(failure(error.message));
  } else if (error instanceof SyntaxError) {
    response.status(400).json(failure('JSON 格式錯誤。'));
  } else if (error instanceof Error && 'status' in error && error.status === 413) {
    response.status(413).json(failure('請縮短輸入內容。'));
  } else {
    response.status(500).json(failure('服務暫時無法完成操作，請再試一次。'));
  }
};

const roleNames = ['elder', 'family', 'care', 'coach', 'medical'] as const satisfies readonly Role[];

export function createApp({ webRoot, now = Date.now, demoSwitch = process.env.CAREPROOF_DEMO_SWITCH !== 'off' }: {
  webRoot?: string;
  now?: () => number;
  demoSwitch?: boolean;
} = {}) {
  const app = express();
  const seeds = demoCaseSeeds();
  const access = createAccess(now, seeds);
  const cases = new Map(seeds.map((seed) => [
    seed.person.id, { person: seed.person, demo: createDemo(seed), reviews: [] as Review[] },
  ]));

  function requireAccount(request: Request) {
    const account = access.findSession(sessionToken(request));
    if (!account) throw new DemoError(401, '請先登入。');
    return account;
  }

  function requireCase(request: Request) {
    const account = requireAccount(request);
    const selectedId = request.query.caseId ?? caseId;
    const record = typeof selectedId === 'string' && cases.get(selectedId);
    const owner = account.role === 'elder' && selectedId === caseId;
    const link = record && !owner ? access.activeLink(account.id, record.person.id) : null;
    if (!record || (!owner && !link)) throw new DemoError(403, '目前沒有這位長輩的有效分享授權。');
    return { account, owner, link, ...record };
  }

  function requireMedicalVersionAccess(request: Request) {
    const context = requireCase(request);
    if (context.account.role !== 'medical' || !context.link?.scopes.includes('version-verify')) {
      throw new DemoError(403, '目前帳號沒有紀錄版本的存取權限。');
    }
    return context;
  }

  app.disable('x-powered-by');
  app.use('/api', (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    const origin = request.get('Origin');
    if (request.method === 'POST' && origin && origin !== request.protocol + '://' + request.get('Host')) {
      next(new DemoError(403, '請從工作台送出這項操作。'));
      return;
    }
    next();
  });
  app.use('/api', express.json({ limit: '8kb' }));

  app.get('/api/health', (_request, response) => response.json({ status: 'ok' }));
  app.get('/api/auth/session', (request, response) => {
    const account = access.findSession(sessionToken(request));
    response.json({ account } satisfies AuthSession);
  });
  app.post('/api/auth/login', async (request, response) => {
    const body = readObject(request.body);
    const username = readText(body.username, 80, '請輸入帳號。');
    const password = body.password;
    if (typeof password !== 'string' || !password || password.length > 128) {
      throw new DemoError(400, '請輸入密碼。');
    }
    const { account, token } = await access.login(username, password);
    access.logout(sessionToken(request));
    response.cookie(cookieName, token, { ...sessionCookie(request), maxAge: sessionLifetime });
    response.json({ account } satisfies AuthSession);
  });
  app.get('/api/auth/demo-switch', (_request, response) => {
    response.json({ enabled: demoSwitch });
  });
  app.post('/api/auth/demo-switch', (request, response) => {
    if (!demoSwitch) throw new DemoError(404, '展示模式未啟用。');
    requireAccount(request);
    const { role } = readObject(request.body);
    if (typeof role !== 'string' || !(roleNames as readonly string[]).includes(role)) {
      throw new DemoError(400, '請選擇要切換的角色。');
    }
    const { account, token } = access.loginAs(role as Role);
    access.logout(sessionToken(request));
    response.cookie(cookieName, token, { ...sessionCookie(request), maxAge: sessionLifetime });
    response.json({ account } satisfies AuthSession);
  });
  app.post('/api/auth/logout', (request, response) => {
    access.logout(sessionToken(request));
    response.clearCookie(cookieName, sessionCookie(request));
    response.json({ account: null } satisfies AuthSession);
  });

  app.get('/api/cases', (request, response) => {
    const account = requireAccount(request);
    if (account.role === 'elder' || account.role === 'family') {
      throw new DemoError(403, '此個案名單僅提供照護專業人員查閱。');
    }
    const visible: CaseSummary[] = [];
    for (const { person } of cases.values()) {
      if (access.activeLink(account.id, person.id)) {
        visible.push({ id: person.id, name: person.name, age: person.age });
      }
    }
    response.json({ cases: visible.sort((a, b) => a.id.localeCompare(b.id)) });
  });

  // 本人與家屬帳號只管理王奶奶的分享。其他個案的示範關係只能由獲授權人員查閱。
  app.use('/api/relationships', (request, _response, next) => {
    if (request.query.caseId !== undefined) {
      const { person } = requireCase(request);
      if (request.method !== 'GET' && person.id !== caseId) {
        throw new DemoError(403, '此帳號不能變更這位長輩的分享設定。');
      }
    }
    next();
  });
  app.get('/api/relationships', (request, response) => {
    const selectedId = typeof request.query.caseId === 'string' ? request.query.caseId : caseId;
    response.json(access.relationships(requireAccount(request), selectedId));
  });
  app.post('/api/relationships/invite', (request, response) => {
    const account = requireAccount(request);
    requireOwner(account);
    const body = readObject(request.body);
    const accountId = readText(body.accountId, 80, '請選擇要邀請的對象。');
    response.json(access.issue(account, accountId, readDays(body.days)));
  });
  app.post('/api/relationships/accept', (request, response) => {
    const account = requireAccount(request);
    const body = readObject(request.body);
    const code = readText(body.code, 20, '請輸入邀請碼。').toUpperCase();
    if (!/^[0-9A-F]{12}$/.test(code)) throw new DemoError(400, '請輸入 12 位英數邀請碼。');
    if (body.notifications !== undefined && typeof body.notifications !== 'boolean') {
      throw new DemoError(400, '請確認是否接收站內通知。');
    }
    response.json(access.accept(account, code, body.notifications === true));
  });
  app.post('/api/relationships/revoke', (request, response) => {
    const account = requireAccount(request);
    requireOwner(account);
    const body = readObject(request.body);
    const linkId = readText(body.linkId, 80, '請選擇要撤回的分享授權。');
    response.json(access.revoke(account, linkId));
  });
  app.post('/api/relationships/notifications', (request, response) => {
    const account = requireAccount(request);
    const { enabled } = readObject(request.body);
    if (typeof enabled !== 'boolean') throw new DemoError(400, '請選擇是否接收站內通知。');
    response.json(access.setNotifications(account, enabled));
  });

  app.get('/api/demo', (request, response) => {
    const { owner, link, demo, reviews } = requireCase(request);
    response.json(project(demo.snapshot(), owner, link, reviews));
  });
  app.post('/api/sessions', (request, response) => {
    const { account, owner, link, demo, reviews } = requireCase(request);
    if (account.role !== 'care' || !link?.scopes.includes('care-workflow')) {
      throw new DemoError(403, '目前帳號沒有照護工作權限。');
    }
    const entries = readSessionDrafts(request.body);
    response.json(project(demo.recordSessions(entries), owner, link, reviews));
  });
  app.post('/api/actions', (request, response) => {
    const { account, owner, link, demo, reviews, person } = requireCase(request);
    const action = readAction(request.body, account);
    if (account.role === 'care' && !link?.scopes.includes('care-workflow')) {
      throw new DemoError(403, '目前帳號沒有照護工作權限。');
    }
    const before = demo.snapshot();
    if (((action.action === 'report' && !before.task) || (action.action === 'help' && !before.help))
      && !access.activeLink('care', person.id)) {
      throw new DemoError(409, '目前沒有可接收站內通知的居服員，請先完成照護連結。');
    }
    const updated = demo.apply(action);
    if (action.action === 'reset') reviews.length = 0;
    response.json(project(updated, owner, link, reviews));
  });
  app.post('/api/verify', (request, response) => {
    const { account, demo } = requireMedicalVersionAccess(request);
    response.json(demo.verify(readVerification(request.body, account)));
  });
  app.post('/api/reviews', (request, response) => {
    const { account, owner, link, demo, reviews } = requireMedicalVersionAccess(request);
    const body = readObject(request.body);
    const versionId = readText(body.versionId, 30, '請選擇查閱的紀錄版本。');
    const note = readText(body.note, 500, '請輸入 1 至 500 字的查閱紀錄。');
    const snapshot = demo.snapshot();
    if (!snapshot.versions.some((version) => version.id === versionId)) {
      throw new DemoError(404, '找不到這筆紀錄版本。');
    }
    if (!reviews.some((entry) => entry.author.id === account.id && entry.note === note && entry.versionId === versionId)) {
      reviews.unshift({
        id: randomUUID(),
        versionId,
        author: { id: account.id, name: account.name, organization: account.organization },
        recordedAt: new Date(now()).toISOString(),
        note,
      });
    }
    response.json(project(snapshot, owner, link, reviews));
  });
  app.post('/api/chat', (request, response) => {
    const { account, owner, link, demo, reviews } = requireCase(request);
    if (account.role !== 'elder' && account.role !== 'family') {
      throw new DemoError(403, '此照護助理開放長輩與家屬使用。');
    }
    const message = readText(readObject(request.body).message, 240, '請輸入 1 至 240 字的訊息。');
    response.json(chatReply(message, project(demo.snapshot(), owner, link, reviews), owner, link));
  });

  app.use('/api', (_request, response) => response.status(404).json(failure('找不到這個 API。')));
  if (webRoot) app.use(express.static(webRoot));
  app.use(handleError);
  return app;
}
