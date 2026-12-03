/* 뉴스픽 스튜디오 | 뉴스픽(m.newspic.kr) 실시간 핫기사 어댑터
 *
 * - `m.newspic.kr` 모바일 홈·핫기사 목록 HTML에서 기사(제목·nid·pn·이미지·출처·날짜)를 읽는다.
 *   (sns.cones.info 의 /api/sources/newspic 이 쓰는 파싱 규칙과 같은 구조)
 * - 고정 시드·예시 기사로 채우지 않는다. 호출이 실패하면 빈 배열과 경고만 돌려준다.
 * - 링크 병합(pn·lcp·cp·utm_source)은 _lib.js 의 mergePartnerUrl 이 담당한다.
 */
import { decodeEntities, normalizeSpace } from "./_lib.js";

/* 핫기사 목록 → 홈 순서. 앞에서부터 시도해 처음 성공한 목록을 쓴다. */
export const HOT_TARGETS = ["https://m.newspic.kr/main?category=hot", "https://m.newspic.kr/", "https://www.newspic.kr/"];

const FETCH_TIMEOUT = 8000;
const BROWSER_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  "accept-language": "ko-KR,ko;q=0.9",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

/* "이데일리 12.03" 처럼 출처와 날짜가 붙은 줄 */
const SOURCE_DATE_LINE = /^([가-힣A-Za-z0-9·&()\s.'"\-]{1,24}?)\s+(\d{1,2})\.(\d{1,2})\.?$/;

function firstGroup(text, re) {
  const m = re.exec(String(text || ""));
  return m ? m[1] : "";
}

export function stripTags(html) {
  return normalizeSpace(
    decodeEntities(
      String(html || "")
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
    )
  );
}

function looksLikeSourceLine(text) {
  return SOURCE_DATE_LINE.test(normalizeSpace(text));
}

/** "12.03" → ISO(연도는 현재 KST 기준, 연말·연초 넘김 보정). 날짜만 있는 값이라 시각은 00:00. */
export function publishedAtFromMonthDay(monthText, dayText, now = new Date()) {
  const month = Number(monthText);
  const day = Number(dayText);
  if (!Number.isFinite(month) || !Number.isFinite(day) || month < 1 || month > 12 || day < 1 || day > 31) return "";
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  let year = kst.getUTCFullYear();
  const currentMonth = kst.getUTCMonth() + 1;
  /* 1월에 12월 기사를 보면 작년 기사다. */
  if (month - currentMonth > 6) year -= 1;
  const pad = (value) => String(value).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}T00:00:00+09:00`;
}

function parseSourceDate(text, now) {
  const normalized = normalizeSpace(text);
  const m = SOURCE_DATE_LINE.exec(normalized);
  if (!m) return { site: "", publishedAt: "" };
  return {
    site: normalizeSpace(m[1]).slice(0, 40),
    publishedAt: publishedAtFromMonthDay(m[2], m[3], now),
  };
}

function absoluteLink(href, base = "https://m.newspic.kr") {
  const value = normalizeSpace(decodeEntities(href));
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("//")) return "https:" + value;
  return base + (value.startsWith("/") ? "" : "/") + value;
}

function parseNid(link) {
  const m = /[?&]nid=(\d+)/.exec(link);
  return m ? m[1] : "";
}

function parsePn(link) {
  const m = /[?&]pn=([A-Za-z0-9_-]{1,24})/.exec(link);
  return m ? m[1] : "";
}

/**
 * m.newspic.kr 목록 HTML → 기사 배열
 *   { title, link, image, site, publishedAt, nid, pn, rank }
 * - 목록은 `<a href="/view.html?nid=…&pn=…">` 안에 `<h1>제목</h1><h2>출처 12.03</h2>` 구조다.
 * - 상단 슬라이드는 `<p class="heading">제목</p><p class="des">출처 12.03</p>` 구조라 함께 읽는다.
 */
export function parseNewspicHotHtml(html, { limit = 20, now = new Date(), base = "https://m.newspic.kr" } = {}) {
  const source = String(html || "");
  const out = [];
  const seen = new Set();
  const anchorRe = /<a\b[^>]*href\s*=\s*["']([^"']*\/view\.html\?[^"']*nid=\d+[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(source)) && out.length < limit) {
    const link = absoluteLink(m[1], base);
    const nid = parseNid(link);
    if (!link || !nid || seen.has(nid)) continue;

    const inner = m[2];
    const titleCandidates = [
      stripTags(firstGroup(inner, /<h1[^>]*>([\s\S]*?)<\/h1>/i)),
      stripTags(firstGroup(inner, /<p[^>]+class\s*=\s*["'][^"']*(?:heading|title|tit)[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)),
      stripTags(firstGroup(inner, /<span[^>]+class\s*=\s*["'][^"']*(?:heading|title|tit)[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)),
    ];
    const h2Text = stripTags(firstGroup(inner, /<h2[^>]*>([\s\S]*?)<\/h2>/i));
    if (h2Text && !looksLikeSourceLine(h2Text)) titleCandidates.push(h2Text);
    const altText = decodeEntities(firstGroup(inner, /<img\b[^>]*\balt\s*=\s*["']([^"']{6,})["']/i));
    if (altText) titleCandidates.push(normalizeSpace(altText));

    const title = titleCandidates.find((value) => value && value.length >= 6 && !looksLikeSourceLine(value));
    if (!title) continue;

    const sourceDateText =
      (h2Text && looksLikeSourceLine(h2Text) ? h2Text : "") ||
      stripTags(firstGroup(inner, /<p[^>]+class\s*=\s*["'][^"']*\bdes\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i));
    const { site, publishedAt } = parseSourceDate(sourceDateText, now);

    const rawImage =
      firstGroup(inner, /\bdata-original\s*=\s*["']([^"']+)["']/i) ||
      firstGroup(inner, /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i);
    const image = /^https?:\/\//i.test(normalizeSpace(decodeEntities(rawImage))) ? normalizeSpace(decodeEntities(rawImage)) : "";

    seen.add(nid);
    out.push({
      title: title.slice(0, 160),
      link,
      image,
      site: site || "뉴스픽",
      publishedAt,
      nid,
      pn: parsePn(link),
      rank: out.length + 1,
    });
  }
  return out;
}

async function fetchText(url, fetchImpl) {
  const doFetch = fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  try {
    const response = await doFetch(url, { headers: BROWSER_HEADERS, redirect: "follow", signal: controller.signal });
    if (!response || response.status !== 200) {
      return { status: response ? response.status : 0, url, body: "" };
    }
    return { status: response.status, url: response.url || url, body: await response.text() };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 뉴스픽 핫기사 목록을 실시간으로 가져온다.
 * → { articles, source, warnings }
 * 실패해도 예외를 던지지 않고 빈 articles 와 warnings 를 돌려준다(고정 시드로 채우지 않는다).
 */
export async function fetchNewspicHot({ limit = 20, now = new Date(), fetchImpl, targets = HOT_TARGETS } = {}) {
  const warnings = [];
  for (const target of targets) {
    try {
      const result = await fetchText(target, fetchImpl);
      if (result.status !== 200) {
        warnings.push(`${target} 응답 HTTP ${result.status}`);
        continue;
      }
      const articles = parseNewspicHotHtml(result.body, { limit, now, base: "https://m.newspic.kr" });
      if (articles.length) {
        return { articles, source: result.url || target, warnings };
      }
      warnings.push(`${target} 에서 기사 목록을 찾지 못했습니다.`);
    } catch (error) {
      const reason = error && error.name === "AbortError" ? "시간 초과" : "연결 오류";
      warnings.push(`${target} 호출 실패: ${reason}`);
    }
  }
  return { articles: [], source: "", warnings };
}
