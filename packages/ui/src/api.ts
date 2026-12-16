/** API client: same-origin cookie session + CSRF header. Errors carry the server's message and field details. */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details: Record<string, string> = {},
    /** Server error code (e.g. invalid_credentials) and per-field messages. */
    public code: string | null = null,
    public fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

const BASE = '/api/v1';
/** Called on a 401 with the API path. Only the staff app installs one (the public website has no session). */
let onUnauthorized: (path: string) => void = () => {};
export const setUnauthorizedHandler = (fn: (path: string) => void) => (onUnauthorized = fn);

async function call<T>(method: string, path: string, data?: unknown, isForm = false): Promise<T> {
  const headers: Record<string, string> = { 'X-BSP-Request': '1' };
  let body: BodyInit | undefined;
  if (isForm) body = data as FormData;
  else if (data !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(data);
  }
  const res = await fetch(BASE + path, { method, headers, body, credentials: 'same-origin' });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    if (res.status === 401) onUnauthorized(path);
    throw new ApiError(res.status, json?.error?.message ?? `Request failed (${res.status})`, json?.error?.details ?? {}, json?.error?.code ?? null, json?.error?.fields ?? {});
  }
  return json as T;
}

export const api = {
  get: <T = any>(p: string) => call<T>('GET', p),
  post: <T = any>(p: string, d: unknown = {}) => call<T>('POST', p, d),
  put: <T = any>(p: string, d: unknown = {}) => call<T>('PUT', p, d),
  patch: <T = any>(p: string, d: unknown = {}) => call<T>('PATCH', p, d),
  /** Multipart post (public forms: JSON payload + files). */
  postForm: <T = any>(p: string, fd: FormData) => call<T>('POST', p, fd, true),
};

/** Links for files and generated PDFs (opened in a new tab; cookie travels with it). */
export const fileUrl = (id: string) => `${BASE}/files/${id}`;
export const apiUrl = (p: string) => BASE + p;
