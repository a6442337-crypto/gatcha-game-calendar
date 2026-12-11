// 뽑기 재화를 주는 일정 고르기 (config/rewards.json)
//  - 정기 콘텐츠: 규칙표의 match 낱말이 제목에 있으면 그 콘텐츠로 보고, 확인된 한 회차 재화량을 붙임
//  - 매월 같은 날 초기화되는 콘텐츠(cycle.monthlyDay)는 수집이 놓쳐도 일정을 만들어 넣음
//  - 한정 이벤트: 수집 AI가 공지에서 읽은 rewards(재화 이름·양)를 뽑기 수로 바꿔 minPulls 이상이면 표시
const DAY = 86400000;
const squash = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s·•:'"「」『』\[\]()<>《》〈〉]/g, '');

export function matchRule(e, g) {
  const t = squash(e.title);
  return (g?.rules || []).find((r) => (r.match || [r.name]).some((m) => squash(m) && t.includes(squash(m)))) || null;
}

/** AI가 읽은 보상 목록을 기본 재화 양으로 환산 (규칙표에 없는 재화는 셈하지 않음) */
export function rewardValue(rewards, g) {
  const keys = Object.keys(g?.currencies || {}).sort((a, b) => b.length - a.length);
  let base = 0;
  const parts = [];
  for (const r of rewards || []) {
    const key = keys.find((k) => squash(r.currency).includes(squash(k)));
    if (!key) continue;
    base += r.amount * g.currencies[key];
    parts.push(`${r.currency} ${r.amount.toLocaleString('ko-KR')}`);
  }
  return { base, detail: parts.join(', ') };
}

const toPulls = (amount, g) => (amount && g?.perPull ? Math.floor((amount / g.perPull) * 10) / 10 : null);

/** 일정마다 e.reward = { kind: 'regular'|'limited', name, currency, amount, pulls, max, note, detail } */
export function applyRewards(events, conf = {}) {
  const minPulls = conf.minPulls ?? 1;
  for (const e of events) {
    delete e.reward;
    if (e.type === 'banner') continue;
    const g = conf.games?.[e.game];
    if (!g) continue;
    const rule = matchRule(e, g);
    const ai = rewardValue(e.rewards, g);
    if (rule) {
      const amount = rule.amount ?? (ai.base || null);
      e.reward = { kind: 'regular', name: rule.name, currency: g.currency, amount, pulls: toPulls(amount, g), max: rule.amount != null, ...(rule.amountNote ? { note: rule.amountNote } : {}) };
    } else if (ai.base && g.perPull && ai.base / g.perPull >= (g.minPulls ?? minPulls)) {
      e.reward = { kind: 'limited', currency: g.currency, amount: ai.base, pulls: toPulls(ai.base, g), max: false, detail: ai.detail };
    }
  }
  return events;
}

/** 매월 같은 날 초기화되는 정기 콘텐츠 일정 만들기 (이미 수집된 같은 회차가 있으면 만들지 않음) */
export function cycleEvents(conf = {}, games = [], existing = [], now = new Date()) {
  const out = [];
  for (const [gid, g] of Object.entries(conf.games || {})) {
    const game = games.find((x) => x.id === gid);
    const server = game?.servers?.[0];
    if (!server || game.enabled === false) continue;
    const off = parseOffset(server.utcOffset);
    for (const rule of g.rules || []) {
      const day = rule.cycle?.monthlyDay;
      if (!day) continue;
      const [hh, mm] = String(rule.cycle.resetTime || '04:00').split(':').map(Number);
      const local = new Date(now.getTime() + off);
      for (let k = -1; k <= 2; k++) {
        const y = local.getUTCFullYear(), m = local.getUTCMonth() + k;
        const start = Date.UTC(y, m, day, hh, mm) - off;
        const end = Date.UTC(y, m + 1, day, hh, mm) - off;
        if (end < now.getTime() - 3 * DAY || start > now.getTime() + 45 * DAY) continue;
        const dup = existing.some((x) => x.game === gid && x.type !== 'banner' && matchRule(x, g) === rule && Math.abs(new Date(x.start).getTime() - start) <= 2 * DAY);
        if (dup) continue;
        const ym = new Date(start + off).toISOString().slice(0, 7);
        out.push({
          id: `rule-${gid}-${rule.id}-${ym}`,
          game: gid,
          server: server.id,
          type: 'event',
          title: `${rule.name} (${Number(ym.slice(5))}월)`,
          description: `매월 ${day}일 초기화되는 정기 콘텐츠예요. 규칙표로 만든 일정이라 공지와 다를 수 있어요.`,
          start: new Date(start).toISOString(),
          end: new Date(end).toISOString(),
          allDay: false,
          confidence: 0.8,
          status: 'confirmed',
          basis: 'rule',
          major: false,
          generated: true,
          sources: rule.source ? [{ title: `${rule.name} 재화량·주기 출처`, url: rule.source }] : [],
        });
      }
    }
  }
  return out;
}

function parseOffset(s) {
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(String(s || '+09:00'));
  if (!m) return 9 * 3600000;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000;
}

/** 이번 달(한국 시간)에 시작하는, 재화량을 아는 일정의 게임별 합계 */
export function monthlyTotals(events, conf = {}, now = new Date()) {
  const ym = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 7);
  const sums = {};
  for (const e of events) {
    if (!e.reward?.amount) continue;
    if (new Date(new Date(e.start).getTime() + 9 * 3600000).toISOString().slice(0, 7) !== ym) continue;
    const g = conf.games?.[e.game];
    sums[e.game] ||= { currency: g?.currency, amount: 0 };
    sums[e.game].amount += e.reward.amount;
  }
  for (const [gid, s] of Object.entries(sums)) s.pulls = toPulls(s.amount, conf.games?.[gid]);
  return sums;
}
