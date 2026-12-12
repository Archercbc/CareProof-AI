import type { ApiError } from '../shared/demo.js';
import { accessToken } from './supabase';

export function casePath(path: string, caseId?: string) {
  return caseId ? path + '?caseId=' + encodeURIComponent(caseId) : path;
}

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type Rejected = (token: string) => void;
let onTokenRejected: Rejected | undefined;

// 後端對「有帶 token 的請求」回 401 時呼叫，並帶上被拒絕的那個 token，讓呼叫端確認失效的是不是目前這個 session
export function onSessionRejected(handler: Rejected) {
  onTokenRejected = handler;
  return () => {
    if (onTokenRejected === handler) onTokenRejected = undefined;
  };
}

// token 只加在同源的 /api 請求上（相對路徑且以 /api/ 開頭），其他路徑一律不加
const sendsToken = (path: string) => path.startsWith('/api/');

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const token = sendsToken(path) ? await accessToken() : null;
  const headers = new Headers(options?.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(path, { ...options, headers, cache: 'no-store' });
  if (!response.ok) {
    if (response.status === 401 && token) onTokenRejected?.(token);
    const detail = await response.json().catch(() => ({})) as Partial<ApiError>;
    throw new RequestError(response.status, detail.error ?? '目前無法完成操作，請再試一次。');
  }
  return await response.json() as T;
}

export function post<T>(path: string, payload: unknown, signal?: AbortSignal) {
  return request<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
}

export function problemText(problem: unknown) {
  if (problem instanceof TypeError) return '暫時無法連線，請稍後重試。';
  return problem instanceof Error ? problem.message : '操作未完成，請再試一次。';
}
