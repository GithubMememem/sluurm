const API_BASE = 'https://sluurm-backend-production.up.railway.app';
const TOKEN_KEY = 'sluurm-session-token';

async function request(path, options = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  const response = await fetch(API_BASE + path, {
    ...options,
    headers: {
      accept: 'application/json',
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...options.headers
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

export async function signup(username, password) {
  const data = await request('/api/auth/signup', { method: 'POST', body: JSON.stringify({ username, password }) });
  localStorage.setItem(TOKEN_KEY, data.token);
  return { username: data.username };
}
export async function login(username, password) {
  const data = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
  localStorage.setItem(TOKEN_KEY, data.token);
  return { username: data.username };
}
export async function getCurrentUser() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return null;
  try { return await request('/api/me'); }
  catch (error) {
    if (/sign in|required|token/i.test(error.message)) localStorage.removeItem(TOKEN_KEY);
    throw error;
  }
}
export function logout() { localStorage.removeItem(TOKEN_KEY); }
