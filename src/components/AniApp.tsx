"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import HlsPlayer, { type Quality } from "./HlsPlayer";

type SearchResult = {
  slug: string;
  title: string;
  meta: string;
  subtitle: string;
  imageUrl: string | null;
  url: string;
};

type SeasonInfo = {
  label: string;
  path: string;
  seasonNumber: number | null;
  languages: string[];
  sortOrder: number;
  episodeCount: number;
  globalOffset: number | null;
};

type Anime = {
  slug: string;
  title: string;
  imageUrl: string | null;
  synopsis: string | null;
  seasons: SeasonInfo[];
  sourceUrl: string;
};

type EpisodeSlot = {
  index: number;
  globalNumber: number | null;
  players: { lienId: string; host: string; lecteur: string }[];
};

type Resolved = {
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
  qualities: Quality[];
  sourceUrl: string;
  fromCache: boolean;
  attempts: { host: string; ok: boolean; detail: string }[];
};

type Episode = Resolved & { animeTitle?: string };

const LANG_LABEL: Record<string, string> = {
  vostfr: "VOSTFR",
  vf: "VF",
  vf1: "VF (part. 1)",
  vf2: "VF (part. 2)",
  vj: "Japonais",
  va: "Anglais",
};

function langLabel(lang: string) {
  return LANG_LABEL[lang] ?? lang.toUpperCase();
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok || (data as { ok?: boolean }).ok === false) {
    throw new Error(data.error ?? `Erreur ${response.status}`);
  }
  return data;
}

export default function AniApp({ embedded = false }: { embedded?: boolean } = {}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [anime, setAnime] = useState<Anime | null>(null);
  const [seasonPath, setSeasonPath] = useState<string | null>(null);
  const [lang, setLang] = useState("vostfr");
  const [episodes, setEpisodes] = useState<EpisodeSlot[]>([]);
  const [languages, setLanguages] = useState<string[]>([]);
  const [episode, setEpisode] = useState<Episode | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [host, setHost] = useState<string>("");
  const [recent, setRecent] = useState<string[]>([]);
  const [history, setHistory] = useState<
    {
      id: number;
      animeTitle: string;
      seasonLabel: string;
      lang: string;
      globalNumber: number | null;
      episodeIndex: number;
    }[]
  >([]);
  const [highlight, setHighlight] = useState<number | null>(null);

  const currentSeason = useMemo(
    () => anime?.seasons.find((season) => season.path === seasonPath) ?? null,
    [anime, seasonPath],
  );

  const refreshMeta = useCallback(async () => {
    try {
      const data = await getJson<{
        host: string;
        recent: string[];
      }>("/api/search");
      setHost(data.host ?? "");
      setRecent(data.recent ?? []);
    } catch {
      /* non blocking */
    }
    try {
      const data = await getJson<{
        history: {
          id: number;
          animeTitle: string;
          seasonLabel: string;
          lang: string;
          globalNumber: number | null;
          episodeIndex: number;
        }[];
      }>("/api/history");
      setHistory(data.history ?? []);
    } catch {
      /* non blocking */
    }
  }, []);

  useEffect(() => {
    void refreshMeta();
  }, [refreshMeta]);

  const runSearch = useCallback(
    async (term: string) => {
      const trimmed = term.trim();
      if (!trimmed) return;
      setBusy("search");
      setError(null);
      setResults([]);
      setAnime(null);
      setEpisode(null);
      setEpisodes([]);
      try {
        const data = await getJson<{
          host: string;
          results: SearchResult[];
          recent: string[];
        }>(`/api/search?q=${encodeURIComponent(trimmed)}`);
        setResults(data.results);
        setHost(data.host ?? host);
        setRecent(data.recent ?? []);
        if (!data.results.length) {
          setError(`Aucun résultat pour « ${trimmed} »`);
        }
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [host],
  );

  const openAnime = useCallback(async (slug: string) => {
    setBusy("anime");
    setError(null);
    setEpisode(null);
    try {
      const data = await getJson<{ anime: Anime }>(
        `/api/anime?slug=${encodeURIComponent(slug)}`,
      );
      setAnime(data.anime);
      const first =
        data.anime.seasons.find((season) => season.seasonNumber !== null) ??
        data.anime.seasons[0];
      setSeasonPath(first?.path ?? null);
      setEpisodes([]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }, []);

  const loadEpisodes = useCallback(
    async (slug: string, path: string, chosenLang: string, offset: number | null) => {
      setBusy("episodes");
      setError(null);
      try {
        const data = await getJson<{
          page: { episodes: EpisodeSlot[]; languages: string[] };
        }>(
          `/api/season?slug=${encodeURIComponent(slug)}&season=${encodeURIComponent(
            path,
          )}&lang=${encodeURIComponent(chosenLang)}${
            offset === null ? "" : `&offset=${offset}`
          }`,
        );
        setEpisodes(data.page.episodes);
        setLanguages(data.page.languages ?? []);
      } catch (err) {
        setError((err as Error).message);
        setEpisodes([]);
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  useEffect(() => {
    if (!anime || !seasonPath) return;
    const offset = currentSeason?.globalOffset ?? null;
    void loadEpisodes(anime.slug, seasonPath, lang, offset);
  }, [anime, seasonPath, lang, currentSeason, loadEpisodes]);

  const play = useCallback(
    async (index: number) => {
      if (!anime || !seasonPath) return;
      setBusy(`play:${index}`);
      setError(null);
      const global =
        currentSeason?.globalOffset === null ||
        currentSeason?.globalOffset === undefined
          ? null
          : currentSeason.globalOffset + index;
      try {
        const data = await getJson<{ episode: Resolved }>(
          `/api/resolve?slug=${encodeURIComponent(anime.slug)}&season=${encodeURIComponent(
            seasonPath,
          )}&lang=${encodeURIComponent(lang)}&index=${index}${
            global === null ? "" : `&global=${global}`
          }`,
        );
        setEpisode({
          ...data.episode,
          animeTitle: anime.title,
          seasonLabel: currentSeason?.label ?? seasonPath,
        });
        setHighlight(index);
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [anime, seasonPath, lang, currentSeason],
  );

  const findEpisode = useCallback(
    async (term: string, globalNumber: number, slug?: string) => {
      setBusy("find");
      setError(null);
      setEpisode(null);
      setResults([]);
      setEpisodes([]);
      setAnime(null);
      setQuery(term);
      try {
        const data = await getJson<{
          anime: Anime;
          seasons: SeasonInfo[];
          chosen: {
            season: SeasonInfo;
            lang: string;
            index: number;
            globalNumber: number;
          };
          episode: Resolved;
        }>(
          `/api/find?q=${encodeURIComponent(term)}&ep=${globalNumber}${
            slug ? `&slug=${encodeURIComponent(slug)}` : ""
          }`,
        );
        const merged: Anime = { ...data.anime, seasons: data.seasons };
        setAnime(merged);
        setSeasonPath(data.chosen.season.path);
        setLang(data.chosen.lang);
        setLanguages(data.chosen.season.languages?.length
          ? data.chosen.season.languages
          : [data.chosen.lang]);
        setEpisode({
          ...data.episode,
          animeTitle: data.anime.title,
          seasonLabel: data.chosen.season.label,
        });
        setHighlight(data.chosen.index);
        setResults([]);
        await loadEpisodes(
          data.anime.slug,
          data.chosen.season.path,
          data.chosen.lang,
          data.chosen.season.globalOffset ?? null,
        );
        void refreshMeta();
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [loadEpisodes, refreshMeta],
  );

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-24 pt-8 sm:px-6">
      <header className={embedded ? "hidden" : "mb-8"}>
        <div className="flex flex-wrap items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-gradient-to-br from-emerald-400 to-teal-600 text-lg font-black text-slate-950">
            an
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
              AniCLI Web
            </h1>
            <p className="text-sm text-slate-400">
              Portage du{" "}
              <a
                href="https://github.com/XalyX-industries/Ani-CLI-Multiling"
                target="_blank"
                rel="noreferrer"
                className="text-emerald-400 underline decoration-emerald-400/40 hover:decoration-emerald-400"
              >
                fork Ani-CLI-Multiling
              </a>{" "}
              · source <code className="text-slate-300">anime-sama</code> · VF/VOSTFR
            </p>
          </div>
        </div>
        {host ? (
          <p className="mt-3 inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            domaine actif résolu automatiquement : <strong>{host}</strong>
          </p>
        ) : null}
      </header>

      <section className="mb-8 overflow-hidden rounded-3xl border border-amber-400/25 bg-gradient-to-br from-amber-500/10 via-slate-900 to-slate-900 p-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-amber-300">
          Requête directe
        </p>
        <h2 className="mt-2 text-xl font-bold text-white sm:text-2xl">
          Trouver l&apos;épisode 67 de Shingeki no Kyojin
        </h2>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-300">
          Exécute la chaîne complète d&apos;ani-cli en une requête : recherche POST,
          catalogue, résolution des saisons avec numérotation globale, rachat du
          <code className="mx-1 rounded bg-white/10 px-1">lien</code> via
          <code className="mx-1 rounded bg-white/10 px-1">/api/lien.php</code>, puis
          extraction du flux HLS. Le résultat est mis en cache en PostgreSQL.
        </p>
        <button
          type="button"
          disabled={busy === "find"}
          onClick={() => findEpisode("shingeki no kyojin", 67, "shingeki-no-kyojin")}
          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-amber-400 px-5 py-2.5 font-semibold text-slate-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy === "find" ? "Résolution en cours…" : "Lancer l'épisode 67 ▸"}
        </button>
      </section>

      <section className="mb-8">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch(query);
          }}
          className="flex flex-wrap gap-3"
        >
          <div className="relative flex-1 min-w-[240px]">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Rechercher un anime (ex. shingeki no kyojin, one piece…)"
              className="w-full rounded-xl border border-white/10 bg-slate-900/80 px-4 py-3 text-white placeholder:text-slate-500 outline-none focus:border-emerald-400/60 focus:ring-2 focus:ring-emerald-400/20"
            />
          </div>
          <button
            type="submit"
            disabled={busy === "search"}
            className="rounded-xl bg-white px-6 py-3 font-semibold text-slate-950 transition hover:bg-slate-200 disabled:opacity-60"
          >
            {busy === "search" ? "Recherche…" : "Rechercher"}
          </button>
        </form>
        {recent.length ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500">Récents :</span>
            {recent.slice(0, 8).map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => {
                  setQuery(term);
                  void runSearch(term);
                }}
                className="rounded-full bg-white/5 px-2.5 py-1 text-slate-300 transition hover:bg-white/15"
              >
                {term}
              </button>
            ))}
          </div>
        ) : null}
      </section>

      {error ? (
        <div className="mb-8 rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      ) : null}

      {episode ? (
        <section className="mb-10 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div>
            {episode.streamUrl ? (
              <HlsPlayer
                src={episode.streamUrl}
                poster={anime?.imageUrl ?? null}
                qualities={episode.qualities ?? []}
              />
            ) : (
              <div className="grid aspect-video place-items-center rounded-2xl border border-white/10 bg-black text-sm text-slate-400">
                Flux direct indisponible pour ce lecteur.
              </div>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 font-medium text-emerald-300">
                {episode.fromCache ? "servi depuis le cache PostgreSQL" : "résolu à l'instant"}
              </span>
              <span className="rounded-full bg-white/10 px-2.5 py-1 text-slate-300">
                lecteur {episode.lecteur}
              </span>
              <span className="rounded-full bg-white/10 px-2.5 py-1 text-slate-300">
                {langLabel(episode.lang)}
              </span>
              <span className="rounded-full bg-white/10 px-2.5 py-1 font-mono text-slate-400">
                lien:{episode.lienId}
              </span>
              {episode.embedUrl ? (
                <a
                  href={episode.embedUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-full bg-white/10 px-2.5 py-1 text-slate-300 underline decoration-white/30 hover:bg-white/20"
                >
                  lecteur d&apos;origine ↗
                </a>
              ) : null}
            </div>
          </div>

          <aside className="rounded-2xl border border-white/10 bg-slate-900/70 p-5">
            <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">
              En cours de lecture
            </p>
            <h3 className="mt-1 text-lg font-bold text-white">
              {episode.animeTitle ?? anime?.title}
            </h3>
            <p className="mt-2 text-sm text-slate-300">
              {episode.seasonLabel} · épisode {episode.episodeIndex}
              {episode.globalNumber
                ? ` (numérotation globale : ${episode.globalNumber})`
                : ""}
            </p>
            <dl className="mt-4 space-y-2 text-xs text-slate-400">
              <div className="flex justify-between gap-3">
                <dt>Saison</dt>
                <dd className="font-mono text-slate-300">{episode.seasonPath}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Langue</dt>
                <dd className="font-mono text-slate-300">{episode.lang}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Hôte vidéo</dt>
                <dd className="font-mono text-slate-300">{episode.host ?? "?"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Qualités</dt>
                <dd className="font-mono text-slate-300">
                  {(episode.qualities ?? []).map((q) => q.label).join(", ") || "auto"}
                </dd>
              </div>
            </dl>
            {episode.attempts?.length ? (
              <div className="mt-4 border-t border-white/10 pt-3">
                <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">
                  Lecteurs essayés
                </p>
                <ul className="mt-2 space-y-1 text-xs">
                  {episode.attempts.map((attempt) => (
                    <li key={`${attempt.host}-${attempt.detail}`} className="flex gap-2">
                      <span className={attempt.ok ? "text-emerald-400" : "text-slate-600"}>
                        {attempt.ok ? "✓" : "×"}
                      </span>
                      <span className="text-slate-400">
                        {attempt.host} —{" "}
                        {attempt.ok ? "flux obtenu" : attempt.detail}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </aside>
        </section>
      ) : null}

      {results.length ? (
        <section className="mb-10">
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-widest text-slate-500">
            {results.length} résultat(s)
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {results.map((result) => (
              <button
                key={result.slug}
                type="button"
                onClick={() => void openAnime(result.slug)}
                className="group flex gap-4 rounded-2xl border border-white/10 bg-slate-900/70 p-3 text-left transition hover:border-emerald-400/50 hover:bg-slate-900"
              >
                {result.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={result.imageUrl}
                    alt=""
                    className="h-24 w-16 flex-none rounded-lg object-cover"
                    loading="lazy"
                  />
                ) : (
                  <div className="h-24 w-16 flex-none rounded-lg bg-white/5" />
                )}
                <div className="min-w-0">
                  <p className="truncate font-semibold text-white group-hover:text-emerald-300">
                    {result.title}
                  </p>
                  <p className="mt-1 truncate text-xs text-slate-400">{result.meta}</p>
                  <p className="mt-1 line-clamp-2 text-xs text-slate-500">
                    {result.subtitle}
                  </p>
                  <p className="mt-2 font-mono text-[10px] text-emerald-400/70">
                    {result.slug}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {anime ? (
        <section className="mb-10 overflow-hidden rounded-3xl border border-white/10 bg-slate-900/60">
          <div className="flex flex-col gap-5 p-6 sm:flex-row">
            {anime.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={anime.imageUrl}
                alt={anime.title}
                className="h-56 w-full flex-none rounded-2xl object-cover sm:w-40"
              />
            ) : null}
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-white sm:text-2xl">
                {anime.title}
              </h2>
              {anime.synopsis ? (
                <p className="mt-3 line-clamp-4 text-sm leading-relaxed text-slate-400">
                  {anime.synopsis}
                </p>
              ) : null}
              <a
                href={anime.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-block text-xs text-emerald-400 underline decoration-emerald-400/40"
              >
                fiche d&apos;origine ↗
              </a>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 border-t border-white/10 px-6 py-4">
            {anime.seasons.map((season) => (
              <button
                key={season.path}
                type="button"
                onClick={() => setSeasonPath(season.path)}
                className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${
                  seasonPath === season.path
                    ? "bg-emerald-500 text-slate-950"
                    : "bg-white/5 text-slate-300 hover:bg-white/15"
                }`}
              >
                {season.label}
                {season.globalOffset !== null && season.episodeCount ? (
                  <span
                    className={`ml-2 text-xs ${
                      seasonPath === season.path ? "text-slate-800" : "text-slate-500"
                    }`}
                  >
                    {season.globalOffset + 1}–
                    {season.globalOffset + season.episodeCount}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          {languages.length > 1 ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-white/10 px-6 py-3">
              <span className="text-xs uppercase tracking-widest text-slate-500">
                Langue
              </span>
              {languages.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => setLang(code)}
                  className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                    lang === code
                      ? "bg-white text-slate-950"
                      : "bg-white/5 text-slate-300 hover:bg-white/15"
                  }`}
                >
                  {langLabel(code)}
                </button>
              ))}
            </div>
          ) : null}

          <div className="border-t border-white/10 px-6 py-5">
            <div className="mb-3 flex items-baseline justify-between">
              <h3 className="text-sm font-semibold uppercase tracking-widest text-slate-500">
                Épisodes
              </h3>
              {currentSeason?.globalOffset !== null &&
              currentSeason?.globalOffset !== undefined ? (
                <p className="text-xs text-slate-500">
                  saison {currentSeason.path} · décalage global{" "}
                  <span className="font-mono text-slate-300">
                    +{currentSeason.globalOffset}
                  </span>
                </p>
              ) : null}
            </div>

            {busy === "episodes" ? (
              <p className="text-sm text-slate-400">Chargement des épisodes…</p>
            ) : episodes.length ? (
              <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8">
                {episodes.map((slot) => (
                  <button
                    key={slot.index}
                    type="button"
                    onClick={() => void play(slot.index)}
                    disabled={busy === `play:${slot.index}`}
                    className={`group rounded-xl border px-2 py-3 text-center transition ${
                      highlight === slot.index
                        ? "border-amber-400 bg-amber-400/20"
                        : "border-white/10 bg-white/5 hover:border-emerald-400/60 hover:bg-emerald-400/10"
                    } disabled:opacity-50`}
                  >
                    <span className="block text-base font-bold text-white">
                      {busy === `play:${slot.index}` ? "…" : slot.index}
                    </span>
                    <span className="block text-[10px] text-slate-500">
                      {slot.globalNumber
                        ? `n°${slot.globalNumber}`
                        : `${slot.players.length} lect.`}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-sm text-slate-500">
                Aucun épisode listé pour cette saison/langue.
              </p>
            )}
          </div>
        </section>
      ) : null}

      {history.length ? (
        <section className="mb-10 rounded-2xl border border-white/10 bg-slate-900/50 p-5">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-widest text-slate-500">
            Historique (équivalent web du fichier <code>ani-hsts</code>)
          </h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {history.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between gap-3 rounded-xl bg-white/5 px-3 py-2 text-sm"
              >
                <span className="min-w-0 truncate text-slate-200">
                  {row.animeTitle}
                  <span className="text-slate-500"> · {row.seasonLabel}</span>
                </span>
                <span className="flex-none text-xs text-slate-400">
                  ép. {row.episodeIndex}
                  {row.globalNumber ? ` (n°${row.globalNumber})` : ""} ·{" "}
                  {langLabel(row.lang)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {busy && busy !== "search" && busy !== "find" ? (
        <p className="text-sm text-slate-500">Chargement…</p>
      ) : null}

      <footer className="mt-12 border-t border-white/10 pt-6 text-xs leading-relaxed text-slate-500">
        <p>
          Cette application n&apos;héberge aucun contenu : elle interroge
          anime-sama exactement comme le fait le script
          <code className="mx-1 rounded bg-white/10 px-1">ani-cli</code>
          (<code className="mx-1">--site anime-sama</code>) et affiche les lecteurs
          tiers qu&apos;il renvoie. Vérifiez la législation applicable dans votre pays
          avant utilisation.
        </p>
      </footer>
    </div>
  );
}
