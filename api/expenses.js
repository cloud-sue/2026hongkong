// On-site expenses for the family trip, kept in one private Vercel Blob JSON file.
// Requests must carry the site login cookie set by middleware.js.
// Amounts are converted to KRW with the exchange rate of the day each expense was spent.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { get, put, BlobPreconditionFailedError } from '@vercel/blob';

const FILE = 'settlement/expenses.json';
const MEMBERS = ['노홍미', '박경진', '박관재', '박수현', '박시현', '윤정숙', '윤홍근', '윤홍영'];
const TRIP_DAYS = ['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'];
const CURRENCIES = ['HKD', 'MOP', 'KRW'];
const METHODS = ['card', 'cash'];
const DATE_RE = /^2026-12-(1[6-9]|2[01])$/;
// Used only if both rate services are unreachable (KRW per unit, 2026-12-07).
const FALLBACK = { HKD: 168.29, MOP: 163.4 };
// The pataca is pegged to the Hong Kong dollar at about 1.03 MOP per HKD.
const MOP_PER_HKD = 1.03;

const round2 = n => Math.round(n * 100) / 100;
const hkToday = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

// The site middleware already blocks visitors without the login cookie; check it here too.
function signedIn(req) {
  const password = process.env.FAMILY_PASSCODE;
  if (!password) return false;
  const expected = createHash('sha256').update(`hk-family-site:${password}`).digest('hex');
  const cookie = String(req.headers.cookie || '').split(/;\s*/).find(p => p.startsWith('hk_site='));
  const given = cookie ? cookie.slice('hk_site='.length) : '';
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

// Today's market rate, including MOP (updated daily).
async function liveRates() {
  const res = await fetch('https://open.er-api.com/v6/latest/KRW', { signal: AbortSignal.timeout(4000) });
  const data = await res.json();
  if (data.result !== 'success' || !data.rates?.HKD || !data.rates?.MOP) throw new Error('live rate unavailable');
  return { HKD: round2(1 / data.rates.HKD), MOP: round2(1 / data.rates.MOP) };
}

// European Central Bank reference rate for a past date (weekends use the previous business day).
async function ecbRates(date) {
  const res = await fetch(`https://api.frankfurter.dev/v1/${date}?base=HKD&symbols=KRW`, { signal: AbortSignal.timeout(4000) });
  const data = await res.json();
  const hkd = data?.rates?.KRW;
  if (!hkd) throw new Error('ecb rate unavailable');
  return { HKD: round2(hkd), MOP: round2(hkd / MOP_PER_HKD), asOf: data.date };
}

// Works out the rate for each trip day. A rate captured live on a day becomes that day's
// fixed rate once the day is over; past days with no capture use the ECB rate for that date.
async function resolveRates(doc) {
  const today = hkToday();
  doc.rates ||= {};
  const days = [...new Set([...TRIP_DAYS, ...doc.expenses.map(e => e.date)])].sort();
  const out = {};
  let changed = false;
  let live;
  const getLive = async () => (live === undefined ? (live = await liveRates().catch(() => null)) : live);

  for (const day of days) {
    const saved = doc.rates[day];
    if (day < today) {
      if (saved && !saved.final && saved.capturedOn === day) { saved.final = true; changed = true; }
      if (saved?.final) { out[day] = saved; continue; }
      const ecb = await ecbRates(day).catch(() => null);
      if (ecb) {
        doc.rates[day] = { ...ecb, source: 'ecb', capturedOn: today, final: true };
        changed = true;
        out[day] = doc.rates[day];
      } else {
        out[day] = saved || { ...FALLBACK, source: 'fallback', final: false };
      }
      continue;
    }
    const now = await getLive();
    if (!now) { out[day] = saved || { ...FALLBACK, source: 'fallback', final: false }; continue; }
    if (day === today) {
      if (saved?.HKD !== now.HKD || saved?.MOP !== now.MOP || saved?.capturedOn !== today) {
        doc.rates[day] = { ...now, source: 'live', capturedOn: today, final: false };
        changed = true;
      }
      out[day] = doc.rates[day];
    } else {
      out[day] = { ...now, source: 'forecast', final: false };
    }
  }
  return { rates: out, changed };
}

async function readDoc() {
  const result = await get(FILE, { access: 'private', useCache: false });
  if (!result || result.statusCode !== 200) return { doc: { version: 1, expenses: [], rates: {} }, etag: null };
  const text = await new Response(result.stream).text();
  return { doc: JSON.parse(text), etag: result.blob.etag };
}

async function writeDoc(doc, etag) {
  const options = { access: 'private', contentType: 'application/json', addRandomSuffix: false };
  if (etag) Object.assign(options, { allowOverwrite: true, ifMatch: etag });
  await put(FILE, JSON.stringify(doc), options);
}

const isConflict = error => error instanceof BlobPreconditionFailedError || /already exists/i.test(String(error?.message));

// Read, change and write back; if someone else saved in between, start over.
async function update(change) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { doc, etag } = await readDoc();
    change(doc);
    try {
      await writeDoc(doc, etag);
      return;
    } catch (error) {
      if (!isConflict(error)) throw error;
    }
  }
  throw new Error('busy');
}

// Current expenses priced at their day's rate. Newly fixed rates are saved on the way.
async function snapshot() {
  const { doc, etag } = await readDoc();
  const { rates, changed } = await resolveRates(doc);
  if (changed) {
    try { await writeDoc(doc, etag); } catch (error) { if (!isConflict(error)) console.error('saving rates failed', error); }
  }
  const expenses = doc.expenses.map(e => {
    const rate = e.currency === 'KRW' ? 1 : rates[e.date]?.[e.currency] ?? FALLBACK[e.currency];
    return { ...e, rate, krw: Math.round(e.amount * rate) };
  });
  const dayRates = Object.fromEntries(Object.entries(rates).map(([day, r]) => [day, { HKD: r.HKD, MOP: r.MOP, source: r.source, final: !!r.final }]));
  return { members: MEMBERS, today: hkToday(), dayRates, expenses };
}

function clean(body) {
  const text = (v, max) => String(v ?? '').trim().slice(0, max);
  const amount = Number(body?.amount);
  const participants = Array.isArray(body?.participants) ? [...new Set(body.participants.map(String))] : [];
  const expense = {
    id: randomUUID(),
    date: text(body?.date, 10),
    title: text(body?.title, 60),
    amount: Math.round(amount * 100) / 100,
    currency: text(body?.currency, 3).toUpperCase(),
    method: text(body?.method, 4),
    payer: text(body?.payer, 10),
    participants: MEMBERS.filter(m => participants.includes(m)),
    memo: text(body?.memo, 120),
    createdAt: new Date().toISOString()
  };
  if (!DATE_RE.test(expense.date)) return { error: '날짜는 12월 16일~21일 사이로 골라 주세요.' };
  if (!expense.title) return { error: '어디에 썼는지 적어 주세요.' };
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return { error: '금액을 확인해 주세요.' };
  if (!CURRENCIES.includes(expense.currency)) return { error: '통화를 골라 주세요.' };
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
  try {
    if (req.method === 'GET') return send(res, 200, await snapshot());
    if (req.method === 'POST') {
      const { expense, error } = clean(req.body);
      if (error) return send(res, 400, { error });
      await update(d => { d.expenses.push(expense); });
      return send(res, 201, await snapshot());
    }
    if (req.method === 'DELETE') {
      const id = String(req.query?.id ?? '');
      await update(d => { d.expenses = d.expenses.filter(e => e.id !== id); });
      return send(res, 200, await snapshot());
    }
    res.setHeader('Allow', 'GET, POST, DELETE');
    return send(res, 405, { error: '지원하지 않는 요청이에요.' });
  } catch (error) {
    console.error('expenses api failed', error);
    return send(res, 500, { error: '저장소에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.' });
  }
}
