// 일정 정규화 · 검증 · 중복 병합 로직 (순수 함수 → 테스트 가능)
import { createHash } from 'node:crypto';

export const TYPES = ['banner', 'event', 'update', 'maintenance', 'livestream', 'other'];
export const BASES = ['official', 'community', 'futuresight', 'datamine', 'rumor'];
// 주년·페스 등 큰 이벤트 판별 (AI 판단 보조)
// 큰 이벤트의 하위 이벤트(교환 코드·출석·무료 지급 등)는 큰 이벤트로 보지 않음
export const MINOR_RE = /(교환\s*코드|쿠폰|출석|무료|지급|미션|보상|챌린지|퀘스트|교환|사전\s*등록|굿즈|팝업\s*스토어|오프라인|부스|설문|공모전|정보\s*사이트|기념\s*방송|특별\s*방송)/;
export const MAJOR_RE = /(\d+\s*주년|하프\s*애니|반주년|anniversary|周年|페스(?!티벌\s*기원)|페스티벌|fes\b|ふぇす|콜라보|collab|발푸르기스)/i;
const DAY = 86400000;

/** 'YYYY-MM-DD' 또는 'YYYY-MM-DDTHH:mm(:ss)' (+offset 선택)을 Date로. offset이 없으면 서버 기본 offset 적용 */
export function parseDate(value, defaultOffset) {
  if (!value || typeof value !== 'string') return null;
  const v = value.trim();
  let m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return { date: new Date(`${v}T00:00:00${defaultOffset}`), allDay: true };
  m = v.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return null;
  let off = m[5] || defaultOffset;
  if (/^[+-]\d{4}$/.test(off)) off = `${off.slice(0, 3)}:${off.slice(3)}`;
  const d = new Date(`${m[1]}T${m[2]}${m[3] || ':00'}${off}`);
  return Number.isNaN(d.getTime()) ? null : { date: d, allDay: false };
}

const normTitle = (t) =>
  String(t || '')
    .toLowerCase()
    .replace(/[\s\-_:·・「」『』\[\]()（）<>《》"'"'!?.,~]/g, '');

function bigrams(s) {
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  if (s.length === 1) set.add(s);
  return set;
}

export function similarity(a, b) {
  const A = bigrams(normTitle(a));
  const B = bigrams(normTitle(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

function hostOf(url) {
  try { const u = new URL(url); return (u.hostname.replace(/^www\./, '') + u.pathname).toLowerCase(); } catch { return ''; }
}

export function isOfficial(url, officialDomains = []) {
  const h = hostOf(url);
  if (!h) return false;
  const host = h.split('/')[0];
  return officialDomains.some((d) => {
    const dd = d.toLowerCase();
    if (dd.includes('/')) return h === dd || h.startsWith(dd + '/'); // 예: x.com/GenshinImpact
    return host === dd || host.endsWith('.' + dd);
  });
}

/** LLM이 뽑은 원시 일정 → 정규화된 일정. 유효하지 않으면 { error } 반환 */
export function normalize(raw, game, server, now = new Date()) {
  const title = String(raw.title || '').trim();
  if (!title) return { error: '제목 없음' };
  const type = TYPES.includes(raw.type) ? raw.type : 'other';
  const s = parseDate(raw.start, server.utcOffset);
  if (!s) return { error: `시작일 해석 불가: ${raw.start}` };
  let e = parseDate(raw.end, server.utcOffset);
  if (e && e.date < s.date) e = null;
  let end = e?.date || null;
  if (end && e.allDay) end = new Date(end.getTime() + DAY); // 종일 일정의 종료일은 다음날 0시(배타적)
  const lastMoment = end || new Date(s.date.getTime() + DAY);
  if (lastMoment < new Date(now.getTime() - 30 * DAY)) return { error: '이미 지난 일정' };
  if (s.date > new Date(now.getTime() + 365 * DAY)) return { error: '1년 이후 일정(신뢰 불가)' };

  // 유출·테스트 서버·찌라시는 다루지 않음 / 미래시는 미래시가 있는 게임(game.futuresight)만
  if (raw.isRumor || raw.basis === 'datamine' || raw.basis === 'rumor') return { error: '유출·찌라시 제외' };
  if (raw.basis === 'futuresight' && !game.futuresight) return { error: '미래시 대상 게임 아님' };
  const sources = (raw.sources || [])
    .filter((x) => x && /^https?:\/\//.test(x.url || ''))
    .map((x) => ({ title: String(x.title || '').slice(0, 200), url: x.url }));
  const official = sources.some((x) => isOfficial(x.url, game.officialDomains));
  const trusted = sources.some((x) => isOfficial(x.url, game.trustedDomains || []));
  const confidence = Math.max(0, Math.min(1, Number(raw.confidence) || 0));
  // 근거 종류: official(공식) / community(기사·커뮤니티) / futuresight(미래시) / datamine(테스트 서버·유출)
  let basis = BASES.includes(raw.basis) ? raw.basis : official ? 'official' : 'community';
  if (raw.isRumor && !['futuresight', 'datamine'].includes(basis)) basis = 'rumor';
  // 확정 조건: 공식 출처 / 신뢰 사이트 + 신뢰도 0.8 이상 / 신뢰도 0.85 이상 + 서로 다른 사이트 2곳 이상
  const domains = new Set(sources.map((x) => { try { return new URL(x.url).hostname.replace(/^www\./, ''); } catch { return x.url; } }));
  let status = 'unverified';
  if (basis === 'futuresight' || basis === 'datamine' || basis === 'rumor') status = 'predicted';
  else if (official || (trusted && confidence >= 0.8) || (confidence >= 0.85 && domains.size >= 2)) status = 'confirmed';
  // 큰 이벤트는 이벤트·업데이트 성격일 때만 (주년 픽업·주년 방송은 일반 픽업/방송으로 취급)
  // 큰 이벤트: 제목에 주년·페스·콜라보 등이 명시된 이벤트·업데이트만 (AI 판단만으로는 지정하지 않음)
  const major = (type === 'event' || type === 'update' || type === 'other') && MAJOR_RE.test(title) && !MINOR_RE.test(title);

  return {
    event: {
      game: game.id,
      server: server.id,
      type,
      title: title.slice(0, 200),
      description: String(raw.description || '').trim().slice(0, 1000),
      start: s.date.toISOString(),
      end: end ? end.toISOString() : null,
      allDay: s.allDay && (!e || e.allDay),
      confidence,
      status,
      basis,
      major,
      rerun: type === 'banner' && (Boolean(raw.isRerun) || /복각|재픽업|rerun/i.test(title)),
      sources,
      ...(type === 'banner' && Array.isArray(raw.characters) && raw.characters.length
        ? { characters: [...new Set(raw.characters.map((c) => String(c || '').trim().slice(0, 40)).filter(Boolean))].slice(0, 12) }
        : {}),
      ...(type !== 'banner' && cleanRewards(raw.rewards).length ? { rewards: cleanRewards(raw.rewards) } : {}),
      ...(raw.community ? { community: raw.community } : {}),
    },
  };
}

/** AI가 적은 이벤트 보상 재화 정리: [{currency, amount}] (숫자가 있는 것만, 최대 6개) */
export function cleanRewards(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((r) => ({ currency: String(r?.currency || '').trim().slice(0, 30), amount: Math.round(Number(String(r?.amount ?? '').replace(/[,\s]/g, ''))) }))
    .filter((r) => r.currency && Number.isFinite(r.amount) && r.amount > 0 && r.amount < 1e6)
    .slice(0, 6);
}

export function makeId(ev) {
  const key = `${ev.game}|${ev.server}|${ev.type}|${ev.start.slice(0, 10)}|${normTitle(ev.title)}`;
  return createHash('sha1').update(key).digest('hex').slice(0, 12);
}

/** 같은 일정인지 판단: 같은 게임/서버/종류 + 시작일 ±1일 + 제목 유사 */
const GENERIC = new Set(['픽업', '모집', '크리스마스', '스토리', '육성', '시나리오', '링크', '콜라보', '컬래버', '할로윈', '신년', '설날', '발렌타인', '전용', '장비', '음동', '모듈', '튜닝', '획득', '보상', '패키지', '코스튬', '특수', '이벤트기원', '배너', '확률', '상승', '스카우트', '선택', '기원', '버전', '이벤트', '워프', '독점', '채널', '튜닝', '가챠', '헤드헌팅', '추출', '복각', '한정', '신규', '업데이트', '기간', '제1기', '제2기', '1기', '2기', '전반', '후반', '하반기', '상반기', '묶음', '광추', '무기', '캐릭터', '오퍼레이터', '에이전트', '공명자', '학생', '인격', '예정', '유출', '베타', '테섭', '미래시', '다음', '이번', '확정', '정보', '일정', '시작', '종료', '안내', '공지', '기념', '스킨', '의상', '수영복', '드레스', '불', '물', '번개', '바람', '얼음', '바위', '풀', '원소', '불꽃', '전기', '에테르', '물리', '빙결', '양자', '허수', '화염', '얼음', '원신', '스타레일', '붕괴', '젠레스', '존', '제로', '블루', '아카이브', '블아', '니케', '승리의', '여신', '우마무스메', '명일방주', '엔드필드', '명조', '림버스', '컴퍼니', '한섭', '일섭', '중섭', '글섭']);
const ONE = new Set(['및', '외', '등', '편', '신', '더', '전', '후', '기', '차', '의', '새', '첫', '각', '총', '약', '중', '탄', '부', '막', '장', '화', '판', '팀', '쪽']);
/** 픽업 제목에서 캐릭터 이름 후보 추출 (「배너 이름」, [말머리], 속성명, 게임명 제외) */
export function nameTokens(title) {
  const t = tokensOf(String(title || '').replace(/「[^」]*」|『[^』]*』|\[[^\]]*\]|【[^】]*】/g, ' '));
  // 괄호를 빼면 이름이 하나도 안 남는 경우(예: '이벤트 헤드헌팅 [지향 헤드헌팅]')는 괄호 안 내용으로
  return t.size ? t : tokensOf(String(title || '').replace(/[「」『』\[\]【】]/g, ' '));
}
function tokensOf(text) {
  return new Set(
    text
      .replace(/\(([^)]*)\)/g, ' $1 ')
      .replace(/\s*:\s*/g, ':') // '마리안 : 퀸' 같은 이름은 하나로
      .split(/[\s·•,、/&+|\-~'"‘’“”!?()]+/)
      .map((t) => t.split(':').filter((x) => x && !GENERIC.has(x)).join(':'))
      .map((t) => t.replace(/(의|과|와|및|이|가|을|를|은|는)$/, (m, _x, i, str) => (str.length > 2 ? '' : m)))
      .filter((t) => (t.length >= 2 || (/^[가-힣]$/.test(t) && !ONE.has(t))) && !GENERIC.has(t) && !/^\d|^[a-z]$/i.test(t) && /[가-힣a-z]/i.test(t))
  );
}

// ---- 이름 표기 차이 흡수 (미탸·미타·미티아 → 같은 이름) ----
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
function syllables(word) {
  return [...word].map((ch) => {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) return { raw: ch };
    return { cho: Math.floor(c / 588), jung: Math.floor((c % 588) / 28), jong: c % 28 };
  });
}
/** 이름을 자모열로 정규화: '티아'→'탸'처럼 ㅣ+아/어/오/우 축약을 합침 */
export function normName(word) {
  const sy = syllables(String(word).toLowerCase());
  const out = [];
  const MERGE = { 0: 2, 4: 6, 8: 12, 13: 17 }; // ㅏ→ㅑ, ㅓ→ㅕ, ㅗ→ㅛ, ㅜ→ㅠ
  for (let i = 0; i < sy.length; i++) {
    const a = sy[i], b = sy[i + 1];
    if (a.cho != null && b?.cho === 11 && a.jung === 20 && !a.jong && MERGE[b.jung] != null) {
      out.push({ cho: a.cho, jung: MERGE[b.jung], jong: b.jong }); i++; continue;
    }
    out.push(a);
  }
  const PLAIN = { 2: 0, 3: 1, 6: 4, 7: 5, 12: 8, 17: 13 }; // ㅑ→ㅏ ㅒ→ㅐ ㅕ→ㅓ ㅖ→ㅔ ㅛ→ㅗ ㅠ→ㅜ (표기 흔들림)
  return out.map((x) => (x.raw != null ? x.raw : CHO[x.cho] + JUNG[PLAIN[x.jung] ?? x.jung] + (x.jong || ''))).join('|');
}
function editDistance(a, b) {
  const A = a.split('|'), B = b.split('|');
  const dp = Array.from({ length: A.length + 1 }, (_, i) => [i, ...Array(B.length).fill(0)]);
  for (let j = 1; j <= B.length; j++) dp[0][j] = j;
  for (let i = 1; i <= A.length; i++) for (let j = 1; j <= B.length; j++) {
    // 음절 단위 비교, 음절 안에서 모음만 다르면 0.5
    const x = A[i - 1], y = B[j - 1];
    const cost = x === y ? 0 : x[0] === y[0] && x.slice(2) === y.slice(2) ? 0.5 : 1;
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
  }
  return dp[A.length][B.length];
}
/** 두 이름이 같은 캐릭터를 가리키는지 (표기 차이 허용) */
export function sameName(a, b) {
  if (a === b) return true;
  // '홍련:신살' vs '홍련' → 기본 이름으로 비교, 둘 다 변형 이름이면 전체 비교
  if (a.includes(':') !== b.includes(':')) { a = a.split(':')[0]; b = b.split(':')[0]; }
  else if (a.includes(':')) return a.split(':').every((p, i) => sameName(p, b.split(':')[i] || ''));
  if (a === b) return true;
  const x = normName(a), y = normName(b);
  if (x === y) return true;
  const len = Math.max(x.split('|').length, y.split('|').length);
  // 2음절 이름은 정규화 후 완전 일치만, 3음절은 모음 하나 차이까지, 4음절 이상은 한 글자 차이까지
  return len >= 3 && editDistance(x, y) <= (len >= 4 ? 1 : 0.5);
}
function countShared(A, B) {
  let n = 0;
  for (const b of B) if ([...A].some((a) => sameName(a, b))) n++;
  return n;
}
const spanOf = (e) => { const s = new Date(e.start).getTime(); return [s, e.end ? new Date(e.end).getTime() : s + 21 * DAY]; };
const isLatin = (t) => (String(t).match(/[a-z]/gi) || []).length > (String(t).match(/[가-힣]/g) || []).length;

/** 같은 픽업인지: 사전으로 찾은 캐릭터 이름 + 기간 겹침 + 배너 이름 */
const WEAPON_RE = /(무기|광추|w-?엔진|음동|신청)/i;
function sameBanner(a, b, dict, dt) {
  // 무기(광추·W-엔진) 배너와 캐릭터 배너는 같은 캐릭터 이름이 들어 있어도 별개
  if (WEAPON_RE.test(a.title) !== WEAPON_RE.test(b.title)) return false;
  const pa = bannerProfile(a, dict), pb = bannerProfile(b, dict);
  const A = pa.chars, B = pb.chars;
  const shared = countShared(A, B);
  const small = Math.min(A.size, B.size), big = Math.max(A.size, B.size);
  const subset = small > 0 && shared === small;
  const equal = subset && A.size === B.size;
  const [as, ae] = spanOf(a), [bs, be] = spanOf(b);
  const overlap = Math.min(ae, be) - Math.max(as, bs);
  const overlapRatio = overlap / Math.max(DAY, Math.min(ae - as, be - bs));
  const unv = (x) => x.status === 'unverified';
  const pred = a.status === 'predicted' || b.status === 'predicted';
  const loose = (x) => !x.end || unv(x);
  // 작은 쪽(캐릭터가 적은 쪽)
  const [sm, bg] = A.size < B.size || (A.size === B.size && loose(a) && !loose(b)) ? [a, b] : [b, a];

  if (shared >= 2 && dt <= 14 * DAY && (pa.known || pb.known ? subset || shared >= 3 : true)) return true;
  // 같은 캐릭터 구성이 기간 대부분 겹치면 같은 픽업 (시작일 표기만 다른 경우)
  if (equal && (dt <= 1.5 * DAY || (overlapRatio >= 0.5 && dt <= 7 * DAY))) return true;
  // 한쪽 캐릭터 구성이 다른 쪽에 포함되고 시작이 같으면 같은 픽업 (예: '미탸 기원' ⊂ '미탸·푸리나 기원')
  //  단, 버전 요약처럼 훨씬 큰 묶음은 흡수하지 않음 (캐릭터별 픽업을 살리고 요약은 사이트에서 숨김)
  if (subset && dt <= 1.5 * DAY && big <= Math.max(2, small * 2)) return true;
  if (subset && pred && dt <= 14 * DAY && big <= Math.max(2, small * 2)) return true;
  // 종료일이 없거나 미확인인 같은 캐릭터 픽업이 기간이 겹치거나 3주 남짓 안에 또 있으면 같은 픽업 (AI가 날짜를 잘못 잡은 경우)
  //  (종료일이 없으면 3주로 보고 기간 겹침 판단)
  if (subset && loose(sm) && !loose(bg) && overlap > 0) return true;
  if (equal && (loose(a) || loose(b)) && overlap > 0) return true;
  // 종료일 없는 미확인 픽업이 같은 캐릭터 확정 픽업보다 5주 안에서 먼저 잡혀 있으면 같은 픽업 (업데이트 날짜를 픽업 시작으로 잡은 경우)
  if (subset && unv(sm) && !sm.end && !unv(bg) && sm.start <= bg.start && dt <= 35 * DAY) return true;
  // 확정 일정과 시작이 같고 캐릭터가 하나라도 겹치는 미확인 픽업은 같은 픽업의 잘못된 표기로 봄
  if (shared >= 1 && dt <= 1.5 * DAY && unv(a) !== unv(b)) return true;
  // 같은 배너 이름(「모루, 배낭, 그리고 벌꿀」, '연합 작전', 다른 언어 배너 이름)
  const phraseHit = [...pa.phrases].some((p) => pb.phrases.has(p) || compact(b.title).includes(p))
    || [...pb.phrases].some((p) => compact(a.title).includes(p));
  if (phraseHit && (dt <= 1.5 * DAY || overlapRatio >= 0.5) && !(pa.known && pb.known && shared === 0)) return true;
  // 애칭으로 적힌 미확인 픽업 (클디젤 → 디젤 : 윈터 스위츠)
  if (unv(a) !== unv(b) && dt <= 3 * DAY) {
    const [u, c] = unv(a) ? [pa, pb] : [pb, pa];
    if (!u.known && c.known && nickMatch(u.words, c.chars)) return true;
  }
  if (A.size && B.size) return false; // 이름이 다르면 별개 픽업 (같은 날 열리는 서로 다른 배너)
  return null;
}

export function isSame(a, b, dict) {
  if (a.game !== b.game || a.server !== b.server) return false;
  const dt = Math.abs(new Date(a.start) - new Date(b.start));
  const sim = similarity(a.title, b.title);
  if (a.type === 'banner' && b.type === 'banner') {
    const r = sameBanner(a, b, dict, dt);
    if (r !== null) return r;
  }
  if (a.type !== 'banner' && b.type !== 'banner' && sameEvent(a, b, dt)) return true;
  // 예상(미래시·테섭) 일정은 날짜가 어긋나기 쉬우므로 2주 이내 + 제목 유사하면 같은 픽업으로 봄
  if ((a.status === 'predicted' || b.status === 'predicted') && a.type === b.type && dt <= 14 * DAY && sim >= 0.45) return true;
  if (a.type === b.type && dt <= 1.5 * DAY && sim >= 0.35) return true;
  if (dt <= 1.5 * DAY && sim >= 0.7) return true; // 종류 분류만 다르게 된 경우
  return false;
}

// ---- 픽업이 아닌 일정(이벤트·업데이트 등)의 같은 일정 판단 ----
//  '메이플스토리 x 블루 아카이브 컬래버 이벤트' / '메이플스토리 콜라보 이벤트'처럼 게임 이름·흔한 낱말·표기만 다른 경우
const EV_GAME_WORDS = new Set(['원신', '붕괴', '스타레일', '붕괴스타레일', '젠레스', '존', '제로', '젠존제', '블루', '아카이브', '블루아카이브', '블아', '승리의', '여신', '니케', '우마무스메', '프리티', '더비', '명조', '워더링', '웨이브', '명일방주', '엔드필드', '림버스', '컴퍼니', '림버스컴퍼니']);
const EV_STOP = new Set(['이벤트', '업데이트', '버전', '참가', '기념', '판매', '재판매', '복각', '신규', '한정', '및', '캠페인', '대규모', '맞이', '오픈', '개최', '진행', '안내', '공지', '특별', '특별한', 'x', '×', 'the', 'ver', '정식', '오픈일', '시작', '예정', '내용']);
const EV_SYN = [[/^(컬래버|콜라보|콜라보레이션|collab|collaboration|컬래버레이션)$/, '콜라보'], [/^(페스티벌|fes|페스|festival)$/, '페스티벌'], [/^(배포|지급|증정|획득)$/, '지급'], [/^(스킨|코스튬)$/, '코스튬']];
export function eventTokens(title) {
  const words = String(title || '').normalize('NFKC').toLowerCase()
    .replace(/[「」『』【】\[\]()'"‘’“”:：]/g, ' ')
    .split(/[\s·•,、/&+|~!?–—-]+/)
    .filter(Boolean);
  const out = new Set();
  for (let w of words) {
    if (EV_GAME_WORDS.has(w) || EV_STOP.has(w)) continue;
    if (/^\d{4}$/.test(w) || /^\d+$/.test(w)) continue; // 연도·단순 숫자
    if (w.length >= 3 && /[은는을를의과와]$/.test(w) && /^[가-힣]+$/.test(w)) w = w.slice(0, -1); // 조사 떼기 (우정은 → 우정)
    for (const [re, to] of EV_SYN) if (re.test(w)) w = to;
    if (EV_STOP.has(w)) continue;
    out.add(w);
  }
  return out;
}
function sameEvent(a, b, dt) {
  if (dt > 1.5 * DAY) return false;
  const ea = a.end && new Date(a.end).getTime(), eb = b.end && new Date(b.end).getTime();
  if (ea && eb && Math.abs(ea - eb) > 1.5 * DAY) return false;
  // 같은 날 시작하는 업데이트는 하나 (버전 업데이트 제목만 다르게 잡힌 경우)
  if (a.type === 'update' && b.type === 'update' && dt <= DAY) return true;
  const ta = eventTokens(a.title), tb = eventTokens(b.title);
  if (!ta.size || !tb.size) return false;
  const [sm, bg] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  const shared = [...sm].filter((t) => bg.has(t)).length;
  // 한쪽 낱말이 다른 쪽에 모두 들어 있음 (낱말 하나짜리 제목은 상대도 짧을 때만: 'AGF 참가'가 AGF 관련 일정을 다 삼키지 않게)
  if (shared === sm.size && (sm.size >= 2 || bg.size <= 2)) return true;
  return shared >= 2 && shared / (ta.size + tb.size - shared) >= 0.5;
}

/** 합칠 때 남길 제목: 캐릭터 이름이 더 많은 쪽, 같으면 한국어 제목 */
function pickTitle(keep, other, dict) {
  if (keep.type !== 'banner') {
    // 이벤트는 내용 낱말이 더 많은(더 구체적인) 제목을 남김
    if (other.type !== 'banner' && other.status !== 'unverified' && eventTokens(other.title).size > eventTokens(keep.title).size) return other.title;
    return keep.title;
  }
  const pk = bannerProfile(keep, dict), po = bannerProfile(other, dict);
  const k = pk.chars.size, o = po.chars.size;
  if (isLatin(other.title) && !isLatin(keep.title)) return keep.title;
  // 사전으로 찾은 이름끼리만 개수를 비교 (사전에 없는 낱말은 배너 이름·수식어일 수 있음)
  if (o > k && other.status !== 'unverified' && (po.known || !pk.known)) return other.title;
  if (isLatin(keep.title) && !isLatin(other.title) && o >= k) return other.title;
  return keep.title;
}
/** 합쳐진 일정의 다른 표기 제목 (최대 6개) */
function mergeAka(win, lose) {
  const all = [...(win.aka || []), lose.title, ...(lose.aka || [])].filter((t) => t && t !== win.title);
  const aka = [...new Set(all)].slice(-6);
  if (aka.length) win.aka = aka; else delete win.aka;
}
function mergeChars(a, b) {
  if (Array.isArray(a) && a.length) return a;
  return Array.isArray(b) && b.length ? b : a;
}

// ---- 캐릭터 사전: 같은 캐릭터의 다른 표기(영어·일본어·애칭·의상 표기)를 한 이름으로 ----
//  사전 = config/aliases.json(사람이 적는 별칭) + 수집 때 AI가 돌려준 characters(자동으로 늘어남)
//  픽업끼리 같은지 판단할 때 제목의 낱말 대신 '사전에 있는 캐릭터 이름'으로 비교해,
//  배너 이름·수식어가 섞인 제목이나 영어 제목도 같은 픽업으로 묶음 (추가 API 호출 없음)
const SPLIT = /[\s·•・,，、/&+|~'"‘’“”!?★☆♪♡–—]+/;
const PARTICLE = /(의|과|와|및|이|가|을|를|은|는|에게|에서|에)$/;
/** 캐릭터 이름 비교용 키: 소문자·공백 제거, '이부키(수영복)'·'이부키 : 수영복' → '이부키:수영복' */
export function charKey(name) {
  return String(name || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s*[(]\s*([^()]+?)\s*[)]/g, ':$1')
    .replace(/\s*:\s*/g, ':')
    .replace(/[\s·•・\-_.'"‘’“”!?★☆♪♡]/g, '')
    .replace(/:+$/, '');
}
const compact = (s) => charKey(String(s || '').replace(/[()（）:：]/g, ' '));
const baseOf = (k) => k.split(':')[0];

function dictFor(dict, game) {
  return (dict[game] ||= { keys: new Map(), canon: new Map(), banners: new Map() });
}
function addName(d, canonical, alts = []) {
  const ck = charKey(canonical);
  if (!ck || ck.length < 1) return null;
  if (!d.canon.has(ck)) d.canon.set(ck, canonical);
  for (const a of [canonical, ...alts]) {
    const k = charKey(a);
    if (k && !d.keys.has(k)) d.keys.set(k, ck);
  }
  return ck;
}
/** 이름 하나를 사전의 대표 키로 (정확히 일치 → 표기 차이 허용 순) */
export function resolveName(d, name, { create = false } = {}) {
  const k = charKey(name);
  if (!k) return null;
  if (d?.keys.has(k)) return d.keys.get(k);
  if (d) {
    for (const [alt, ck] of d.keys) {
      if (alt.includes(':') !== k.includes(':')) continue;
      if (sameName(alt, k)) return ck;
    }
  }
  if (create && d) return addName(d, name);
  return d ? null : k;
}

/** events 의 AI 추출 캐릭터 이름 + config/aliases.json → 게임별 캐릭터 사전 */
export function buildDict(events = [], aliases = {}) {
  const dict = {};
  for (const [game, conf] of Object.entries(aliases || {})) {
    if (game.startsWith('_') || !conf) continue;
    const d = dictFor(dict, game);
    for (const [canonical, alts] of Object.entries(conf.characters || {})) addName(d, canonical, alts || []);
    for (const [canonical, alts] of Object.entries(conf.banners || {})) {
      for (const a of [canonical, ...(alts || [])]) d.banners.set(compact(a), compact(canonical));
    }
  }
  const ordered = [...events].sort((a, b) => (RANK[b.status] ?? 1) - (RANK[a.status] ?? 1));
  for (const e of ordered) {
    if (e.type !== 'banner' || !Array.isArray(e.characters)) continue;
    const d = dictFor(dict, e.game);
    for (const c of e.characters) resolveName(d, c, { create: true });
  }
  return dict;
}

/** 글에서 사전에 있는 캐릭터 이름 찾기 */
export function namesIn(text, d) {
  if (!d || !d.keys.size || !text) return [];
  const raw = String(text).normalize('NFKC')
    .replace(/[「」『』【】\[\]<>《》〈〉]/g, ' ')
    .replace(/(\S)\s*\(([^()\s,，、·/]{1,10})\)/g, '$1:$2 ') // 이부키(수영복) → 이부키:수영복
    .replace(/\s*[:：]\s*/g, ':')
    .replace(/[()（）]/g, ' ');
  const words = raw.split(SPLIT).filter(Boolean);
  const cands = [];
  for (let i = 0; i < words.length; i++) {
    for (let n = 3; n >= 1; n--) {
      if (i + n > words.length) continue;
      const w = words.slice(i, i + n).join('');
      cands.push(w);
      if (n === 1 && PARTICLE.test(w) && w.length > 2) cands.push(w.replace(PARTICLE, ''));
    }
  }
  const found = new Set();
  const full = compact(text);
  for (const w of cands) {
    const k = charKey(w);
    if (!k) continue;
    if (d.keys.has(k)) { found.add(d.keys.get(k)); continue; }
    if (k.includes(':')) {
      // '디젤:윈터' 처럼 의상 이름이 잘린 경우: 기본 이름이 같고 의상 이름이 이어지는 사전 항목
      const [b, suf] = k.split(':');
      const hit = [...d.keys].find(([alt]) => alt.includes(':') && sameName(baseOf(alt), b) && alt.split(':')[1].startsWith(suf));
      if (hit) { found.add(hit[1]); continue; }
      const plain = d.keys.get(b);
      if (plain) found.add(plain);
      continue;
    }
    // 표기 차이(미탸/미티아)는 한 낱말 이름만
    if (k.length >= 2 && /[가-힣]/.test(k)) {
      const hit = [...d.keys].find(([alt]) => !alt.includes(':') && alt.length >= 2 && sameName(alt, k));
      if (hit) found.add(hit[1]);
    }
  }
  // 여러 낱말 이름(사토노 크라운 등)은 붙여 쓴 글 안에서 찾음
  for (const [alt, ck] of d.keys) if (alt.length >= 4 && !alt.includes(':') && full.includes(alt)) found.add(ck);
  // '세나'와 '세나:사복'이 함께 잡히면 의상 쪽만
  for (const k of [...found]) if (!k.includes(':') && [...found].some((x) => x.includes(':') && baseOf(x) === k)) found.delete(k);
  return [...found];
}

const STOP_PHRASE = new Set(['복각', '예상', '재합류', '신규', '한정', '픽업', '상시', '무기', '무기배너', '확률up', '전반', '후반', '전반부', '후반부', '1차', '2차', '제1기', '제2기', '별빛계시']);
/** 제목의 「배너 이름」·'배너 이름'·(배너 이름) */
function phrasesOf(title, d) {
  const out = new Set();
  const re = /「([^」]+)」|『([^』]+)』|【([^】]+)】|'([^']+)'|‘([^’]+)’|"([^"]+)"|“([^”]+)”|\(([^()]+)\)/g;
  for (const m of String(title || '').matchAll(re)) {
    const p = m.slice(1).find(Boolean);
    let k = compact(p);
    if (d?.banners.has(k)) k = d.banners.get(k);
    if (k.length < 3 || STOP_PHRASE.has(k) || /^[\d.]+$/.test(k) || d?.keys.has(charKey(p))) continue;
    const toks = p.split(SPLIT).filter(Boolean);
    if (toks.every((t) => GENERIC.has(t))) continue;
    out.add(k);
  }
  // 제목 전체가 다른 언어 배너 이름인 경우
  const whole = compact(title);
  for (const [alt, canon] of d?.banners || []) if (alt.length >= 3 && whole.includes(alt)) out.add(canon);
  return out;
}

const profiles = new WeakMap();
/** 픽업 하나의 비교용 정보: 캐릭터(사전 키), 배너 이름, 사전에서 찾은 이름인지 */
export function bannerProfile(e, dict) {
  const d = dict?.[e.game];
  const cached = profiles.get(e);
  if (cached && cached.d === d && cached.title === e.title && cached.aka === (e.aka || []).length) return cached;
  let chars = [];
  let known = false;
  if (Array.isArray(e.characters) && e.characters.length) {
    // '양양·현령'처럼 한 칸에 여럿을 적은 경우는 나눠서 사전 이름으로 바꿈
    chars = e.characters.flatMap((c) => {
      const r = resolveName(d, c);
      if (r) return [r];
      const parts = String(c).split(SPLIT).map((x) => resolveName(d, x)).filter(Boolean);
      return parts.length > 1 ? parts : [charKey(c)];
    }).filter(Boolean);
    // AI가 일부만 적은 경우를 대비해 제목에 나온 사전 이름도 더함
    if (d) for (const n of namesIn(e.title, d)) if (!chars.includes(n)) chars.push(n);
    known = true;
  }
  if (!chars.length && d) {
    chars = namesIn(e.title, d);
    // 제목에 이름이 없으면(배너 이름·영어 제목) 설명에서 사전 이름을 찾음 (무기 배너는 설명에 캐릭터가 언급돼도 제외)
    if (!chars.length && !WEAPON_RE.test(e.title)) chars = namesIn(e.description, d);
    known = chars.length > 0;
  }
  if (!chars.length) chars = [...nameTokens(e.title)];
  // 합쳐진 다른 표기 제목(aka)의 배너 이름도 기억해 다음 수집 때 같은 배너로 알아봄
  const phrases = new Set([e.title, ...(e.aka || [])].flatMap((t) => [...phrasesOf(t, d)]));
  const p = { d, title: e.title, aka: (e.aka || []).length, chars: new Set(chars), known, phrases, words: [...nameTokens(e.title)] };
  profiles.set(e, p);
  return p;
}

/** 애칭(클디젤=크리스마스 디젤, 클리드=…브리드): 앞에 한두 글자를 붙이거나 바꾼 3음절 이하 별칭 */
function nickMatch(words, chars) {
  return words.some((w) => /^[가-힣]{3,4}$/.test(w) && [...chars].some((c) => {
    const b = baseOf(c);
    if (!/^[가-힣]{2,4}$/.test(b) || w === b) return false;
    const tail = b.length >= 3 ? b.slice(-2) : b;
    return w.endsWith(tail) && w.length <= b.length + 1;
  }));
}

const STATUS_RANK = { rumor: 0, predicted: 0, unverified: 1, confirmed: 2 };

/** 기존 일정 목록에 새로 수집된 일정을 병합. 이력(firstSeen/lastSeen/history) 유지 */
export function mergeEvents(existing, incoming, nowIso = new Date().toISOString(), dict) {
  const list = existing.map((e) => ({ ...e }));
  dict ||= buildDict([...existing, ...incoming]);
  const stats = { added: 0, updated: 0, unchanged: 0 };
  for (const ev of incoming) {
    const found = list.find((x) => isSame(x, ev, dict));
    if (!found) {
      list.push({ id: makeId(ev), ...ev, firstSeen: nowIso, lastSeen: nowIso, seenCount: 1, history: [] });
      stats.added++;
      continue;
    }
    found.lastSeen = nowIso;
    found.seenCount = (found.seenCount || 1) + 1;
    const urls = new Set(found.sources.map((s) => s.url));
    for (const s of ev.sources) if (!urls.has(s.url)) { found.sources.push(s); urls.add(s.url); }
    found.sources = found.sources.slice(0, 8);

    const better =
      STATUS_RANK[ev.status] > STATUS_RANK[found.status] ||
      (STATUS_RANK[ev.status] === STATUS_RANK[found.status] && ev.confidence >= found.confidence);
    const changed = ev.start !== found.start || ev.end !== found.end;
    if (better) {
      if (changed) {
        found.history = [...(found.history || []), { at: nowIso, start: found.start, end: found.end }].slice(-10);
      }
      const keepTitle = pickTitle(ev, found, dict);
      const chars = mergeChars(ev.characters, found.characters);
      for (const k of ['type', 'title', 'start', 'end', 'allDay', 'confidence', 'basis', 'rerun']) found[k] = ev[k];
      found.title = keepTitle; // 캐릭터 이름이 더 많은 제목, 같으면 한국어 제목 유지
      if (found.type === 'banner' && ev.title !== found.title) mergeAka(found, ev);
      if (chars) found.characters = chars;
      if (ev.description) found.description = ev.description;
      stats.updated++;
    } else {
      found.title = pickTitle(found, ev, dict);
      if (found.type === 'banner' && ev.title !== found.title) mergeAka(found, ev);
      if (!found.characters?.length && ev.characters?.length) found.characters = ev.characters;
      // 종료일 정보가 없던 일정에 종료일이 새로 들어오면 보강
      if (!found.end && ev.end) { found.end = ev.end; stats.updated++; } else stats.unchanged++;
    }
    // 여러 차례·여러 출처에서 확인되면 승격
    if (found.status === 'unverified' && found.sources.length >= 3 && found.seenCount >= 2) found.status = 'confirmed';
    if (STATUS_RANK[ev.status] > STATUS_RANK[found.status]) { found.status = ev.status; found.basis = ev.basis; }
    found.major = Boolean(found.major || ev.major);
    if (ev.community) found.community = ev.community;
    if (ev.rewards?.length && (better || !found.rewards?.length)) found.rewards = ev.rewards;
  }
  return { events: list, stats };
}

/**
 * 일정 정리
 *  - 종료 후 180일 지난 일정 삭제
 *  - 확정이 아닌(미확인·예상) 일정이 그 게임을 다시 수집했는데도 3일 넘게 재확인되지 않으면 삭제 (AI 오추출 자동 정리)
 */
export function prune(events, now = new Date(), lastCollected = {}) {
  return events.filter((e) => {
    if (new Date(e.end || e.start).getTime() <= now.getTime() - 180 * DAY) return false;
    if (e.status === 'confirmed' || e.manual || !e.lastSeen) return true;
    const collected = lastCollected[`${e.game}:${e.server}`];
    const stale = now.getTime() - new Date(e.lastSeen).getTime() > 3 * DAY;
    const started = new Date(e.start).getTime() < now.getTime();
    return !(stale && collected && collected > e.lastSeen && !started);
  });
}

/** data/overrides.json 적용: 숨김, 수정, 수동 추가 */
export function applyOverrides(events, overrides = {}) {
  const hide = new Set(overrides.hide || []);
  const patch = overrides.patch || {};
  const out = events.filter((e) => !hide.has(e.id)).map((e) => (patch[e.id] ? { ...e, ...patch[e.id] } : e));
  for (const add of overrides.add || []) {
    out.push({ status: 'confirmed', confidence: 1, sources: [], allDay: false, end: null, description: '', manual: true, ...add, id: add.id || `manual-${makeId(add)}` });
  }
  return out;
}

/**
 * 확실성 점수(0~100)와 등급
 *  - 근거 종류별 기본 가중치 × AI 신뢰도
 *  - 서로 다른 사이트의 교차 확인, 여러 번 반복 수집되면 가산
 *  - 공식 출처는 최소 90, 일정 전문 사이트는 최소 80
 * 등급: 확정(80+) / 유력(55~79, 달력에 점선으로 표시) / 찌라시(55 미만, 버튼을 눌러야 표시)
 */
export const BASIS_WEIGHT = { official: 1.0, community: 0.8, futuresight: 0.78, datamine: 0.62, rumor: 0.35 };
export function certainty(e, { officialDomains = [], trustedDomains = [] } = {}) {
  if (e.manual) return { score: 100, tier: 'confirmed' };
  const sources = e.sources || [];
  const domains = new Set(sources.map((x) => { try { return new URL(x.url).hostname.replace(/^www\./, ''); } catch { return x.url; } }));
  const basis = e.basis || (e.status === 'rumor' || e.status === 'predicted' ? 'datamine' : 'community');
  const conf = Math.max(0, Math.min(1, Number(e.confidence) || 0));
  let score = (BASIS_WEIGHT[basis] ?? 0.6) * 100 * (0.5 + 0.5 * conf);
  score += Math.min(16, Math.max(0, domains.size - 1) * 8);
  if ((e.seenCount || 1) >= 3) score += 5;
  // 커뮤니티 교차 확인: 서로 다른 작성자가 많이 언급할수록, 개념글일수록 가산 (같은 사람 도배는 1명으로)
  const c = e.community;
  if (c?.authors >= 2) {
    score += Math.min(18, 5 * Math.log2(1 + c.authors)) + Math.min(5, 1.5 * (c.recommended || 0));
    score += Math.min(14, 7 * Math.max(0, (c.sites?.length || 1) - 1)); // 서로 다른 커뮤니티(디시·아카·Reddit)에서 독립적으로 거론
    score += Math.min(6, 3 * (c.reliable || 0)); // Reddit 'Reliable' 플레어
  }
  const predicted = ['futuresight', 'datamine', 'rumor'].includes(basis);
  if (!predicted) {
    if (sources.some((x) => isOfficial(x.url, officialDomains))) score = Math.max(score, 90);
    else if (sources.some((x) => isOfficial(x.url, trustedDomains))) score = Math.max(score, 80);
  } else {
    score = Math.min(score, 79); // 예상 일정은 공식 발표 전까지 '확정'이 될 수 없음
  }
  score = Math.round(Math.max(0, Math.min(100, score)));
  return { score, tier: score >= 80 ? 'confirmed' : score >= 55 ? 'likely' : 'rumor' };
}

const RANK = { rumor: 0, predicted: 0, unverified: 1, confirmed: 2 };
/** 저장된 일정 중 같은 일정끼리 하나로 합침 (확실한 쪽을 대표로, 출처는 합치고, 이름이 많은 제목 유지) */
export function consolidate(events, dict) {
  dict ||= buildDict(events);
  const kept = [];
  // 확실한 일정부터 기준으로 삼아야 애매한 일정이 엉뚱한 묶음에 붙지 않음
  const ordered = [...events].sort((a, b) => (RANK[b.status] ?? 1) - (RANK[a.status] ?? 1) || (b.confidence || 0) - (a.confidence || 0));
  for (const e of ordered) {
    const k = kept.find((x) => isSame(x, e, dict));
    if (!k) { kept.push({ ...e }); continue; }
    const better = (RANK[e.status] ?? 1) > (RANK[k.status] ?? 1) || ((RANK[e.status] ?? 1) === (RANK[k.status] ?? 1) && (e.confidence || 0) > (k.confidence || 0));
    const win = better ? { ...e } : k;
    const lose = better ? k : e;
    const urls = new Set((win.sources || []).map((s) => s.url));
    win.sources = [...(win.sources || []), ...(lose.sources || []).filter((s) => !urls.has(s.url))].slice(0, 10);
    win.title = pickTitle(win, lose, dict);
    win.characters = mergeChars(win.characters, lose.characters);
    if (win.type === 'banner') mergeAka(win, lose);
    if (!win.characters) delete win.characters;
    if (!win.end && lose.end) win.end = lose.end;
    win.firstSeen = [win.firstSeen, lose.firstSeen].filter(Boolean).sort()[0];
    win.lastSeen = [win.lastSeen, lose.lastSeen].filter(Boolean).sort().pop();
    win.seenCount = (win.seenCount || 1) + (lose.seenCount || 1);
    win.major = Boolean(win.major || lose.major);
    win.rerun = Boolean(win.rerun); // 신규+복각 동시 픽업을 합칠 때 복각 표시가 신규 캐릭터로 번지지 않게 대표 쪽 값 유지
    if (win.community || lose.community) win.community = mergeCommunity(win.community, lose.community);
    if (!win.rewards?.length && lose.rewards?.length) win.rewards = lose.rewards;
    kept[kept.indexOf(k)] = win;
  }
  return kept.sort((a, b) => a.start.localeCompare(b.start));
}
function mergeCommunity(a, b) {
  if (!a) return b; if (!b) return a;
  return (a.at || '') >= (b.at || '') ? a : b; // 최신 집계 사용 (같은 글을 두 번 세지 않도록)
}
