/**
 * FRAnime source — web port of the `franime_*`, `decrypt_watch2` and
 * `extract_video_url` helpers of XalyX-industries/Ani-CLI-Multiling.
 *
 *   catalogue : GET  {base}/api/animes                              (≈ 11 MB)
 *   details   : GET  {base}/api/anime-by-id/{id}
 *   watch2    : GET  {base}/api/anime/{id}/{season}/{episode}/{lang}/{player}
 *               (all indexes are 0-based, lang is "vo" or "vf")
 *
 * The API sits behind Cloudflare. When the server IP is banned the app keeps
 * working through the *browser bridge*: the visitor's browser downloads the
 * catalogue / watch2 answers and posts them to this server, which stores and
 * decodes them (see /api/franime/import and /api/franime/resolve).
 */
import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  appSettings,
  franimeStreams,
  franimeTitles,
  type FranimeRawSeason,
} from "@/db/schema";

const DEFAULT_BASE = "https://api.franime.fr";
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export const STREAM_TTL_MS = 2 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* settings                                                            */
/* ------------------------------------------------------------------ */

export async function getSetting(key: string): Promise<string | null> {
  const rows = await db
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .limit(1);
  return rows[0]?.value ?? null;
}

export async function setSetting(key: string, value: string | null) {
  if (value === null || value === "") {
    await db.delete(appSettings).where(eq(appSettings.key, key));
    return;
  }
  await db
    .insert(appSettings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: appSettings.key,
      set: { value, updatedAt: new Date() },
    });
}

export type FranimeConfig = {
  base: string;
  cookie: string | null;
  userAgent: string;
};

function normalizeCookie(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return null;
  return trimmed.includes("=") ? trimmed : `cf_clearance=${trimmed}`;
}

export async function getConfig(): Promise<FranimeConfig> {
  const [base, cookie, ua] = await Promise.all([
    getSetting("franime_api_base"),
    getSetting("franime_cf_clearance"),
    getSetting("franime_user_agent"),
  ]);
  return {
    base: (base || process.env.FRANIME_API_BASE || DEFAULT_BASE).replace(
      /\/+$/,
      "",
    ),
    cookie: normalizeCookie(cookie || process.env.FRANIME_CF_CLEARANCE || null),
    userAgent: ua || process.env.FRANIME_USER_AGENT || DEFAULT_UA,
  };
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

export class FranimeBlockedError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "FranimeBlockedError";
    this.status = status;
  }
}

export class FranimeRateLimitError extends Error {
  retryAfter: number;
  constructor(retryAfter: number) {
    super(
      `FRAnime limite le débit (429). Réessaie dans ~${retryAfter}s ou patiente 10-15 minutes.`,
    );
    this.name = "FranimeRateLimitError";
    this.retryAfter = retryAfter;
  }
}

export class FranimeMirrorOnlyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FranimeMirrorOnlyError";
  }
}

function relayCandidates(base: string, path: string) {
  const target = `${DEFAULT_BASE}${path}`;
  return [
    `${base}/api/proxy?url=${encodeURIComponent(target)}`,
    `${base}/proxy?url=${encodeURIComponent(target)}`,
    `${base}${path}`,
  ];
}

async function fetchWithHeaders(
  url: string,
  cfg: FranimeConfig,
  timeoutMs: number,
): Promise<{ response: Response; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const relayToken = process.env.FRANIME_RELAY_TOKEN;
  // Le cookie/UA sont transmis tels quels au relais, qui sort depuis l'IP
  // domestique où cf_clearance a été émis (cf. relay/server.mjs).
  const isRelay = cfg.base !== DEFAULT_BASE && url.startsWith(cfg.base);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
      headers: {
        accept: "application/json",
        origin: "https://franime.fr",
        referer: "https://franime.fr/",
        "user-agent": cfg.userAgent,
        ...(cfg.cookie ? { cookie: cfg.cookie } : {}),
        ...(isRelay && relayToken ? { authorization: `Bearer ${relayToken}` } : {}),
      },
    });
    return { response, text: await response.text() };
  } finally {
    clearTimeout(timer);
  }
}

async function probeMirrorRoot(base: string, cfg: FranimeConfig, timeoutMs: number) {
  try {
    const { response, text } = await fetchWithHeaders(base, cfg, timeoutMs);
    if (!response.ok) return false;
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed);
  } catch {
    return false;
  }
}

async function faFetch(path: string, timeoutMs = 30_000): Promise<string> {
  const cfg = await getConfig();
  const urls = cfg.base === DEFAULT_BASE ? [`${cfg.base}${path}`] : relayCandidates(cfg.base, path);
  let lastHttpError: Error | null = null;
  let blockedError: FranimeBlockedError | null = null;
  let rateLimitError: FranimeRateLimitError | null = null;
  let saw404 = false;

  try {
    for (const url of urls) {
      const { response, text } = await fetchWithHeaders(url, cfg, timeoutMs);
      const looksBlocked =
        /attention required|sorry, you have been blocked|just a moment|cf-error-details/i.test(
          text.slice(0, 6000),
        );
      if (response.status === 403 || (looksBlocked && !response.ok)) {
        let relayMessage: string | null = null;
        try {
          const parsed = JSON.parse(text) as { error?: unknown };
          if (typeof parsed.error === "string") relayMessage = parsed.error;
        } catch {
          /* HTML de challenge Cloudflare */
        }
        const error = new FranimeBlockedError(
          relayMessage ??
            "Cloudflare bloque l'accès serveur à api.franime.fr (IP du serveur bannie).",
          response.status,
        );
        // En mode relais, un 403 sur le premier candidat ne doit pas empêcher
        // d'essayer les autres (ex. /api/proxy indisponible mais /api/animes présent).
        if (cfg.base === DEFAULT_BASE) throw error;
        blockedError = error;
        continue;
      }
      if (response.status === 429) {
        const error = new FranimeRateLimitError(
          Number.parseInt(response.headers.get("retry-after") ?? "10", 10) || 10,
        );
        if (cfg.base === DEFAULT_BASE) throw error;
        rateLimitError = error;
        continue;
      }
      if (response.status === 404) {
        saw404 = true;
        lastHttpError = new Error(`api.franime.fr a répondu 404`);
        continue;
      }
      if (!response.ok) {
        lastHttpError = new Error(`api.franime.fr a répondu ${response.status}`);
        continue;
      }
      return text;
    }

    if (blockedError) throw blockedError;
    if (rateLimitError) throw rateLimitError;

    if (cfg.base !== DEFAULT_BASE && saw404) {
      const isMirror = await probeMirrorRoot(cfg.base, cfg, Math.min(timeoutMs, 10_000));
      if (isMirror) {
        throw new FranimeMirrorOnlyError(
          "Cette URL sert seulement le catalogue JSON. Ajoute une route /api/proxy sur ton Vercel pour relayer les appels vers api.franime.fr, puis garde la même URL ici.",
        );
      }
    }
    throw lastHttpError ?? new Error("api.franime.fr est injoignable");
  } catch (error) {
    if ((error as Error).name === "AbortError") {
      throw new Error("api.franime.fr ne répond pas (délai dépassé)");
    }
    throw error;
  }
}

export type ApiProbe = {
  state: "ok" | "blocked" | "mirror" | "error";
  message: string;
  checkedAt: number;
};

let probeCache: ApiProbe | null = null;

export async function probeApi(force = false): Promise<ApiProbe> {
  if (!force && probeCache && Date.now() - probeCache.checkedAt < 60_000) {
    return probeCache;
  }
  let result: ApiProbe;
  try {
    await faFetch("/api/anime-by-id/1", 9000);
    // Le catalogue peut passer alors que l'endpoint des lecteurs est bloqué :
    // tester aussi /api/anime/.../vf/0 (un 404 y est normal et signifie que
    // Cloudflare a laissé passer la requête).
    try {
      await faFetch("/api/anime/1/0/0/vf/0", 9000);
    } catch (error) {
      if (
        error instanceof FranimeBlockedError ||
        error instanceof FranimeRateLimitError ||
        error instanceof FranimeMirrorOnlyError
      ) {
        throw error;
      }
    }
    result = { state: "ok", message: "api.franime.fr accessible (catalogue + lecteurs)", checkedAt: Date.now() };
  } catch (error) {
    if (error instanceof FranimeBlockedError) {
      result = {
        state: "blocked",
        message: error.message,
        checkedAt: Date.now(),
      };
    } else if (error instanceof FranimeMirrorOnlyError) {
      result = {
        state: "mirror",
        message: error.message,
        checkedAt: Date.now(),
      };
    } else if (error instanceof FranimeRateLimitError) {
      // reachable, just throttled
      result = { state: "ok", message: "api.franime.fr accessible (débit limité)", checkedAt: Date.now() };
    } else {
      result = {
        state: "error",
        message: (error as Error).message,
        checkedAt: Date.now(),
      };
    }
  }
  probeCache = result;
  return result;
}

/* ------------------------------------------------------------------ */
/* catalogue normalisation                                             */
/* ------------------------------------------------------------------ */

type AnyRecord = Record<string, unknown>;

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function textFrom(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (isRecord(value)) {
    return firstString(value.fr_fr, value.fr, value.en, value.en_us, ...Object.values(value));
  }
  return null;
}

export type CatalogueRow = typeof franimeTitles.$inferInsert;

export function toCatalogueRow(raw: unknown): CatalogueRow | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "number" ? raw.id : Number.parseInt(String(raw.id ?? ""), 10);
  if (!Number.isFinite(id)) return null;

  const titles: Record<string, string> = {};
  if (isRecord(raw.titles)) {
    for (const [key, value] of Object.entries(raw.titles)) {
      if (typeof value === "string" && value.trim()) titles[key] = value.trim();
    }
  }
  const titleO = firstString(raw.titleO);
  const title =
    firstString(titles.fr_fr, titles.fr, raw.title, titles.en, titles.en_us, titleO) ??
    `Anime #${id}`;

  const seasons: FranimeRawSeason[] = Array.isArray(raw.saisons)
    ? (raw.saisons.filter(isRecord) as FranimeRawSeason[])
    : [];

  let episodeCount = 0;
  let hasVf = false;
  let hasVo = false;
  for (const season of seasons) {
    const episodes = Array.isArray(season.episodes) ? season.episodes : [];
    episodeCount += episodes.length;
    for (const episode of episodes) {
      if (episode?.lang?.vf?.lecteurs?.length) hasVf = true;
      if (episode?.lang?.vo?.lecteurs?.length) hasVo = true;
    }
  }

  const { saisons: _saisons, ...meta } = raw;
  void _saisons;

  const searchParts = [title, titleO, firstString(raw.title), ...Object.values(titles)]
    .filter((part): part is string => Boolean(part))
    .map(normalizeText);

  return {
    id,
    title,
    titleO,
    titles,
    searchText: [...new Set(searchParts)].join(" | "),
    sortKey: normalizeText(title) || String(id),
    poster: firstString(raw.affiche, raw.poster, raw.image),
    seasonCount: seasons.length,
    episodeCount,
    hasVf,
    hasVo,
    meta,
    seasons,
    syncedAt: new Date(),
  };
}

export async function importEntries(entries: unknown[]): Promise<number> {
  const rows = entries
    .map(toCatalogueRow)
    .filter((row): row is CatalogueRow => row !== null);
  // Insert one at a time: the `seasons` JSONB column can be hundreds of
  // kilobytes (One Piece: 200 KB) and batching even 2 rows can exceed
  // PostgreSQL's internal limits for prepared statement parameters.
  for (const row of rows) {
    await db
      .insert(franimeTitles)
      .values(row)
      .onConflictDoUpdate({
        target: franimeTitles.id,
        set: {
          title: sql`excluded.title`,
          titleO: sql`excluded.title_o`,
          titles: sql`excluded.titles`,
          searchText: sql`excluded.search_text`,
          sortKey: sql`excluded.sort_key`,
          poster: sql`excluded.poster`,
          seasonCount: sql`excluded.season_count`,
          episodeCount: sql`excluded.episode_count`,
          hasVf: sql`excluded.has_vf`,
          hasVo: sql`excluded.has_vo`,
          meta: sql`excluded.meta`,
          seasons: sql`excluded.seasons`,
          syncedAt: sql`excluded.synced_at`,
        },
      });
  }
  if (rows.length) await setSetting("franime_catalogue_synced_at", new Date().toISOString());
  return rows.length;
}

/** Server-side catalogue download (works only when the API is reachable). */
export async function syncCatalogueFromApi(): Promise<{ imported: number }> {
  const text = await faFetch("/api/animes/", 120_000).catch(async (error) => {
    if (error instanceof FranimeBlockedError) throw error;
    return faFetch("/api/animes", 120_000);
  });
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error("Réponse catalogue inattendue");
  const imported = await importEntries(data);
  return { imported };
}

/* ------------------------------------------------------------------ */
/* search / browse                                                     */
/* ------------------------------------------------------------------ */

export type TitleCard = {
  id: number;
  title: string;
  titleO: string | null;
  poster: string | null;
  seasonCount: number;
  episodeCount: number;
  hasVf: boolean;
  hasVo: boolean;
};

const cardColumns = {
  id: franimeTitles.id,
  title: franimeTitles.title,
  titleO: franimeTitles.titleO,
  poster: franimeTitles.poster,
  seasonCount: franimeTitles.seasonCount,
  episodeCount: franimeTitles.episodeCount,
  hasVf: franimeTitles.hasVf,
  hasVo: franimeTitles.hasVo,
};

export type BrowseOptions = {
  q?: string;
  letter?: string;
  lang?: "vf" | "vo" | "";
  offset?: number;
  limit?: number;
};

function tokensOf(q: string): string[] {
  return normalizeText(q)
    .split(" ")
    .filter((token) => token.length > 1 || /\d/.test(token));
}

export async function browseTitles(options: BrowseOptions) {
  const limit = Math.min(Math.max(options.limit ?? 48, 1), 120);
  const offset = Math.max(options.offset ?? 0, 0);
  const tokens = options.q ? tokensOf(options.q) : [];

  const filters: SQL[] = [];
  if (options.letter) {
    const letter = options.letter.toLowerCase();
    if (letter === "#") filters.push(sql`${franimeTitles.sortKey} !~ '^[a-z]'`);
    else if (/^[a-z]$/.test(letter))
      filters.push(sql`${franimeTitles.sortKey} LIKE ${letter + "%"}`);
  }
  if (options.lang === "vf") filters.push(eq(franimeTitles.hasVf, true));
  if (options.lang === "vo") filters.push(eq(franimeTitles.hasVo, true));

  const run = async (need: number) => {
    const conditions = [...filters];
    let score: SQL = sql`0`;
    if (tokens.length) {
      score = sql.join(
        tokens.map(
          (token) =>
            sql`(CASE WHEN ${franimeTitles.searchText} LIKE ${"%" + token + "%"} THEN 1 ELSE 0 END)`,
        ),
        sql` + `,
      );
      conditions.push(sql`(${score}) >= ${need}`);
    }
    const where = conditions.length ? and(...conditions) : undefined;

    // never ORDER BY a bare constant: PostgreSQL reads `ORDER BY 0` as a column position
    const ordering: SQL[] = tokens.length
      ? [
          desc(sql`(${score})`),
          asc(
            sql`(CASE WHEN ${franimeTitles.sortKey} LIKE ${normalizeText(options.q ?? "") + "%"} THEN 0 ELSE 1 END)`,
          ),
          asc(franimeTitles.sortKey),
        ]
      : [asc(franimeTitles.sortKey)];

    const [totalRow] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(franimeTitles)
      .where(where);
    const items = await db
      .select(cardColumns)
      .from(franimeTitles)
      .where(where)
      .orderBy(...ordering)
      .limit(limit)
      .offset(offset);
    return { total: totalRow?.total ?? 0, items };
  };

  if (!tokens.length) return { ...(await run(0)), fuzzy: false };
  const strict = await run(tokens.length);
  if (strict.total > 0 || tokens.length < 2) return { ...strict, fuzzy: false };
  const relaxed = await run(Math.max(1, Math.ceil(tokens.length * 0.6)));
  return { ...relaxed, fuzzy: true };
}

export async function catalogueStats() {
  const [row] = await db
    .select({
      titles: sql<number>`count(*)::int`,
      episodes: sql<number>`coalesce(sum(${franimeTitles.episodeCount}), 0)::int`,
      vf: sql<number>`count(*) filter (where ${franimeTitles.hasVf})::int`,
    })
    .from(franimeTitles);
  return {
    titles: row?.titles ?? 0,
    episodes: row?.episodes ?? 0,
    vf: row?.vf ?? 0,
    syncedAt: await getSetting("franime_catalogue_synced_at"),
  };
}

/* ------------------------------------------------------------------ */
/* anime details                                                       */
/* ------------------------------------------------------------------ */

export type EpisodeSummary = {
  index: number;
  title: string | null;
  vo: string[];
  vf: string[];
};

export type SeasonSummary = {
  index: number;
  title: string;
  episodeCount: number;
  globalOffset: number;
  voCount: number;
  vfCount: number;
  episodes: EpisodeSummary[];
};

export type AnimeDetails = {
  id: number;
  title: string;
  titleO: string | null;
  altTitles: string[];
  poster: string | null;
  synopsis: string | null;
  genres: string[];
  seasons: SeasonSummary[];
  totalEpisodes: number;
};

export function summarizeSeasons(seasons: FranimeRawSeason[]): SeasonSummary[] {
  let offset = 0;
  return seasons.map((season, index) => {
    const raw = Array.isArray(season.episodes) ? season.episodes : [];
    const episodes: EpisodeSummary[] = raw.map((episode, episodeIndex) => ({
      index: episodeIndex,
      title: firstString(episode?.title) ?? null,
      vo: episode?.lang?.vo?.lecteurs ?? [],
      vf: episode?.lang?.vf?.lecteurs ?? [],
    }));
    const summary: SeasonSummary = {
      index,
      title: firstString(season.title) ?? `Saison ${index + 1}`,
      episodeCount: episodes.length,
      globalOffset: offset,
      voCount: episodes.filter((e) => e.vo.length).length,
      vfCount: episodes.filter((e) => e.vf.length).length,
      episodes,
    };
    offset += episodes.length;
    return summary;
  });
}

export async function getTitleRow(id: number) {
  const rows = await db
    .select()
    .from(franimeTitles)
    .where(eq(franimeTitles.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function getAnimeDetails(id: number): Promise<AnimeDetails | null> {
  let row = await getTitleRow(id);
  if (!row) {
    // not in the local catalogue yet: try the single-title endpoint
    try {
      const text = await faFetch(`/api/anime-by-id/${id}`, 15_000);
      await importEntries([JSON.parse(text)]);
      row = await getTitleRow(id);
    } catch {
      return null;
    }
  }
  if (!row) return null;

  const meta = row.meta ?? {};
  const synopsis = textFrom(
    meta.synopsis ?? meta.description ?? meta.desc ?? meta.resume ?? meta.overview,
  );
  const genresRaw = meta.genres ?? meta.tags ?? meta.genre;
  const genres = Array.isArray(genresRaw)
    ? genresRaw
        .map((g) => (typeof g === "string" ? g : isRecord(g) ? textFrom(g.name ?? g.title ?? g) : null))
        .filter((g): g is string => Boolean(g))
    : [];

  const seasons = summarizeSeasons(row.seasons ?? []);
  return {
    id: row.id,
    title: row.title,
    titleO: row.titleO,
    altTitles: Object.values(row.titles ?? {}).filter((t) => t !== row.title),
    poster: row.poster,
    synopsis,
    genres,
    seasons,
    totalEpisodes: seasons.reduce((sum, s) => sum + s.episodeCount, 0),
  };
}

/* ------------------------------------------------------------------ */
/* watch2 decoding + provider extraction                               */
/* ------------------------------------------------------------------ */

/** base64 → hex string → single-byte XOR, exactly like `decrypt_watch2`. */
export function decryptWatch2(response: string): string | null {
  if (!response.includes("watch2")) return null;
  const cleaned = response
    .replace(/\\u0026/g, "&")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&");
  const urlMatch = cleaned.match(/https?:\/\/[^\s"'\\<>]*watch2[^\s"'\\<>]*/);
  const url = urlMatch?.[0] ?? cleaned;
  const queryStart = url.indexOf("?");
  if (queryStart === -1) return null;

  for (const pair of url.slice(queryStart + 1).split("&")) {
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    let value = pair.slice(eq + 1);
    try {
      value = decodeURIComponent(value);
    } catch {
      value = value.replace(/%3D/gi, "=");
    }
    let hex: string;
    try {
      hex = Buffer.from(value, "base64").toString("latin1");
    } catch {
      continue;
    }
    if (hex.length < 4 || !/^[0-9a-fA-F]+$/.test(hex)) continue;

    const size = Math.floor(hex.length / 2);
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) bytes[i] = Number.parseInt(hex.substr(i * 2, 2), 16);

    for (let key = 1; key < 256; key += 1) {
      const probe = Math.min(size, 14);
      let head = "";
      let printable = true;
      for (let i = 0; i < probe; i += 1) {
        const code = bytes[i] ^ key;
        if (code < 32 || code > 126) {
          printable = false;
          break;
        }
        head += String.fromCharCode(code);
      }
      if (!printable || !/^https?:\/\/../.test(head)) continue;
      let full = "";
      for (let i = 0; i < size; i += 1) full += String.fromCharCode(bytes[i] ^ key);
      return full;
    }
  }
  return null;
}

/** Refuse loopback / private targets before the server fetches them. */
export function isSafeRemoteUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (host === "::1" || host.startsWith("[")) return false;
  const ipv4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  return true;
}

async function plainFetch(
  url: string,
  headers: Record<string, string>,
  init: RequestInit = {},
  timeoutMs = 20_000,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
      ...init,
      headers: { "user-agent": DEFAULT_UA, ...headers },
    });
  } finally {
    clearTimeout(timer);
  }
}

export type Extracted = { streamUrl: string; kind: "hls" | "mp4" };

/** Mirrors `extract_video_url`: sibnet gets its redirect, others a regex scan. */
export async function extractFromProvider(providerUrl: string): Promise<Extracted | null> {
  if (!isSafeRemoteUrl(providerUrl)) return null;
  const referer = "https://franime.fr/";
  try {
    if (/video\.sibnet\.ru/i.test(providerUrl)) {
      const page = await plainFetch(providerUrl, { referer });
      const html = await page.text();
      const path = html.match(/\/v\/[a-f0-9]+\/\d+\.mp4/)?.[0];
      if (!path) return null;
      const hop = await plainFetch(
        `https://video.sibnet.ru${path}`,
        { referer: providerUrl },
        { redirect: "manual" },
      );
      let location = hop.headers.get("location");
      if (!location) return null;
      if (location.startsWith("//")) location = `https:${location}`;
      return { streamUrl: location, kind: "mp4" };
    }

    const page = await plainFetch(providerUrl, { referer });
    if (!page.ok) return null;
    const html = await page.text();
    const candidates = html
      .split(/["']/)
      .filter((part) => /^https?:\/\/\S+\.(m3u8|mp4)\S*$/i.test(part))
      .map((part) => part.replace(/&amp;/g, "&").replace(/\\\//g, "/"));
    const hls = candidates.find((c) => /\.m3u8/i.test(c));
    const pick = hls ?? candidates[0];
    if (!pick) return null;
    return { streamUrl: pick, kind: /\.m3u8/i.test(pick) ? "hls" : "mp4" };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* episode resolution                                                  */
/* ------------------------------------------------------------------ */

const PLAYER_ORDER: Record<string, number> = {
  sibnet: 0,
  vidmoly: 1,
  sendvid: 2,
};

export type PlanEntry = { player: number; name: string; path: string };

export type ResolvedFranime = {
  animeId: number;
  seasonIndex: number;
  episodeIndex: number;
  lang: "vo" | "vf";
  requestedLang: "vo" | "vf";
  fellBack: boolean;
  player: string;
  providerUrl: string;
  streamUrl: string;
  kind: "hls" | "mp4";
  fromCache: boolean;
};

export class NeedsBridgeError extends Error {
  plan: PlanEntry[];
  base: string;
  lang: "vo" | "vf";
  constructor(message: string, plan: PlanEntry[], base: string, lang: "vo" | "vf") {
    super(message);
    this.name = "NeedsBridgeError";
    this.plan = plan;
    this.base = base;
    this.lang = lang;
  }
}

export function planFor(
  animeId: number,
  seasonIndex: number,
  episodeIndex: number,
  lang: "vo" | "vf",
  players: string[],
): PlanEntry[] {
  return players
    .map((name, player) => ({ name, player }))
    .filter((entry) => entry.name !== "filemoon") // needs a real browser (PoW)
    .sort(
      (a, b) =>
        (PLAYER_ORDER[a.name] ?? 9) - (PLAYER_ORDER[b.name] ?? 9) || a.player - b.player,
    )
    .map((entry) => ({
      player: entry.player,
      name: entry.name,
      path: `/api/anime/${animeId}/${seasonIndex}/${episodeIndex}/${lang}/${entry.player}`,
    }));
}

export async function resolveFranimeEpisode(input: {
  animeId: number;
  seasonIndex: number;
  episodeIndex: number;
  lang: "vo" | "vf";
  /** raw answers fetched by the browser, keyed by player index */
  apiResponses?: Record<string, string>;
}): Promise<ResolvedFranime> {
  const row = await getTitleRow(input.animeId);
  if (!row) throw new Error("Titre absent du catalogue local : charge le catalogue d'abord.");
  const season = row.seasons?.[input.seasonIndex];
  const episode = season?.episodes?.[input.episodeIndex];
  if (!season || !episode) throw new Error("Saison ou épisode introuvable");

  let lang = input.lang;
  let players = episode.lang?.[lang]?.lecteurs ?? [];
  let fellBack = false;
  if (!players.length) {
    const other = lang === "vf" ? "vo" : "vf";
    const alt = episode.lang?.[other]?.lecteurs ?? [];
    if (!alt.length) throw new Error("Aucune source pour cet épisode");
    lang = other;
    players = alt;
    fellBack = true;
  }

  // cache first (signed URLs live a few hours)
  const cached = await db
    .select()
    .from(franimeStreams)
    .where(
      and(
        eq(franimeStreams.animeId, input.animeId),
        eq(franimeStreams.seasonIndex, input.seasonIndex),
        eq(franimeStreams.episodeIndex, input.episodeIndex),
        eq(franimeStreams.lang, lang),
      ),
    )
    .limit(1);
  const hit = cached[0];
  if (
    hit?.streamUrl &&
    Date.now() - hit.resolvedAt.getTime() < STREAM_TTL_MS &&
    !input.apiResponses
  ) {
    return {
      animeId: input.animeId,
      seasonIndex: input.seasonIndex,
      episodeIndex: input.episodeIndex,
      lang,
      requestedLang: input.lang,
      fellBack,
      player: hit.player ?? "?",
      providerUrl: hit.providerUrl ?? "",
      streamUrl: hit.streamUrl,
      kind: (hit.kind as "hls" | "mp4") ?? "mp4",
      fromCache: true,
    };
  }

  const plan = planFor(input.animeId, input.seasonIndex, input.episodeIndex, lang, players);
  const cfg = await getConfig();
  let blocked: FranimeBlockedError | null = null;
  const tried: string[] = [];

  for (const [attemptIndex, entry] of plan.entries()) {
    let answer = input.apiResponses?.[String(entry.player)];
    if (answer === undefined) {
      if (input.apiResponses) continue; // bridge mode: only use what the browser sent
      // api.franime.fr limite à ~25 appels rapides (429, Retry-After ~10s)
      if (attemptIndex > 0) await new Promise((resolve) => setTimeout(resolve, 700));
      try {
        answer = await faFetch(entry.path, 20_000);
      } catch (error) {
        if (error instanceof FranimeBlockedError) {
          blocked = error;
          break;
        }
        if (error instanceof FranimeRateLimitError) throw error;
        tried.push(`${entry.name} (API)`);
        continue;
      }
    }
    const provider = decryptWatch2(answer);
    if (!provider) {
      tried.push(`${entry.name} (lien illisible)`);
      continue;
    }
    const extracted = await extractFromProvider(provider);
    if (!extracted) {
      tried.push(`${entry.name} (aucun flux)`);
      continue;
    }

    await db
      .insert(franimeStreams)
      .values({
        animeId: input.animeId,
        seasonIndex: input.seasonIndex,
        episodeIndex: input.episodeIndex,
        lang,
        player: entry.name,
        providerUrl: provider,
        streamUrl: extracted.streamUrl,
        kind: extracted.kind,
      })
      .onConflictDoUpdate({
        target: [
          franimeStreams.animeId,
          franimeStreams.seasonIndex,
          franimeStreams.episodeIndex,
          franimeStreams.lang,
        ],
        set: {
          player: entry.name,
          providerUrl: provider,
          streamUrl: extracted.streamUrl,
          kind: extracted.kind,
          resolvedAt: new Date(),
        },
      });

    return {
      animeId: input.animeId,
      seasonIndex: input.seasonIndex,
      episodeIndex: input.episodeIndex,
      lang,
      requestedLang: input.lang,
      fellBack,
      player: entry.name,
      providerUrl: provider,
      streamUrl: extracted.streamUrl,
      kind: extracted.kind,
      fromCache: false,
    };
  }

  if (blocked || (input.apiResponses && !tried.length)) {
    throw new NeedsBridgeError(
      blocked?.message ?? "Aucune réponse FRAnime exploitable reçue du navigateur.",
      plan,
      cfg.base,
      lang,
    );
  }
  throw new Error(
    `Aucun flux exploitable${tried.length ? ` — essayés : ${tried.join(", ")}` : ""}`,
  );
}

/* ------------------------------------------------------------------ */
/* "find episode N of <title>" (global numbering)                      */
/* ------------------------------------------------------------------ */

export async function locateGlobalEpisode(query: string, globalNumber: number) {
  const { items } = await browseTitles({ q: query, limit: 8 });
  if (!items.length) throw new Error(`Aucun titre FRAnime ne correspond à « ${query} »`);

  const wanted = normalizeText(query);
  const best =
    items.find((item) => normalizeText(item.title) === wanted) ??
    [...items].sort((a, b) => b.episodeCount - a.episodeCount)[0];

  const details = await getAnimeDetails(best.id);
  if (!details) throw new Error("Détails indisponibles");

  for (const season of details.seasons) {
    const start = season.globalOffset + 1;
    const end = season.globalOffset + season.episodeCount;
    if (globalNumber >= start && globalNumber <= end) {
      return {
        details,
        alternatives: items.filter((item) => item.id !== best.id),
        season,
        episodeIndex: globalNumber - season.globalOffset - 1,
        globalNumber,
      };
    }
  }
  throw new Error(
    `« ${details.title} » compte ${details.totalEpisodes} épisode(s) : le n°${globalNumber} n'existe pas.`,
  );
}
