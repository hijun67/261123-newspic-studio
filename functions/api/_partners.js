/* 뉴스픽 스튜디오 | 뉴스픽 파트너스 '고수익' 어댑터 — 실시간 뉴스픽 핫기사
 *
 * - `m.newspic.kr` 의 실시간 핫기사 목록을 읽어 파트너스 탭에 보여 준다(_newspicHot.js).
 * - 고정 시드(2026-11-23 예시 20건)는 두지 않는다. 호출이 실패하면 예시 기사로 채우지 않고
 *   빈 목록 + `error`/안내 메시지를 돌려준다.
 * - 직접 등록 목록(KV `p:hot`, POST /api/partners-hot)이 있으면 실시간 핫기사보다 먼저 놓는다.
 * - 링크에는 파트너스 추적 파라미터(lcp·cp·utm_source)가 항상 붙고, 사용자가 입력한 pn 이 있으면 그 값이 우선한다.
 */
import { defaultPartnerCode, mergePartnerUrl, normalizeSpace, PARTNER_TRACKING } from "./_lib.js";
import { fetchNewspicHot } from "./_newspicHot.js";

export const PARTNERS_KV_KEY = "p:hot";
export const PARTNERS_LIVE_KEY = "p:live";
export const PARTNERS_MAX = 20;
const LIVE_CACHE_SECONDS = 300;

/** nid·url 을 정규화하고 추적 파라미터를 붙인다. */
export function normalizePartnerItem(raw, tracking) {
  const source = raw || {};
  const nid =
    normalizeSpace(source.nid || "") ||
    (() => {
      try {
        return new URL(source.url).searchParams.get("nid") || "";
      } catch (e) {
        return "";
      }
    })();
  const base = normalizeSpace(source.url || "") || (nid ? `https://m.newspic.kr/view.html?nid=${nid}` : "");
  const baseWithPn = (() => {
    if (!base) return "";
    if (!source.pn) return base;
    try {
      const url = new URL(base);
      if (!url.searchParams.get("pn")) url.searchParams.set("pn", normalizeSpace(source.pn));
      return url.toString();
    } catch (e) {
      return base;
    }
  })();
  const tracked = baseWithPn ? mergePartnerUrl(baseWithPn, null, tracking) : "";
  return {
    title: normalizeSpace(source.title || "").slice(0, 200),
    summary: normalizeSpace(source.summary || "").slice(0, 300),
    site: normalizeSpace(source.site || "뉴스픽").slice(0, 40),
    image: normalizeSpace(source.image || ""),
    nid,
    pn: normalizeSpace(source.pn || ""),
    url: tracked,
    rank: Number(source.rank) || 0,
    hot: true,
    body: normalizeSpace(source.body || ""),
  };
}

function sortByRank(items) {
  return items
    .map((item, index) => ({ ...item, rank: item.rank || index + 1 }))
    .sort((a, b) => a.rank - b.rank);
}

/** 파트너스 세션/쿠키가 설정돼 있는지 (연동 여부 표시용). */
export function partnersLinked(env) {
  const source = env || {};
  return Boolean(normalizeSpace(source.PARTNERS_COOKIE || "") || normalizeSpace(source.PARTNERS_SESSION || ""));
}

/** KV 에 직접 등록된 고수익 목록을 읽는다. 없으면 빈 목록(시드 없음). */
export async function readPartnerItems(kv, tracking) {
  if (!kv) return { items: [], source: "none", updatedAt: "" };
  try {
    const raw = await kv.get(PARTNERS_KV_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.items) ? parsed.items : [];
      const items = sortByRank(
        list.map((item) => normalizePartnerItem(item, tracking)).filter((item) => item.title && item.url)
      );
      if (items.length) return { items, source: "kv", updatedAt: parsed && parsed.updatedAt ? parsed.updatedAt : "" };
    }
  } catch (e) {
    /* KV 오류는 무시하고 실시간 목록만 쓴다. */
  }
  return { items: [], source: "none", updatedAt: "" };
}

export async function writePartnerItems(kv, items, tracking) {
  if (!kv) return false;
  const normalized = sortByRank(
    (Array.isArray(items) ? items : [])
      .map((item) => normalizePartnerItem(item, tracking))
      .filter((item) => item.title && item.url)
  ).slice(0, PARTNERS_MAX);
  if (!normalized.length) return false;
  await kv.put(PARTNERS_KV_KEY, JSON.stringify({ items: normalized, updatedAt: new Date().toISOString() }), {
    expirationTtl: 60 * 60 * 24 * 120,
  });
  return true;
}

/** 실시간 핫기사 → 파트너스 항목(추적 파라미터·파트너 코드 병합). */
function hotToPartner(article, index, tracking, code) {
  const link = normalizeSpace(article && article.link ? article.link : "");
  if (!link) return null;
  /* 기사 원래 pn(원문 언론사 코드) 대신 내 파트너 코드를 붙인다. */
  const url = mergePartnerUrl(link, code ? { code } : null, tracking);
  return {
    id: "nh" + (article.nid || index + 1),
    rank: index + 1,
    title: normalizeSpace(article.title || "").slice(0, 200),
    summary: normalizeSpace(article.summary || "").slice(0, 300),
    url,
    partnerUrl: url,
    partnerApplied: Boolean(code && url !== link),
    site: normalizeSpace(article.site || "뉴스픽").slice(0, 40),
    image: normalizeSpace(article.image || ""),
    publishedAt: normalizeSpace(article.publishedAt || ""),
    dateOnly: Boolean(article.publishedAt),
    nid: normalizeSpace(article.nid || ""),
    pn: normalizeSpace(code || ""),
    sourcePn: normalizeSpace(article.pn || ""),
    category: "partners",
    source: "newspic",
    hot: true,
    isFallback: false,
    linked: true,
  };
}

/** KV 직접 등록 항목 → 파트너스 응답 항목 */
function manualToPartner(item, index, tracking, code) {
  const url = item.url;
  const partnerUrl = code && url ? mergePartnerUrl(url, { code }, tracking) : url;
  return {
    id: "ph" + (item.nid || index + 1),
    rank: index + 1,
    title: item.title,
    summary: item.summary,
    url: partnerUrl,
    partnerUrl,
    partnerApplied: Boolean(code && url && partnerUrl !== url),
    site: item.site,
    image: item.image,
    publishedAt: "",
    dateOnly: false,
    nid: item.nid,
    pn: normalizeSpace(code || item.pn || ""),
    sourcePn: item.pn || "",
    category: "partners",
    source: "kv",
    hot: true,
    isFallback: false,
    linked: true,
  };
}

/**
 * 실시간 핫기사(+직접 등록 목록)를 합쳐 돌려준다.
 * 실패하면 고정 시드 대신 빈 items + error/안내 메시지.
 */
export async function buildPartnersHot({ env, kv, pn, tracking, limit = PARTNERS_MAX, fetchImpl, now } = {}) {
  /* 사용자가 입력한 pn 이 없으면 기본 파트너 코드(pn=661)를 쓴다. */
  const usercode = normalizeSpace(pn || "") || defaultPartnerCode(env);
  const track = tracking === false ? null : tracking || PARTNER_TRACKING;
  const warnings = [];

  /* 1) 실시간 핫기사 — KV 에 5분 캐시가 있으면 먼저 쓴다. */
  let hot = [];
  let hotSource = "";
  let cached = false;
  if (kv) {
    try {
      const raw = await kv.get(PARTNERS_LIVE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.items) && parsed.items.length) {
          hot = parsed.items;
          hotSource = parsed.source || "";
          cached = true;
        }
      }
    } catch (e) {
      /* 캐시 오류는 무시하고 새로 받는다. */
    }
  }
  if (!hot.length) {
    const result = await fetchNewspicHot({ limit: PARTNERS_MAX, fetchImpl, now });
    hot = result.articles;
    hotSource = result.source;
    warnings.push(...result.warnings);
    if (hot.length && kv) {
      try {
        await kv.put(
          PARTNERS_LIVE_KEY,
          JSON.stringify({ items: hot, source: hotSource, updatedAt: new Date().toISOString() }),
          { expirationTtl: LIVE_CACHE_SECONDS }
        );
      } catch (e) {
        /* 캐시 저장 실패는 무시 */
      }
    }
  }

  /* 2) 직접 등록 목록(KV) — 있으면 실시간보다 앞에 둔다. */
  const manual = await readPartnerItems(kv, track);

  const merged = [];
  const seen = new Set();
  const pushItem = (item) => {
    if (!item || !item.title) return;
    const key = item.nid || item.title;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(item);
  };
  for (const item of manual.items) pushItem(manualToPartner(item, merged.length, track, usercode));
  for (const article of hot) pushItem(hotToPartner(article, merged.length, track, usercode));

  const items = merged.slice(0, limit).map((item, index) => ({ ...item, rank: index + 1 }));
  const source = manual.items.length && hot.length ? "kv+newspic" : manual.items.length ? "kv" : hot.length ? "newspic" : "none";

  if (!items.length) {
    const reason = warnings[0] ? ` (${warnings[0]})` : "";
    return {
      ok: true,
      category: "partners",
      linked: false,
      source: "none",
      updatedAt: "",
      items: [],
      count: 0,
      warnings,
      error: `뉴스픽 실시간 핫기사를 불러오지 못했습니다.${reason}`,
      message: "고정 예시 기사로 채우지 않습니다. 잠시 뒤 다시 시도해 주세요.",
      note: "뉴스픽(m.newspic.kr) 실시간 핫기사 연결",
      fetchedAt: new Date().toISOString(),
    };
  }

  return {
    ok: true,
    category: "partners",
    linked: true,
    source,
    updatedAt: manual.updatedAt || "",
    hotSource,
    cached,
    items,
    count: items.length,
    warnings,
    note:
      source === "kv+newspic"
        ? "직접 등록 목록 + 뉴스픽 실시간 핫기사"
        : source === "kv"
          ? "직접 등록한 뉴스픽 파트너스 목록"
          : "뉴스픽 실시간 핫기사",
    fetchedAt: new Date().toISOString(),
  };
}
