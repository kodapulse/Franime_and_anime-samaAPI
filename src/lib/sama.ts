/**
 * anime-sama scraper — a faithful web port of the `sama_*` helpers of
 * XalyX-industries/Ani-CLI-Multiling (fork of ani-cli).
 *
 * Notable difference with the shell version: anime-sama no longer publishes a
 * static `episodes.js` file. The season page now embeds `var epsN = ["lien:.."]`
 * arrays plus a `epsJeton` token, and the real player URL is resolved on demand
 * from `/api/lien.php`. Each `lien` id can only be redeemed once per jeton,
 * which is why resolved URLs are cached in Postgres (see src/db/schema.ts).
 */

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const TLDS = ["si", "tv", "to", "org", "fr", "eu"] as const;

const DOMAIN_TTL_MS = 10 * 60 * 1000;

let domainCache: { host: string; at: number } | null = null;

/** Tiny in-process cookie jar so token redemption behaves like a browser. */
const jar = new Map<string, string>();

function mergeCookies(url: string, headers: Headers) {
  const raw = headers.getSetCookie?.() ?? [];
  const host = new URL(url).hostname;
  for (const cookie of raw) {
    const [pair] = cookie.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) continue;
    jar.set(`${host}|${name}`, value);
  }
}

function cookieHeader(url: string): string | undefined {
  const host = new URL(url).hostname;
  const entries: string[] = [];
  for (const [key, value] of jar) {
    if (key.startsWith(`${host}|`)) entries.push(`${key.split("|")[1]}=${value}`);
  }
  return entries.length ? entries.join("; ") : undefined;
}

async function http(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs = 20_000, headers, ...rest } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const cookie = cookieHeader(url);
  try {
    const response = await fetch(url, {
      ...rest,
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "user-agent": UA,
        "accept-language": "fr-FR,fr;q=0.9,en;q=0.8",
        ...(cookie ? { cookie } : {}),
        ...(headers as Record<string, string> | undefined),
      },
    });
    mergeCookies(url, response.headers);
    return response;
  } finally {
    clearTimeout(timer);
  }
}

/** Mirrors `sama_resolve_domain`: probe the mirrors listed on anime-sama.pw. */
export async function resolveDomain(force = false): Promise<string> {
  if (!force && domainCache && Date.now() - domainCache.at < DOMAIN_TTL_MS) {
    return domainCache.host;
  }
  for (const tld of TLDS) {
    try {
      const response = await http(`https://anime-sama.${tld}/`, {
        redirect: "follow",
        timeoutMs: 9000,
      });
      if (!response.ok || !response.url.startsWith("http")) continue;
      const final = new URL(response.url);
      // some mirrors only serve a "we moved" splash page: only keep a mirror
      // that actually serves the catalogue root.
      if (final.pathname === "/" || final.pathname === "") {
        domainCache = { host: final.hostname, at: Date.now() };
        return final.hostname;
      }
    } catch {
      // try the next mirror
    }
  }
  throw new Error("Aucun domaine anime-sama joignable (.si/.tv/.to/.org/.fr/.eu)");
}

function originOf(host: string) {
  return `https://${host}`;
}

export type SearchResult = {
  slug: string;
  title: string;
  meta: string;
  subtitle: string;
  imageUrl: string | null;
  url: string;
};

function decodeEntities(value: string) {
  return value
    .replace(/&#039;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .trim();
}

function stripMarks(value: string) {
  return value.replace(/<\/?mark>/g, "");
}

function stripTags(value: string) {
  return value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Mirrors `sama_search` (POST on /template-php/defaut/fetch.php). */
export async function searchAnime(query: string): Promise<SearchResult[]> {
  const host = await resolveDomain();
  const body = new URLSearchParams({ query }).toString();
  const response = await http(
    `${originOf(host)}/template-php/defaut/fetch.php`,
    {
      method: "POST",
      body,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
        origin: originOf(host),
      },
    },
  );
  const html = await response.text();
  const results: SearchResult[] = [];
  const pattern =
    /<a href="https?:\/\/[^"]*\/catalogue\/([^"]+)" class="asn-search-result">\s*<img[^>]*src="([^"]*)"[^>]*>.*?asn-search-result-title">([\s\S]*?)<\/h3>\s*<p class="asn-search-meta">([\s\S]*?)<\/p>\s*<p class="asn-search-result-subtitle">([\s\S]*?)<\/p>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const slug = decodeURIComponent(match[1]).replace(/\/+$/, "");
    results.push({
      slug,
      title: decodeEntities(stripMarks(match[3])),
      meta: decodeEntities(match[4]),
      subtitle: decodeEntities(match[5]),
      imageUrl: match[2] || null,
      url: `${originOf(host)}/catalogue/${slug}/`,
    });
  }
  return results;
}

export type SeasonInfo = {
  label: string;
  path: string;
  seasonNumber: number | null;
  languages: string[];
  sortOrder: number;
};

export type AnimeInfo = {
  slug: string;
  title: string;
  imageUrl: string | null;
  synopsis: string | null;
  seasons: SeasonInfo[];
  sourceUrl: string;
};

/** Mirrors `sama_seasons` (panneauAnime() calls on the catalogue page). */
export async function fetchCatalog(slug: string): Promise<AnimeInfo> {
  const host = await resolveDomain();
  const url = `${originOf(host)}/catalogue/${slug}/`;
  const response = await http(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`Catalogue introuvable (${response.status})`);
  const html = await response.text();

  const titleMatch =
    html.match(/<h1[^>]*id="titreOeuvre"[^>]*>([\s\S]*?)<\/h1>/i) ??
    html.match(/<h1[^>]*class="[^"]*titre[^"]*"[^>]*>([\s\S]*?)<\/h1>/i);
  const metaMatch = html.match(
    /<meta name="description" content="([^"]*)"/i,
  );
  const imageMatch = html.match(
    /cdn\.jsdelivr\.net\/gh\/Anime-Sama\/IMG@img\/contenu\/(?!thumb\/)[a-z0-9/.-]+\.(?:jpg|jpeg|webp|png)/i,
  );
  const synopsisMatch = html.match(
    /class="oe-synopsis[^"]*"[^>]*>([\s\S]*?)<\/p>/i,
  );

  const seasons: SeasonInfo[] = [];
  const seen = new Set<string>();
  const panneau = /panneauAnime\("([^"]*)", *"([^"]*)"\)/g;
  let m: RegExpExecArray | null;
  let order = 0;
  while ((m = panneau.exec(html)) !== null) {
    const label = m[1];
    let path = m[2];
    if (path === "url" || label === "nom") continue;
    path = path.replace(/\/(vf|vostfr|vf1|vf2|vj|va|var|vcn|vqc|vkr)\/?$/, "");
    path = path.replace(/\/+$/, "");
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const seasonNumber = path.startsWith("saison")
      ? Number.parseInt(path.replace(/^saison/, ""), 10) || null
      : null;
    seasons.push({
      label: decodeEntities(label),
      path,
      seasonNumber,
      languages: [],
      sortOrder: order++,
    });
  }

  return {
    slug,
    title: titleMatch ? decodeEntities(stripMarks(titleMatch[1])) : slug,
    imageUrl: imageMatch ? `https://${imageMatch[0]}` : null,
    synopsis: synopsisMatch
      ? decodeEntities(stripTags(synopsisMatch[1]))
      : metaMatch
        ? decodeEntities(metaMatch[1])
        : null,
    seasons,
    sourceUrl: url,
  };
}

export type EpisodeSlot = {
  index: number; // 1-based, within the season
  globalNumber: number | null;
  players: { lienId: string; host: string; lecteur: string }[];
};

export type SeasonPage = {
  slug: string;
  seasonPath: string;
  lang: string;
  jeton: string;
  languages: string[];
  episodes: EpisodeSlot[];
  sourceUrl: string;
};

const LECTEUR_LABELS: Record<string, string> = {
  "ansembed.net": "Vidmoly",
  "vidmoly.to": "Vidmoly",
  "vidmoly.net": "Vidmoly",
  "vidmoly.biz": "Vidmoly",
  "uqload.vc": "Uqload",
  "voe.sx": "VOE",
  "sendvid.com": "Sendvid",
  "sibnet.ru": "Sibnet",
  "vk.com": "VK",
  "vkvideo.ru": "VK",
  "dailymotion.com": "Dailymotion",
  "youtube.com": "YouTube",
  "jamespatterncamera.com": "VOE",
  "derricknationtop.com": "VOE",
};

function lecteurLabel(host: string) {
  return LECTEUR_LABELS[host] ?? host;
}

/**
 * Mirrors `sama_eps_rows`: reads the episode arrays of a season/lang page and
 * flattens every player ("eps1", "eps2", …) into one slot per episode.
 */
export async function fetchSeasonPage(
  slug: string,
  seasonPath: string,
  lang: string,
): Promise<SeasonPage> {
  const host = await resolveDomain();
  const base = `${originOf(host)}/catalogue/${slug}/${seasonPath}/${lang}/`;
  const response = await http(base, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(
      `Saison ${seasonPath}/${lang} indisponible (${response.status})`,
    );
  }
  const html = await response.text();

  const jeton = html.match(/var epsJeton = "([^"]+)"/)?.[1] ?? "";
  const declared = html.match(/var languesDispo = \[([^\]]*)\]/)?.[1] ?? "";
  const languages = Array.from(
    declared.matchAll(/"([^"]+)"/g),
  ).map((m) => m[1]);
  const uniqueLanguages = languages.length
    ? [...new Set(languages)]
    : [...new Set(["vostfr", "vf"])];

  const metaRaw = html.match(/var epsMeta = (\{[^\n]*\});/)?.[1] ?? "{}";
  let meta: Record<string, string[]> = {};
  try {
    meta = JSON.parse(metaRaw) as Record<string, string[]>;
  } catch {
    meta = {};
  }

  const lists: { order: number; items: string[] }[] = [];
  for (const m of html.matchAll(/var eps(\d+) = \[([^\]]*)\]/g)) {
    const order = Number.parseInt(m[1], 10);
    const items = (m[2].match(/"([^"]+)"/g) ?? []).map((v) =>
      v.slice(1, -1).replace(/^lien:/, ""),
    );
    lists.push({ order, items });
  }
  lists.sort((a, b) => a.order - b.order);

  const length = lists.reduce((max, list) => Math.max(max, list.items.length), 0);
  const episodes: EpisodeSlot[] = [];
  for (let i = 0; i < length; i += 1) {
    const players: EpisodeSlot["players"] = [];
    for (const list of lists) {
      const lienId = list.items[i];
      if (!lienId) continue;
      const hosts = meta[lienId] ?? [];
      players.push({
        lienId,
        host: hosts[0] ?? "inconnu",
        lecteur: hosts[0] ? lecteurLabel(hosts[0]) : `Lecteur ${list.order}`,
      });
    }
    if (players.length) episodes.push({ index: i + 1, globalNumber: null, players });
  }

  return {
    slug,
    seasonPath,
    lang,
    jeton,
    languages: uniqueLanguages,
    episodes,
    sourceUrl: base,
  };
}

/** Mirrors the `/api/lien.php` redemption used by the site's own player. */
export async function redeemLien(
  jeton: string,
  lienId: string,
  referer: string,
): Promise<string | null> {
  const host = await resolveDomain();
  const url =
    `${originOf(host)}/api/lien.php?j=${encodeURIComponent(jeton)}` +
    `&l=${encodeURIComponent(lienId)}`;
  const response = await http(url, {
    headers: { accept: "*/*", referer, "x-requested-with": "XMLHttpRequest" },
  });
  if (!response.ok) return null;
  const text = await response.text();
  try {
    const data = JSON.parse(text) as { u?: string; erreur?: string };
    return data.u ?? null;
  } catch {
    return null;
  }
}

export type ExtractedStream = {
  streamUrl: string | null;
  qualities: { label: string; url: string; height: number | null }[];
  host: string | null;
};

function parseMaster(
  masterUrl: string,
  body: string,
): { label: string; url: string; height: number | null }[] {
  const out: { label: string; url: string; height: number | null }[] = [];
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
    const info = lines[i];
    const next = lines[i + 1];
    if (!next || next.startsWith("#")) continue;
    const height = Number.parseInt(
      info.match(/RESOLUTION=\d+x(\d+)/)?.[1] ?? "",
      10,
    );
    const url = next.startsWith("http") ? next : new URL(next, masterUrl).href;
    out.push({
      label: Number.isNaN(height) ? "auto" : `${height}p`,
      url,
      height: Number.isNaN(height) ? null : height,
    });
  }
  return out.sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
}

/** Mirrors `extract_video_url`: pull a direct .m3u8/.mp4 out of a player page. */
export async function extractStream(
  embedUrl: string,
  referer: string,
): Promise<ExtractedStream> {
  let host: string | null = null;
  try {
    host = new URL(embedUrl).hostname;
  } catch {
    host = null;
  }
  let html = "";
  try {
    const response = await http(embedUrl, {
      redirect: "follow",
      headers: { accept: "text/html", referer },
    });
    if (!response.ok) return { streamUrl: null, qualities: [], host };
    html = await response.text();
  } catch {
    return { streamUrl: null, qualities: [], host };
  }

  const candidates: string[] = [];
  for (const m of html.matchAll(/file:\s*['"]([^'"]+)['"]/g)) {
    const value = m[1];
    if (!/^https?:\/\//i.test(value)) continue;
    if (value.includes("/api/v1/slides")) continue;
    candidates.push(value);
  }
  for (const m of html.matchAll(/["'](https?:\/\/[^"']+\.m3u8[^"']*)["']/g)) {
    candidates.push(m[1]);
  }
  for (const m of html.matchAll(/["'](https?:\/\/[^"']+\.mp4[^"']*)["']/g)) {
    candidates.push(m[1]);
  }

  const unique = [...new Set(candidates)];
  const master = unique.find((u) => u.includes(".m3u8")) ?? unique[0] ?? null;
  if (!master) return { streamUrl: null, qualities: [], host };

  let qualities: { label: string; url: string; height: number | null }[] = [];
  if (master.includes(".m3u8")) {
    try {
      const response = await http(master, {
        headers: { accept: "*/*", referer: embedUrl },
      });
      if (response.ok) {
        const body = await response.text();
        qualities = parseMaster(master, body);
      }
    } catch {
      // the playlist may be single-variant; that is still playable
    }
  }

  return { streamUrl: master, qualities, host };
}
