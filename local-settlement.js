/* 현지 정산: 여행 중 쓴 돈을 저장하고 사람별 정산을 계산한다. 사이트 로그인 쿠키로 보호된다. */
(() => {
  const root = document.querySelector('#local-settle');
  if (!root) return;
  const API = '/api/expenses';
  const DAYS = [['2026-12-17', '12.17 목 · 1일차'], ['2026-12-18', '12.18 금 · 2일차'], ['2026-12-19', '12.19 토 · 3일차'], ['2026-12-20', '12.20 일 · 4일차']];
  const CURRENCY = { HKD: 'HK$', MOP: 'MOP', KRW: '원' };
  const METHOD = { card: '💳 카드', cash: '💵 현금' };
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const won = n => `${Math.round(n).toLocaleString('ko-KR')}원`;
  const money = (amount, currency) => currency === 'KRW' ? won(amount) : `${CURRENCY[currency]} ${Number(amount).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  const $ = sel => root.querySelector(sel);
  const DEFAULT_PAYER = '박수현';
  let state = null;

  async function call(method, { body, query = '' } = {}) {
    const res = await fetch(API + query, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok) throw Object.assign(new Error(data.error || '요청에 실패했어요.'), { status: res.status });
    return data;
  }

  function showStatus(message) {
    $('.ls-app').hidden = true;
    $('.ls-status').hidden = false;
    $('.ls-status').textContent = message;
  }

  async function load() {
    try {
      state = await call('GET');
      $('.ls-status').hidden = true;
      $('.ls-app').hidden = false;
      buildForm();
      render();
    } catch (error) {
      showStatus(error.status === 401 ? '로그인이 풀렸어요. 페이지를 새로고침해서 다시 들어와 주세요.' : error.message);
    }
  }

  function today() {
    const d = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); // Hong Kong time
    return DAYS.some(([v]) => v === d) ? d : DAYS[0][0];
  }

  function buildForm() {
    const f = $('.ls-form');
    if (f.dataset.ready) return;
    f.dataset.ready = '1';
    f.date.innerHTML = DAYS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
    f.date.value = today();
    f.payer.innerHTML = state.members.map(m => `<option>${esc(m)}</option>`).join('');
    f.payer.value = DEFAULT_PAYER;
    $('.ls-people').innerHTML = state.members.map(m => `<label><input type="checkbox" name="participants" value="${esc(m)}" checked> ${esc(m)}</label>`).join('');
    f.addEventListener('input', preview);
    preview();
  }

  function dayRate(day, currency) {
    if (currency === 'KRW') return 1;
    return state.dayRates?.[day]?.[currency] || 0;
  }

  function rateLine(day) {
    const r = state.dayRates?.[day];
    const label = (DAYS.find(([v]) => v === day) || [day, day])[1].split(' · ')[0];
    if (!r) return '';
    const note = { live: '오늘 환율', ecb: '그날 유럽중앙은행 기준 환율', forecast: '아직 오지 않은 날이라 지금 환율로 계산, 그날이 되면 그날 환율로 바뀌어요', fallback: '환율을 불러오지 못해 임시 환율' }[r.source] || '';
    return `${label} 환율 · 1 HK$ ≈ ${r.HKD}원 · 1 MOP ≈ ${r.MOP}원 (${note})`;
  }

  function preview() {
    const f = $('.ls-form');
    $('.ls-rate').textContent = rateLine(f.date.value);
    const amount = Number(f.amount.value);
    const rate = dayRate(f.date.value, f.currency.value);
    const count = f.querySelectorAll('[name=participants]:checked').length;
    $('.ls-preview').textContent = amount > 0 ? `≈ ${won(amount * rate)}${count ? ` · 1인 약 ${won(amount * rate / count)}` : ''}` : '';
  }

  function balances(expenses) {
    const rows = Object.fromEntries(state.members.map(m => [m, { paid: 0, share: 0 }]));
    for (const e of expenses) {
      rows[e.payer].paid += e.krw;
      for (const p of e.participants) rows[p].share += e.krw / e.participants.length;
    }
    return state.members.map(m => ({ name: m, ...rows[m], net: rows[m].paid - rows[m].share }));
  }

  // 받을 사람과 낼 사람을 큰 금액부터 짝지어 송금 횟수를 줄인다.
  function transfers(list) {
    const give = list.filter(r => r.net < -5).map(r => ({ name: r.name, left: -r.net })).sort((a, b) => b.left - a.left);
    const take = list.filter(r => r.net > 5).map(r => ({ name: r.name, left: r.net })).sort((a, b) => b.left - a.left);
    const out = [];
    let i = 0, j = 0;
    while (i < give.length && j < take.length) {
      const pay = Math.min(give[i].left, take[j].left);
      out.push({ from: give[i].name, to: take[j].name, amount: Math.round(pay / 10) * 10 });
      give[i].left -= pay; take[j].left -= pay;
      if (give[i].left < 5) i++;
      if (take[j].left < 5) j++;
    }
    return out.filter(t => t.amount > 0);
  }

  function render() {
    const expenses = [...state.expenses].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
    const total = expenses.reduce((s, e) => s + e.krw, 0);
    const byMethod = m => expenses.filter(e => e.method === m);
    const foreign = (list, cur) => list.filter(e => e.currency === cur).reduce((s, e) => s + e.amount, 0);
    const cash = byMethod('cash');
    const card = byMethod('card');
    $('.ls-summary').innerHTML = `
      <article class="ls-total"><span>현지에서 쓴 돈 · ${expenses.length}건</span><strong>${won(total)}</strong><small>8명 나누면 1인 약 ${won(total / 8)}</small></article>
      <article><span>${METHOD.card}</span><strong>${won(card.reduce((s, e) => s + e.krw, 0))}</strong><small>${card.length}건</small></article>
      <article><span>${METHOD.cash}</span><strong>${won(cash.reduce((s, e) => s + e.krw, 0))}</strong><small>${['HKD', 'MOP', 'KRW'].map(c => foreign(cash, c) ? money(foreign(cash, c), c) : '').filter(Boolean).join(' · ') || '현금 사용 없음'}</small></article>`;

    $('.ls-list').innerHTML = expenses.length ? DAYS.map(([d, label]) => {
      const items = expenses.filter(e => e.date === d);
      if (!items.length) return '';
      return `<h4>${label} <small>${won(items.reduce((s, e) => s + e.krw, 0))}</small></h4><ul>${items.map(e => `
        <li class="ls-item">
          <div class="ls-item-main"><b>${esc(e.title)}</b><span class="ls-method ${e.method}">${METHOD[e.method]}</span>
            <small>결제 ${esc(e.payer)} · ${e.participants.length === state.members.length ? '8명 모두' : esc(e.participants.join(', '))}${e.memo ? ` · ${esc(e.memo)}` : ''}</small></div>
          <div class="ls-item-amount"><b>${money(e.amount, e.currency)}</b>${e.currency === 'KRW' ? '' : `<small>≈ ${won(e.krw)}</small><small>그날 환율 1 ${CURRENCY[e.currency]} = ${e.rate}원</small>`}</div>
          <button type="button" class="ls-delete" data-id="${esc(e.id)}" aria-label="${esc(e.title)} 삭제">삭제</button>
        </li>`).join('')}</ul>`;
    }).join('') : '<p class="ls-empty">아직 적은 지출이 없어요. 위에서 첫 지출을 추가해 보세요.</p>';

    const list = balances(expenses);
    $('.ls-balance').innerHTML = `<table class="budget-table ls-table"><thead><tr><th scope="col">이름</th><th scope="col">낸 돈</th><th scope="col">내 몫</th><th scope="col">정산</th></tr></thead><tbody>${list.map(r => `
      <tr><th scope="row">${esc(r.name)}</th><td>${won(r.paid)}</td><td>${won(r.share)}</td><td class="${r.net > 5 ? 'plus' : r.net < -5 ? 'minus' : ''}">${r.net > 5 ? `받을 돈 ${won(r.net)}` : r.net < -5 ? `낼 돈 ${won(-r.net)}` : '0원'}</td></tr>`).join('')}</tbody></table>`;
    const moves = transfers(list);
    $('.ls-transfers').innerHTML = moves.length ? `<ul>${moves.map(t => `<li><b>${esc(t.from)}</b> → <b>${esc(t.to)}</b> <span>${won(t.amount)}</span></li>`).join('')}</ul>` : '<p class="ls-empty">지금은 주고받을 돈이 없어요.</p>';
  }

  $('.ls-form').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('[type=submit]');
    const body = {
      date: f.date.value, title: f.what.value, amount: f.amount.value, currency: f.currency.value,
      method: f.pay.value, payer: f.payer.value, memo: f.memo.value,
      participants: [...f.querySelectorAll('[name=participants]:checked')].map(i => i.value)
    };
    btn.disabled = true;
    $('.ls-form-msg').textContent = '저장하는 중…';
    try {
      state = await call('POST', { body });
      f.what.value = ''; f.amount.value = ''; f.memo.value = '';
      $('.ls-form-msg').textContent = '저장했어요.';
      preview();
      render();
    } catch (error) {
      if (error.status === 401) return showStatus('로그인이 풀렸어요. 페이지를 새로고침해서 다시 들어와 주세요.');
      $('.ls-form-msg').textContent = error.message;
    } finally { btn.disabled = false; }
  });

  root.addEventListener('click', async e => {
    const all = e.target.closest('[data-people]');
    if (all) {
      root.querySelectorAll('[name=participants]').forEach(i => { i.checked = all.dataset.people === 'all'; });
      preview();
      return;
    }
    const del = e.target.closest('.ls-delete');
    if (!del) return;
    const item = state.expenses.find(x => x.id === del.dataset.id);
    if (!item || !confirm(`"${item.title}" 지출을 지울까요? 되돌릴 수 없어요.`)) return;
    del.disabled = true;
    try {
      state = await call('DELETE', { query: `?id=${encodeURIComponent(item.id)}` });
      render();
    } catch (error) {
      if (error.status === 401) return showStatus('로그인이 풀렸어요. 페이지를 새로고침해서 다시 들어와 주세요.');
      alert(error.message);
      del.disabled = false;
    }
  });

  $('.ls-refresh').addEventListener('click', load);

  load();
})();
