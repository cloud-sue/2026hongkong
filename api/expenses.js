// On-site expenses for the family trip, kept in one private Vercel Blob JSON file.
// Requests must carry the site login cookie set by middleware.js.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { get, put, BlobPreconditionFailedError } from '@vercel/blob';

const FILE = 'settlement/expenses.json';
const MEMBERS = ['노홍미', '박경진', '박관재', '박수현', '박시현', '윤정숙', '윤홍근', '윤홍영'];
// KRW per 1 unit, 2026-12-07. Each saved expense keeps the rate it was saved with.
const RATES = { HKD: 168.29, MOP: 163.4, KRW: 1 };
const RATE_DATE = '2026-12-07';
const METHODS = ['card', 'cash'];
const DATE_RE = /^2026-12-(1[6-9]|2[01])$/;

// The site middleware already blocks visitors without the login cookie; check it here too.
function signedIn(req) {
  const password = process.env.FAMILY_PASSCODE;
  if (!password) return false;
  const expected = createHash('sha256').update(`hk-family-site:${password}`).digest('hex');
  const cookie = String(req.headers.cookie || '').split(/;\s*/).find(p => p.startsWith('hk_site='));
  const given = cookie ? cookie.slice('hk_site='.length) : '';
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

async function readDoc() {
  const result = await get(FILE, { access: 'private', useCache: false });
  if (!result || result.statusCode !== 200) return { doc: { version: 1, expenses: [] }, etag: null };
  const text = await new Response(result.stream).text();
  return { doc: JSON.parse(text), etag: result.blob.etag };
}

async function writeDoc(doc, etag) {
  const options = { access: 'private', contentType: 'application/json', addRandomSuffix: false };
  if (etag) Object.assign(options, { allowOverwrite: true, ifMatch: etag });
  await put(FILE, JSON.stringify(doc), options);
}

// Read, change and write back; if someone else saved in between, start over.
async function update(change) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { doc, etag } = await readDoc();
    change(doc);
    try {
      await writeDoc(doc, etag);
      return doc;
    } catch (error) {
      if (!(error instanceof BlobPreconditionFailedError) && !/already exists/i.test(String(error?.message))) throw error;
    }
  }
  throw new Error('busy');
}

function clean(body) {
  const text = (v, max) => String(v ?? '').trim().slice(0, max);
  const amount = Number(body?.amount);
  const currency = text(body?.currency, 3).toUpperCase();
  const participants = Array.isArray(body?.participants) ? [...new Set(body.participants.map(String))] : [];
  const expense = {
    id: randomUUID(),
    date: text(body?.date, 10),
    title: text(body?.title, 60),
    amount: Math.round(amount * 100) / 100,
    currency,
    rate: RATES[currency],
    krw: Math.round(amount * (RATES[currency] ?? 0)),
    method: text(body?.method, 4),
    payer: text(body?.payer, 10),
    participants: MEMBERS.filter(m => participants.includes(m)),
    memo: text(body?.memo, 120),
    createdAt: new Date().toISOString()
  };
  if (!DATE_RE.test(expense.date)) return { error: '날짜는 12월 16일~21일 사이로 골라 주세요.' };
  if (!expense.title) return { error: '어디에 썼는지 적어 주세요.' };
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return { error: '금액을 확인해 주세요.' };
  if (!(currency in RATES)) return { error: '통화를 골라 주세요.' };
  if (!METHODS.includes(expense.method)) return { error: '카드인지 현금인지 골라 주세요.' };
  if (!MEMBERS.includes(expense.payer)) return { error: '결제한 사람을 골라 주세요.' };
  if (!expense.participants.length) return { error: '나눌 사람을 한 명 이상 골라 주세요.' };
  return { expense };
}

const send = (res, status, payload) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(payload);
};

export default async function handler(req, res) {
  if (!signedIn(req)) return send(res, 401, { error: '다시 로그인해 주세요.' });
  const meta = { members: MEMBERS, rates: RATES, rateDate: RATE_DATE };
  try {
    if (req.method === 'GET') {
      const { doc } = await readDoc();
      return send(res, 200, { ...meta, expenses: doc.expenses });
    }
    if (req.method === 'POST') {
      const { expense, error } = clean(req.body);
      if (error) return send(res, 400, { error });
      const doc = await update(d => { d.expenses.push(expense); });
      return send(res, 201, { ...meta, expenses: doc.expenses });
    }
    if (req.method === 'DELETE') {
      const id = String(req.query?.id ?? '');
      const doc = await update(d => { d.expenses = d.expenses.filter(e => e.id !== id); });
      return send(res, 200, { ...meta, expenses: doc.expenses });
    }
    res.setHeader('Allow', 'GET, POST, DELETE');
    return send(res, 405, { error: '지원하지 않는 요청이에요.' });
  } catch (error) {
    console.error('expenses api failed', error);
    return send(res, 500, { error: '저장소에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.' });
  }
}
