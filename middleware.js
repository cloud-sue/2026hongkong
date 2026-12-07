// Site-wide password gate. Every page, file and API call needs the login cookie,
// except the share preview image used for link previews. /api/login sets the cookie.
import { next } from '@vercel/functions';

export const config = { matcher: ['/((?!assets/share/).*)'] };

const COOKIE = 'hk_site';
const SITE_URL = 'https://hongkong-family-trip-neon.vercel.app';

async function siteToken(password) {
  const data = new TextEncoder().encode(`hk-family-site:${password}`);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function readCookie(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return '';
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function safeNext(value) {
  const to = String(value || '/');
  return to.startsWith('/') && !to.startsWith('//') && !to.startsWith('/__') && !to.startsWith('/api/') ? to : '/';
}

function loginPage(to, failed) {
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>윤가네 × 박가네, 홍콩 가는 날</title>
<meta name="robots" content="noindex">
<meta property="og:title" content="윤가네 × 박가네, 홍콩 가는 날"><meta property="og:description" content="가족 비밀번호를 넣고 들어와요.">
<meta property="og:image" content="${SITE_URL}/assets/share/family-preview.png"><meta property="og:url" content="${SITE_URL}/">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;700&display=swap" rel="stylesheet">
<style>
:root{--paper:#f4efdf;--red:#b62c24;--green:#183c32;--ink:#252f28;--line:#cbc9b5;--muted:#77796a}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--paper);color:var(--ink);font-family:'Noto Sans KR',sans-serif}
main{width:100%;max-width:380px;border:1px solid var(--line);background:#faf7ed;padding:32px 28px}
.mark{display:inline-grid;place-items:center;width:44px;height:44px;background:var(--red);color:#fff;font-weight:700;font-size:22px}
.eyebrow{margin:20px 0 6px;font-size:11px;letter-spacing:2px;color:var(--red)}h1{margin:0 0 6px;font-size:22px}p{margin:0;color:var(--muted);font-size:13px;line-height:1.7}
label{display:block;margin-top:24px;font-size:12px;font-weight:700}input{width:100%;margin-top:8px;padding:12px 14px;border:1px solid var(--line);background:#fffdf6;font-size:16px;font-family:inherit}
button{width:100%;margin-top:12px;padding:12px;border:0;background:var(--green);color:var(--paper);font-weight:700;font-size:15px;font-family:inherit;cursor:pointer}
.error{margin-top:12px;color:var(--red);font-size:13px}
</style></head><body><main>
<span class="mark" aria-hidden="true">港</span>
<div class="eyebrow">FAMILY ONLY</div><h1>윤가네 × 박가네, 홍콩 가는 날</h1><p>가족 비밀번호를 넣으면 들어갈 수 있어요.<br>이 기기에서는 30일 동안 기억해요.</p>
<form method="post" action="/api/login"><input type="hidden" name="next" value="${esc(to)}">
<label for="password">가족 비밀번호</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
${failed ? '<p class="error" role="alert">비밀번호가 맞지 않아요.</p>' : ''}
<button type="submit">들어가기</button></form></main></body></html>`;
  return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export default async function middleware(request) {
  const password = process.env.FAMILY_PASSCODE;
  if (!password) return new Response('사이트 비밀번호가 아직 설정되지 않았어요.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const url = new URL(request.url);
  const expected = await siteToken(password);
  const secure = url.protocol === 'https:' ? '; Secure' : '';

  if (url.pathname === '/api/login') return next();
  if (url.pathname === '/__login') return loginPage(safeNext(url.searchParams.get('next')), url.searchParams.has('failed'));
  if (url.pathname === '/__logout') {
    return new Response(null, { status: 303, headers: { Location: '/', 'Cache-Control': 'no-store', 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}` } });
  }
  if (sameText(readCookie(request, COOKIE), expected)) return next();
  if (url.pathname.startsWith('/api/')) return Response.json({ error: '다시 로그인해 주세요.' }, { status: 401 });
  return loginPage(url.pathname + url.search, false);
}
