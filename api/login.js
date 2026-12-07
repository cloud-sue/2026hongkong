// Checks the family password and sets the site login cookie read by middleware.js.
import { createHash, timingSafeEqual } from 'node:crypto';

const COOKIE = 'hk_site';
const siteToken = password => createHash('sha256').update(`hk-family-site:${password}`).digest('hex');

function safeNext(value) {
  const to = String(value || '/');
  return to.startsWith('/') && !to.startsWith('//') && !to.startsWith('/__') && !to.startsWith('/api/') ? to : '/';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).send('Method not allowed');
  }
  const password = process.env.FAMILY_PASSCODE;
  if (!password) return res.status(503).send('사이트 비밀번호가 아직 설정되지 않았어요.');

  const body = req.body || {};
  const to = safeNext(body.next);
  const given = siteToken(String(body.password || ''));
  const expected = siteToken(password);
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';

  if (timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    res.setHeader('Set-Cookie', `${COOKIE}=${expected}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax${secure}`);
    return res.redirect(303, to);
  }
  await new Promise(r => setTimeout(r, 700));
  return res.redirect(303, `/__login?failed=1&next=${encodeURIComponent(to)}`);
}
