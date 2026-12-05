export const session = {
  get token() { return localStorage.getItem('token'); },
  set token(v) { v ? localStorage.setItem('token', v) : localStorage.removeItem('token'); },
};

/** Last answer for each address, kept in memory only, so a page seen before shows at once while it refreshes. */
export const cache = new Map();

/**
 * A request that gets no answer would leave "Loading…" on screen for ever. Reading is safe to repeat, so give up
 * after 25 seconds and try again (a sleeping free server can need about a minute). Saving is never repeated.
 */
async function send(method, url, options) {
  if (method !== 'GET') return fetch(url, options);
  for (let attempt = 1; ; attempt++) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 25000);
    try {
      const res = await fetch(url, { ...options, signal: stop.signal });
      if (![502, 503, 504].includes(res.status) || attempt === 3) return res;
      await new Promise((done) => setTimeout(done, 2000));
    } catch {
      if (attempt === 3) throw new Error('The server did not answer. Check your internet, then try again.');
      await new Promise((done) => setTimeout(done, 1000));
    } finally {
      clearTimeout(timer); // the time limit is for the answer to start, not for a large download
    }
  }
}

async function request(method, url, body) {
  if (url === '/auth/login') cache.clear(); // never show one person's data to the next
  const isForm = body instanceof FormData;
  const res = await send(method, `/api${url}`, {
    method,
    headers: {
      ...(session.token && { Authorization: `Bearer ${session.token}` }),
      ...(body && !isForm && { 'Content-Type': 'application/json' }),
    },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  if (res.status === 423) { sessionStorage.setItem('locked', '1'); session.token = null; window.location.assign('/'); }
  if (res.status === 401 && url !== '/auth/login') { session.token = null; window.location.assign('/'); }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.error || 'Request failed'), { details: data.details });
  }
  return res;
}

export const api = {
  get: (url) => request('GET', url).then((r) => r.json()),
  post: (url, body = {}) => request('POST', url, body).then((r) => r.json()),
  put: (url, body) => request('PUT', url, body).then((r) => r.json()),
  del: (url) => request('DELETE', url).then((r) => r.json()),
  async download(url) {
    const res = await request('GET', url);
    const name = /filename="(.+?)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'download';
    const href = URL.createObjectURL(await res.blob());
    Object.assign(document.createElement('a'), { href, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
    return res.headers.get('X-Backup-Id');
  },
};

export const qs = (o) => {
  const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null));
  return p.size ? `?${p}` : '';
};
