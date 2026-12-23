import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  animes,
  episodeLinks,
  searchQueries,
  seasons as seasonsTable,
  watchEvents,
  type StreamQuality,
} from "@/db/schema";
import {
  extractStream,
  fetchCatalog,
  fetchSeasonPage,
  redeemLien,
  searchAnime,
  type AnimeInfo,
  type SeasonInfo,
  type SearchResult,
} from "./sama";

/** Player hosts we know how to turn into a direct stream, best first. */
const HOST_PRIORITY = [
  "ansembed.net",
  "vidmoly.to",
  "vidmoly.net",
  "vidmoly.biz",
  "uqload.vc",
  "dailymotion.com",
  "vk.com",
  "vkvideo.ru",
];

export const LANG_PRIORITY = ["vf", "vostfr"];

function hostRank(host: string) {
  const index = HOST_PRIORITY.indexOf(host);
  return index === -1 ? HOST_PRIORITY.length : index;
}

export async function logSearch(query: string, resultCount: number) {
  try {
    await db.insert(searchQueries).values({ query, resultCount });
  } catch {
    // logging is best-effort
  }
}

export async function recentSearches(limit = 8) {
  try {
    const rows = await db
      .select({
        query: searchQueries.query,
        createdAt: sql<string>`max(${searchQueries.createdAt})`.as("last_at"),
      })
      .from(searchQueries)
      .groupBy(searchQueries.query)
      .orderBy(desc(sql`max(${searchQueries.createdAt})`))
      .limit(limit);
    return rows.map((row) => row.query);
  } catch {
    return [];
  }
}

export async function search(query: string): Promise<SearchResult[]> {
  const results = await searchAnime(query);
  await logSearch(query, results.length);
  return results;
}

/** Fetch the catalogue page and mirror it into Postgres. */
export async function syncAnime(slug: string): Promise<AnimeInfo> {
  const info = await fetchCatalog(slug);

  await db
    .insert(animes)
    .values({
      slug: info.slug,
      title: info.title,
      subtitle: null,
      imageUrl: info.imageUrl,
      kind: null,
      year: null,
    })
    .onConflictDoUpdate({
      target: animes.slug,
      set: {
        title: info.title,
        imageUrl: info.imageUrl,
        syncedAt: new Date(),
      },
    });

  for (const season of info.seasons) {
    await db
      .insert(seasonsTable)
      .values({
        animeSlug: info.slug,
        label: season.label,
        path: season.path,
        seasonNumber: season.seasonNumber,
        languages: season.languages,
        episodeCount: 0,
        sortOrder: season.sortOrder,
      })
      .onConflictDoUpdate({
        target: [seasonsTable.animeSlug, seasonsTable.path],
        set: {
          label: season.label,
          seasonNumber: season.seasonNumber,
          sortOrder: season.sortOrder,
        },
      });
  }

  return info;
}

export type SeasonWithOffset = SeasonInfo & {
  episodeCount: number;
  globalOffset: number | null;
};

/**
 * Global episode numbering: anime-sama numbers episodes per season, so
 * "episode 67" of Attack on Titan is season 4 episode 8 (25 + 12 + 22 = 59).
 * Counts are cached in the `seasons` table to keep the request count low.
 */
export async function withGlobalOffsets(
  slug: string,
  seasons: SeasonInfo[],
): Promise<SeasonWithOffset[]> {
  const cached = await db
    .select({
      path: seasonsTable.path,
      count: seasonsTable.episodeCount,
      languages: seasonsTable.languages,
    })
    .from(seasonsTable)
    .where(eq(seasonsTable.animeSlug, slug));
  const counts = new Map(cached.map((row) => [row.path, row.count]));
  const langs = new Map(cached.map((row) => [row.path, row.languages]));

  const numeric = seasons
    .filter((season) => season.seasonNumber !== null)
    .sort((a, b) => (a.seasonNumber ?? 0) - (b.seasonNumber ?? 0));

  let offset = 0;
  const offsets = new Map<string, number>();
  for (const season of numeric) {
    let count = counts.get(season.path);
    let available = langs.get(season.path) ?? [];
    if (!count || !available.length) {
      const page = await fetchSeasonPage(slug, season.path, "vostfr").catch(
        () => null,
      );
      if (page && page.languages.length) available = page.languages;
      if (!count) count = page?.episodes.length ?? 0;
      if (count || available.length) {
        await db
          .update(seasonsTable)
          .set({
            ...(count ? { episodeCount: count } : {}),
            ...(available.length ? { languages: available } : {}),
            syncedAt: new Date(),
          })
          .where(
            and(
              eq(seasonsTable.animeSlug, slug),
              eq(seasonsTable.path, season.path),
            ),
          );
        if (count) counts.set(season.path, count);
        if (available.length) langs.set(season.path, available);
      }
    }
    offsets.set(season.path, offset);
    offset += count ?? 0;
  }

  return seasons.map((season) => ({
    ...season,
    episodeCount: counts.get(season.path) ?? 0,
    globalOffset: offsets.get(season.path) ?? null,
    languages: langs.get(season.path) ?? season.languages ?? [],
  }));
}

export async function loadSeason(
  slug: string,
  path: string,
  lang: string,
  globalOffset: number | null = null,
) {
  const raw = await fetchSeasonPage(slug, path, lang);
  const page = {
    ...raw,
    episodes: raw.episodes.map((episode) => ({
      ...episode,
      globalNumber:
        globalOffset === null ? null : globalOffset + episode.index,
    })),
  };

  await db
    .update(seasonsTable)
    .set({
      episodeCount: page.episodes.length,
      languages: page.languages,
      syncedAt: new Date(),
    })
    .where(
      and(eq(seasonsTable.animeSlug, slug), eq(seasonsTable.path, path)),
    );

  for (const episode of page.episodes) {
    for (const player of episode.players) {
      await db
        .insert(episodeLinks)
        .values({
          lienId: player.lienId,
          animeSlug: slug,
          seasonPath: path,
          lang,
          episodeIndex: episode.index,
          globalNumber: episode.globalNumber,
          host: player.host,
          status: "pending",
        })
        .onConflictDoNothing({ target: episodeLinks.lienId });
    }
  }

  return page;
}

export type ResolvedEpisode = {
  animeSlug: string;
  seasonPath: string;
  seasonLabel: string;
  lang: string;
  episodeIndex: number;
  globalNumber: number | null;
  lienId: string;
  host: string | null;
  lecteur: string;
  embedUrl: string | null;
  streamUrl: string | null;
  qualities: StreamQuality[];
  sourceUrl: string;
  fromCache: boolean;
  attempts: { host: string; ok: boolean; detail: string }[];
};

/** Resolve a playable stream for one episode slot, using the cache first. */
export async function resolveEpisode(
  slug: string,
  path: string,
  lang: string,
  index: number,
  options: { seasonLabel?: string; globalNumber?: number | null } = {},
): Promise<ResolvedEpisode> {
  const attempts: ResolvedEpisode["attempts"] = [];

  const cached = await db
    .select()
    .from(episodeLinks)
    .where(
      and(
        eq(episodeLinks.animeSlug, slug),
        eq(episodeLinks.seasonPath, path),
        eq(episodeLinks.lang, lang),
        eq(episodeLinks.episodeIndex, index),
      ),
    )
    .orderBy(episodeLinks.id);

  const ordered = [...cached].sort(
    (a, b) => hostRank(a.host ?? "") - hostRank(b.host ?? ""),
  );
  const hit = ordered.find((row) => row.streamUrl && row.status === "ok");
  if (hit?.streamUrl) {
    return {
      animeSlug: slug,
      seasonPath: path,
      seasonLabel: options.seasonLabel ?? path,
      lang,
      episodeIndex: index,
      globalNumber: options.globalNumber ?? hit.globalNumber,
      lienId: hit.lienId,
      host: hit.host,
      lecteur: hit.host ?? "lecteur",
      embedUrl: hit.embedUrl,
      streamUrl: hit.streamUrl,
      qualities: hit.qualities ?? [],
      sourceUrl: "",
      fromCache: true,
      attempts,
    };
  }

  const page = await fetchSeasonPage(slug, path, lang);
  const slot = page.episodes.find((episode) => episode.index === index);
  if (!slot) throw new Error(`Épisode ${index} introuvable dans ${path}/${lang}`);

  const referer = page.sourceUrl;
  for (const player of [...slot.players].sort(
    (a, b) => hostRank(a.host) - hostRank(b.host),
  )) {
    const embed = await redeemLien(page.jeton, player.lienId, referer);
    if (!embed) {
      attempts.push({
        host: player.host,
        ok: false,
        detail: "lien déjà utilisé ou jeton expiré",
      });
      await db
        .update(episodeLinks)
        .set({ status: "expired", resolvedAt: new Date() })
        .where(eq(episodeLinks.lienId, player.lienId));
      continue;
    }

    const extracted = await extractStream(embed, referer);
    if (!extracted.streamUrl) {
      attempts.push({
        host: player.host,
        ok: false,
        detail: "aucun flux extrait du lecteur",
      });
      await db
        .update(episodeLinks)
        .set({ embedUrl: embed, status: "no-stream", resolvedAt: new Date() })
        .where(eq(episodeLinks.lienId, player.lienId));
      continue;
    }

    attempts.push({ host: player.host, ok: true, detail: extracted.streamUrl });
    await db
      .update(episodeLinks)
      .set({
        embedUrl: embed,
        streamUrl: extracted.streamUrl,
        qualities: extracted.qualities,
        host: extracted.host ?? player.host,
        status: "ok",
        resolvedAt: new Date(),
      })
      .where(eq(episodeLinks.lienId, player.lienId));

    return {
      animeSlug: slug,
      seasonPath: path,
      seasonLabel: options.seasonLabel ?? path,
      lang,
      episodeIndex: index,
      globalNumber: options.globalNumber ?? null,
      lienId: player.lienId,
      host: extracted.host ?? player.host,
      lecteur: player.lecteur,
      embedUrl: embed,
      streamUrl: extracted.streamUrl,
      qualities: extracted.qualities,
      sourceUrl: referer,
      fromCache: false,
      attempts,
    };
  }

  throw new Error(
    `Aucun flux exploitable pour l'épisode ${index} de ${path}/${lang}` +
      (attempts.length ? ` (${attempts.map((a) => a.host).join(", ")})` : ""),
  );
}

export type FindResult = {
  query: string;
  anime: AnimeInfo;
  seasons: SeasonWithOffset[];
  chosen: {
    season: SeasonWithOffset;
    lang: string;
    index: number;
    globalNumber: number;
  };
  episode: ResolvedEpisode;
};

/** The full ani-cli pipeline: query → catalogue → season → episode → stream. */
export async function findGlobalEpisode(
  query: string,
  globalNumber: number,
  preferSlug?: string,
): Promise<FindResult> {
  let results = await searchAnime(query);
  if (!results.length && preferSlug) {
    results = [
      {
        slug: preferSlug,
        title: preferSlug,
        meta: "",
        subtitle: "",
        imageUrl: null,
        url: "",
      },
    ];
  }
  if (!results.length) throw new Error(`Aucun résultat pour « ${query} »`);

  const target = preferSlug
    ? (results.find((r) => r.slug === preferSlug) ?? results[0])
    : results[0];

  await logSearch(query, results.length);

  const anime = await syncAnime(target.slug);
  const seasonsWithOffsets = await withGlobalOffsets(target.slug, anime.seasons);

  let chosen: SeasonWithOffset | undefined;
  for (const season of seasonsWithOffsets) {
    if (season.globalOffset === null || !season.episodeCount) continue;
    const start = season.globalOffset + 1;
    const end = season.globalOffset + season.episodeCount;
    if (globalNumber >= start && globalNumber <= end) {
      chosen = season;
      break;
    }
  }
  if (!chosen) {
    throw new Error(
      `L'épisode ${globalNumber} n'existe pas dans ce catalogue (total connu : ${
        seasonsWithOffsets.reduce((sum, s) => sum + s.episodeCount, 0) || "?"
      })`,
    );
  }

  const index = globalNumber - (chosen.globalOffset ?? 0);

  const page = await loadSeason(
    target.slug,
    chosen.path,
    "vostfr",
    chosen.globalOffset,
  );
  const lang =
    LANG_PRIORITY.find((l) => page.languages.includes(l)) ??
    page.languages[0] ??
    "vostfr";
  if (lang !== "vostfr") {
    await loadSeason(target.slug, chosen.path, lang, chosen.globalOffset);
  }

  let episode: ResolvedEpisode;
  try {
    episode = await resolveEpisode(target.slug, chosen.path, lang, index, {
      seasonLabel: chosen.label,
      globalNumber,
    });
  } catch (primaryError) {
    // ani-cli behaviour: fall back to the other language episode by episode.
    const fallbackLang =
      page.languages.find((candidate) => candidate !== lang) ?? "vostfr";
    if (fallbackLang === lang) throw primaryError;
    await loadSeason(
      target.slug,
      chosen.path,
      fallbackLang,
      chosen.globalOffset,
    ).catch(() => null);
    episode = await resolveEpisode(
      target.slug,
      chosen.path,
      fallbackLang,
      index,
      { seasonLabel: chosen.label, globalNumber },
    );
    return {
      query,
      anime,
      seasons: seasonsWithOffsets,
      chosen: {
        season: chosen,
        lang: fallbackLang,
        index,
        globalNumber,
      },
      episode,
    };
  }

  await db.insert(watchEvents).values({
    animeSlug: target.slug,
    animeTitle: anime.title,
    seasonPath: chosen.path,
    seasonLabel: chosen.label,
    lang,
    globalNumber,
    episodeIndex: index,
    host: episode.host,
  });

  return {
    query,
    anime,
    seasons: seasonsWithOffsets,
    chosen: { season: chosen, lang, index, globalNumber },
    episode,
  };
}

export async function watchHistory(limit = 10) {
  try {
    return await db
      .select()
      .from(watchEvents)
      .orderBy(desc(watchEvents.createdAt))
      .limit(limit);
  } catch {
    return [];
  }
}
