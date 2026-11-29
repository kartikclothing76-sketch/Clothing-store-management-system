export const session = {
  get token() { return localStorage.getItem('token'); },
  set token(v) { v ? localStorage.setItem('token', v) : localStorage.removeItem('token'); },
};

/** Last answer for each address, kept in memory only. Any change or sign-in/out empties it. */
export const cache = new Map();

async function request(method, url, body) {
  if (method !== 'GET') cache.clear();
  const isForm = body instanceof FormData;
  const res = await fetch(`/api${url}`, {
    method,
    headers: {
      ...(session.token && { Authorization: `Bearer ${session.token}` }),
      ...(body && !isForm && { 'Content-Type': 'application/json' }),
    },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  if (method !== 'GET') cache.clear();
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
  },
};

export const qs = (o) => {
  const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null));
  return p.size ? `?${p}` : '';
};
