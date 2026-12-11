// 캐릭터 얼굴 아이콘: 게임 데이터 위키(공개 저장소)의 캐릭터 목록에서 한국어 이름 → 아이콘 주소를 찾아
// 캐릭터 사전 키(charKey)와 맞춤. 아이콘은 이미 얼굴만 담긴 작은 그림이라 자르지 않음.
import { charKey, resolveName } from './events.mjs';

const GH = 'https://raw.githubusercontent.com';
const ENKA = 'https://enka.network';

/** 게임별 출처: 목록 JSON을 받아 [{ id, name, url }] 로 바꿈 (name은 한국어 공식 이름) */
export const SOURCES = {
  genshin: {
    label: 'Enka.Network 데이터',
    files: [`${GH}/EnkaNetwork/API-docs/master/store/gi/avatars.json`, `${GH}/EnkaNetwork/API-docs/master/store/gi/locs.json`],
    parse: ([avatars, locs]) => Object.entries(avatars).map(([id, a]) => ({
      id: id.split('-')[0],
      name: locs.ko?.[a.NameTextMapHash],
      url: a.SideIconName && `${ENKA}${a.SideIconName.replace('_Side_', '_')}`,
    })),
  },
  starrail: {
    label: 'StarRailRes',
    files: [`${GH}/Mar-7th/StarRailRes/master/index_new/kr/characters.json`],
    parse: ([chars]) => Object.values(chars).map((c) => ({ id: c.id, name: c.name, url: `${GH}/Mar-7th/StarRailRes/master/icon/avatar/${c.id}.png` })),
  },
  zzz: {
    label: 'Enka.Network 데이터',
    files: [`${GH}/EnkaNetwork/API-docs/master/store/zzz/avatars.json`, `${GH}/EnkaNetwork/API-docs/master/store/zzz/locs.json`],
    parse: ([avatars, locs]) => Object.entries(avatars.Avatars || avatars).map(([id, a]) => ({
      id, name: locs.ko?.[a.Name], url: a.CircleIcon && `${ENKA}${a.CircleIcon}`,
    })),
  },
  bluearchive: {
    label: 'SchaleDB',
    files: [`${GH}/SchaleDB/SchaleDB/main/data/kr/students.json`],
    parse: ([students]) => Object.values(students).map((s) => ({ id: String(s.Id), name: s.Name, url: `${GH}/SchaleDB/SchaleDB/main/images/student/icon/${s.Id}.webp` })),
  },
  arknights: {
    label: 'ArknightsGameData (한국 서버)',
    files: [`${GH}/Kengxxiao/ArknightsGameData_YoStar/main/ko_KR/gamedata/excel/character_table.json`],
    parse: ([table]) => Object.entries(table)
      .filter(([id, c]) => id.startsWith('char_') && !['TOKEN', 'TRAP'].includes(c.profession))
      .map(([id, c]) => ({ id, name: c.name, url: `${GH}/yuanyan3060/ArknightsGameResource/main/avatar/${id}.png` })),
  },
  nikke: {
    label: 'nikke-opt·nikke-story (Jgaram)',
    files: [`${GH}/Jgaram/nikke-opt/HEAD/web/icons/icons.json`, `${GH}/Jgaram/nikke-story/HEAD/site/img/people/index.json`],
    parse: ([icons, people]) => {
      const img = (cid) => `${GH}/Jgaram/nikke-story/HEAD/site/img/people/${cid}.png`;
      const units = Object.entries(icons.units || {}).map(([name, u]) => ({ id: `c${u.id}`, name, url: img(`c${u.id}`) }));
      const persons = Object.entries(people || {})
        .filter(([k, v]) => k.startsWith('person:') && /^c\d+$/.test(v))
        .map(([k, v]) => ({ id: v, name: k.slice(7).replace(/_/g, ' '), url: img(v) }));
      return [...units, ...persons];
    },
  },
  umamusume: {
    label: 'GameTora·pretty-derby (이름: umamusumedb)',
    files: [`${GH}/shiyuzi-ship-it/umamusumedb/HEAD/public/holo/pool.json`],
    parse: ([pool]) => (pool.cards || []).map((c) => {
      const chara = Math.floor(Number(c.card_id) / 100);
      return {
        id: String(chara),
        name: c.i18n?.ko?.name,
        urls: [
          `https://gametora.com/images/umamusume/characters/icons/chr_icon_${chara}.png`,
          `${GH}/wrrwrr111/pretty-derby/master/public/img/chara_card/chr_icon_${chara}_${c.card_id}_01.png`,
        ],
      };
    }),
  },
  wuwa: {
    label: 'WutheringWaves_Data·Hakush',
    files: [`${GH}/Arikatsu/WutheringWaves_Data/HEAD/BinData/role/roleinfo.json`, `${GH}/Arikatsu/WutheringWaves_Data/HEAD/Textmaps/ko/multi_text/MultiText.json`],
    parse: ([roles, text]) => {
      const ko = new Map((Array.isArray(text) ? text : Object.entries(text).map(([Id, Content]) => ({ Id, Content }))).filter((t) => /^RoleInfo_\d+_Name$/.test(t.Id)).map((t) => [t.Id, t.Content]));
      return roles.filter((r) => r.RoleType === 1 && !r.IsTrial && r.RoleHeadIconLarge).map((r) => {
        const p = r.RoleHeadIconLarge.replace(/^\/Game\/Aki\//, '').replace(/\.[^/.]+$/, '');
        return {
          id: String(r.Id),
          name: ko.get(`RoleInfo_${r.Id}_Name`),
          urls: [`https://api.hakush.in/ww/${p}.webp`, `https://api.encore.moe/resource/Data/Game/Aki/${p}.webp`, `https://api.encore.moe/resource/Data/Game/Aki/${p}.png`],
        };
      });
    },
  },
  endfield: {
    label: 'Enka.Network 데이터',
    files: [`${GH}/EnkaNetwork/API-docs/master/store/ef/avatars.json`, `${GH}/EnkaNetwork/API-docs/master/store/ef/locs.json`],
    parse: ([avatars, locs]) => Object.values(avatars.Avatars || avatars).map((a) => ({
      id: a.StrId, name: locs.ko?.[a.NameHash], url: a.StrId && `${ENKA}/ui/ef/charremoteicon/icon_${a.StrId}.png`,
    })),
  },
};

const BAD_NAME = /[{}]/; // {NICKNAME} 같은 자리표시

/**
 * 필요한 캐릭터 키 목록과 출처 목록을 맞춰 { key: { id, name, url } } 를 돌려줌.
 * 키가 '이름:의상'인데 의상 아이콘이 없으면 기본 이름의 아이콘을 씀.
 */
export function matchFaces(keys, catalog, d) {
  const byKey = new Map();
  const ok = catalog.filter((c) => c?.name && (c.url || c.urls?.length) && !BAD_NAME.test(c.name));
  // 1차: 이름이 정확히 같은 것 (사전의 별칭 포함) — '은랑'과 '은랑 LV.999'처럼 비슷한 이름이 섞이지 않게
  for (const c of ok) { const k = charKey(c.name); if (!byKey.has(k)) byKey.set(k, c); }
  for (const c of ok) { const k = d?.keys.get(charKey(c.name)); if (k && !byKey.has(k)) byKey.set(k, c); }
  // 2차: 사전의 비슷한 이름 맞추기 (표기 차이)
  for (const c of ok) {
    const key = resolveName(d, c.name);
    if (key && !byKey.has(key)) byKey.set(key, c);
  }
  const out = {};
  for (const key of keys) {
    const hit = byKey.get(key) || byKey.get(key.split(':')[0]);
    if (hit) out[key] = hit;
  }
  return out;
}

/** 파일 이름: 출처의 캐릭터 id (영문·숫자만) + 확장자 */
export function faceFile(game, entry, url = entry.url || entry.urls[0]) {
  const ext = (url.match(/\.(png|webp|jpe?g)(?:$|\?)/i)?.[1] || 'png').toLowerCase();
  return `${game}/${String(entry.id).replace(/[^\w-]/g, '_')}.${ext}`;
}
