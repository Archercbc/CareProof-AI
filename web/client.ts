import type { ApiError } from '../shared/demo.js';

export function casePath(path: string, caseId?: string) {
  return caseId ? path + '?caseId=' + encodeURIComponent(caseId) : path;
}

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...options, cache: 'no-store' });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({})) as Partial<ApiError>;
    throw new RequestError(response.status, detail.error ?? '目前無法完成操作，請再試一次。');
  }
  return await response.json() as T;
}

export function post<T>(path: string, payload: unknown) {
  return request<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function problemText(problem: unknown) {
  if (problem instanceof TypeError) return '暫時無法連線，請稍後重試。';
  return problem instanceof Error ? problem.message : '操作未完成，請再試一次。';
}
