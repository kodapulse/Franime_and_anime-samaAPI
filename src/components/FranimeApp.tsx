"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import HlsPlayer from "./HlsPlayer";

/* ------------------------------------------------------------------ */
/* types                                                               */
/* ------------------------------------------------------------------ */

type Card = {
  id: number;
  title: string;
  titleO: string | null;
  poster: string | null;
  seasonCount: number;
  episodeCount: number;
  hasVf: boolean;
  hasVo: boolean;
};

type EpisodeSummary = { index: number; title: string | null; vo: string[]; vf: string[] };

type SeasonSummary = {
  index: number;
  title: string;
  episodeCount: number;
  globalOffset: number;
  voCount: number;
  vfCount: number;
  episodes: EpisodeSummary[];
};

type Details = {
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

type Lang = "vo" | "vf";

type Stream = {
  animeId: number;
  seasonIndex: number;
  episodeIndex: number;
  lang: Lang;
  requestedLang: Lang;
  fellBack: boolean;
  player: string;
  providerUrl: string;
  streamUrl: string;
  kind: "hls" | "mp4";
  fromCache: boolean;
};

type Status = {
  catalogue: { titles: number; episodes: number; vf: number; syncedAt: string | null };
  api: {
    state: "ok" | "blocked" | "mirror" | "error";
    message: string;
    base: string;
    customBase: boolean;
    hasCookie: boolean;
  };
};

type PlanEntry = { player: number; name: string; path: string };

type Now = {
  stream: Stream;
  title: string;
  seasonTitle: string;
  globalNumber: number;
  poster: string | null;
};

type HistoryRow = {
  id: number;
  animeSlug: string;
  animeTitle: string;
  seasonPath: string;
  seasonLabel: string;
  lang: string;
  globalNumber: number | null;
  episodeIndex: number;
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const fmt = new Intl.NumberFormat("fr-FR");
const LETTERS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")];
const PAGE = 48;

function posterUrl(value: string | null): string | null {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("//")) return `https:${value}`;
  return `https://api.franime.fr/${value.replace(/^\/+/, "")}`;
}

async function postJson<T = Record<string, unknown>>(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as T & { error?: string };
  return { ok: response.ok, status: response.status, json };
}

async function uploadCatalogue(
  entries: unknown[],
  onProgress: (done: number, total: number) => void,
) {
  let batch: unknown[] = [];
  let size = 0;
  let done = 0;
  const flush = async () => {
    if (!batch.length) return;
    const res = await postJson<{ error?: string }>("/api/franime/import", { entries: batch });
    if (!res.ok) throw new Error(res.json.error ?? `Import refusé (${res.status})`);
    done += batch.length;
    onProgress(done, entries.length);
    batch = [];
    size = 0;
  };
  for (const entry of entries) {
    const length = JSON.stringify(entry).length;
    if (batch.length && (size + length > 400_000 || batch.length >= 50)) await flush();
    batch.push(entry);
    size += length;
  }
  await flush();
}

function pickLang(season: SeasonSummary | undefined, wanted: Lang): Lang {
  if (!season) return wanted;
  if (wanted === "vf" && season.vfCount === 0 && season.voCount > 0) return "vo";
  if (wanted === "vo" && season.voCount === 0 && season.vfCount > 0) return "vf";
  return wanted;
}

const LANG_NAME: Record<Lang, string> = { vf: "VF", vo: "VOSTFR" };

/* ------------------------------------------------------------------ */
/* component                                                           */
/* ------------------------------------------------------------------ */

export default function FranimeApp() {
  const [status, setStatus] = useState<Status | null>(null);
  const [cards, setCards] = useState<Card[]>([]);
  const [total, setTotal] = useState(0);
  const [fuzzy, setFuzzy] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [q, setQ] = useState("");
  const [letter, setLetter] = useState("");
  const [langFilter, setLangFilter] = useState<"" | Lang>("");

  const [details, setDetails] = useState<Details | null>(null);
  const [seasonIndex, setSeasonIndex] = useState(0);
  const [lang, setLang] = useState<Lang>("vf");
  const [now, setNow] = useState<Now | null>(null);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [findTitle, setFindTitle] = useState("shingeki no kyojin");
  const [findEp, setFindEp] = useState("67");

  const [loader, setLoader] = useState<{
    phase: "idle" | "running" | "done" | "error";
    message: string;
    done: number;
    total: number;
    hint?: string;
  }>({ phase: "idle", message: "", done: 0, total: 0 });

  const [showAccess, setShowAccess] = useState(false);
  const [cookieInput, setCookieInput] = useState("");
  const [uaInput, setUaInput] = useState("");
  const [baseInput, setBaseInput] = useState("");
  const [accessMsg, setAccessMsg] = useState<string | null>(null);

  const [attempts, setAttempts] = useState<{ url: string; ok: boolean; detail: string }[]>([]);
  const [manualBridge, setManualBridge] = useState<{
    payload: { animeId: number; seasonIndex: number; episodeIndex: number; lang: Lang };
    plan: PlanEntry[];
    lang: Lang;
  } | null>(null);
  const [manualPlayer, setManualPlayer] = useState<number>(0);
  const [manualText, setManualText] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [urlInput, setUrlInput] = useState("https://api-franime.vercel.app");

  const [history, setHistory] = useState<HistoryRow[]>([]);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<HTMLDivElement | null>(null);
  const requestId = useRef(0);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const season = details?.seasons[seasonIndex];

  /* ---------------------------- status ---------------------------- */

  const refreshStatus = useCallback(async (force = false) => {
    try {
      const response = await fetch(`/api/franime/status${force ? "?force=1" : ""}`, {
        cache: "no-store",
      });
      const json = (await response.json()) as Status & { ok: boolean };
      if (json.ok) setStatus(json);
      return json;
    } catch {
      return null;
    }
  }, []);

  const refreshHistory = useCallback(async () => {
    try {
      const response = await fetch("/api/history", { cache: "no-store" });
      const json = (await response.json()) as { history: HistoryRow[] };
      setHistory((json.history ?? []).filter((row) => row.animeSlug.startsWith("franime:")));
    } catch {
      /* non blocking */
    }
  }, []);

  /* ---------------------------- catalogue ---------------------------- */

  const loadList = useCallback(
    async (offset: number) => {
      const id = ++requestId.current;
      setListLoading(true);
      try {
        const params = new URLSearchParams({
          q,
          letter,
          lang: langFilter,
          offset: String(offset),
          limit: String(PAGE),
        });
        const response = await fetch(`/api/franime/search?${params}`, { cache: "no-store" });
        const json = (await response.json()) as {
          ok: boolean;
          items: Card[];
          total: number;
          fuzzy: boolean;
        };
        if (id !== requestId.current || !json.ok) return;
        setCards((previous) => (offset === 0 ? json.items : [...previous, ...json.items]));
        setTotal(json.total);
        setFuzzy(json.fuzzy);
      } finally {
        if (id === requestId.current) setListLoading(false);
      }
    },
    [q, letter, langFilter],
  );

  useEffect(() => {
    void refreshStatus();
    void refreshHistory();
  }, [refreshStatus, refreshHistory]);

  useEffect(() => {
    const timer = setTimeout(() => void loadList(0), q ? 280 : 0);
    return () => clearTimeout(timer);
  }, [loadList, q]);

  const finishLoad = useCallback(
    async (message: string, count: number) => {
      setLoader({ phase: "done", message, done: count, total: count });
      await refreshStatus(true);
      await loadList(0);
    },
    [refreshStatus, loadList],
  );

  const importData = useCallback(
    async (data: unknown) => {
      const list = Array.isArray(data)
        ? data
        : data && typeof data === "object"
          ? ((data as Record<string, unknown>).animes ??
            (data as Record<string, unknown>).data ??
            (data as Record<string, unknown>).items)
          : null;
      if (!Array.isArray(list) || !list.length) {
        setLoader({ phase: "error", message: "Le JSON ne contient pas de liste d'animes.", done: 0, total: 0 });
        return;
      }
      try {
        setLoader({ phase: "running", message: "Enregistrement dans PostgreSQL…", done: 0, total: list.length });
        await uploadCatalogue(list, (done, totalCount) =>
          setLoader({
            phase: "running",
            message: "Enregistrement dans PostgreSQL…",
            done,
            total: totalCount,
          }),
        );
        await finishLoad(`${fmt.format(list.length)} titres importés`, list.length);
      } catch (cause) {
        setLoader({ phase: "error", message: (cause as Error).message, done: 0, total: 0 });
      }
    },
    [finishLoad],
  );

  const loadFromServer = useCallback(async () => {
    setLoader({ phase: "running", message: "Téléchargement du catalogue par le serveur…", done: 0, total: 0 });
    const res = await postJson<{ imported?: number; total?: number; blocked?: boolean; error?: string }>(
      "/api/franime/sync",
      {},
    );
    if (res.ok) {
      await finishLoad(`${fmt.format(res.json.total ?? 0)} titres chargés par le serveur`, res.json.total ?? 0);
    } else {
      setLoader({
        phase: "error",
        message: res.json.error ?? "Échec de la synchronisation serveur",
        done: 0,
        total: 0,
        hint: res.json.blocked
          ? "L'IP de ce serveur est bloquée par Cloudflare : charge le catalogue depuis ton navigateur, ou importe un fichier JSON."
          : undefined,
      });
    }
  }, [finishLoad]);

  /* ---------- browser side: try every known catalogue URL, in order ---------- */

  const browserCandidates = useCallback(() => {
    const base = status?.api.base ?? "https://api.franime.fr";
    return [`${base}/api/animes/`, `${base}/api/animes`, "https://franime.fr/api/animes/"];
  }, [status]);

  const tryFetchCatalogue = useCallback(
    async (url: string): Promise<{ ok: true; data: unknown[] } | { ok: false; detail: string }> => {
      let response: Response;
      try {
        response = await fetch(url, { cache: "no-store", redirect: "follow" });
      } catch (cause) {
        return {
          ok: false,
          detail: `refusé par le navigateur (CORS ou réseau) — ${(cause as Error).message}`,
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          detail:
            response.status === 403
              ? "HTTP 403 — contrôle Cloudflare : ouvre l'URL dans un onglet, passe le contrôle, puis réessaie"
              : `HTTP ${response.status}`,
        };
      }
      const text = await response.text();
      if (/^\s*</.test(text)) return { ok: false, detail: "page HTML (contrôle Cloudflare) au lieu du JSON" };
      try {
        const parsed: unknown = JSON.parse(text);
        const list = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === "object"
            ? ((parsed as Record<string, unknown>).animes ??
              (parsed as Record<string, unknown>).data ??
              (parsed as Record<string, unknown>).items)
            : null;
        if (!Array.isArray(list)) return { ok: false, detail: "JSON sans liste d'animes" };
        return { ok: true, data: list };
      } catch {
        return { ok: false, detail: "JSON illisible dans la réponse" };
      }
    },
    [],
  );

  const probeBrowser = useCallback(async () => {
    setBusy("Test d'accès depuis ton navigateur…");
    const results: { url: string; ok: boolean; detail: string }[] = [];
    for (const url of browserCandidates()) {
      const res = await tryFetchCatalogue(url);
      results.push({
        url,
        ok: res.ok,
        detail: res.ok ? `${fmt.format(res.data.length)} titres lisibles` : res.detail,
      });
      setAttempts([...results]);
      if (res.ok) break;
    }
    setBusy(null);
  }, [browserCandidates, tryFetchCatalogue]);

  const loadFromBrowser = useCallback(async () => {
    setAttempts([]);
    setLoader({
      phase: "running",
      message: "Téléchargement du catalogue depuis ton navigateur (≈ 11 Mo)…",
      done: 0,
      total: 0,
    });
    const results: { url: string; ok: boolean; detail: string }[] = [];
    for (const url of browserCandidates()) {
      const res = await tryFetchCatalogue(url);
      results.push({ url, ok: res.ok, detail: res.ok ? `${fmt.format(res.data.length)} titres` : res.detail });
      setAttempts([...results]);
      if (res.ok) {
        await importData(res.data);
        return;
      }
    }
    setLoader({
      phase: "error",
      message: "Aucune URL de catalogue n'a répondu depuis ton navigateur.",
      done: 0,
      total: 0,
      hint: "Si toutes les lignes ci-dessous disent « refusé par le navigateur », c'est une restriction CORS : ouvre l'URL dans un onglet, fais Ctrl+S pour enregistrer la page en fichier .json, puis importe ce fichier.",
    });
  }, [browserCandidates, tryFetchCatalogue, importData]);

  /* ---------- paste / file import ---------- */

  const importText = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text) {
        setLoader({ phase: "error", message: "Rien à importer : le champ est vide.", done: 0, total: 0 });
        return;
      }
      if (/^\s*</.test(text)) {
        setLoader({
          phase: "error",
          message: "Ce n'est pas du JSON : c'est une page HTML.",
          done: 0,
          total: 0,
          hint: "Tu as probablement enregistré la page de contrôle Cloudflare. Ouvre l'URL, passe le contrôle, puis réessaie l'enregistrement.",
        });
        return;
      }
      try {
        await importData(JSON.parse(text));
      } catch (cause) {
        setLoader({ phase: "error", message: `JSON illisible : ${(cause as Error).message}`, done: 0, total: 0 });
      }
    },
    [importData],
  );

  const onFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      setLoader({ phase: "running", message: `Lecture de ${file.name}…`, done: 0, total: 0 });
      try {
        await importText(await file.text());
      } catch (cause) {
        setLoader({ phase: "error", message: `Fichier illisible : ${(cause as Error).message}`, done: 0, total: 0 });
      }
    },
    [importText],
  );

  const loadFromUrl = useCallback(
    async (url: string) => {
      const trimmed = url.trim();
      if (!trimmed) return;
      setLoader({ phase: "running", message: `Le serveur télécharge le catalogue depuis ${trimmed}…`, done: 0, total: 0 });
      try {
        const res = await postJson<{ imported?: number; total?: number; error?: string }>(
          "/api/franime/import",
          { url: trimmed },
        );
        if (res.ok) {
          await finishLoad(
            `${fmt.format(res.json.total ?? 0)} titres importés depuis l'URL`,
            res.json.total ?? 0,
          );
        } else {
          setLoader({
            phase: "error",
            message: res.json.error ?? `Erreur ${res.status}`,
            done: 0,
            total: 0,
          });
        }
      } catch (cause) {
        setLoader({ phase: "error", message: (cause as Error).message, done: 0, total: 0 });
      }
    },
    [finishLoad],
  );

  // first visit with an empty catalogue: try the server straight away when allowed
  const autoTried = useRef(false);
  useEffect(() => {
    if (!status || autoTried.current) return;
    if (status.catalogue.titles === 0 && status.api.state === "ok") {
      autoTried.current = true;
      void loadFromServer();
    }
  }, [status, loadFromServer]);

  /* ---------------------------- playback ---------------------------- */

  const resolveWithBridge = useCallback(
    async (payload: { animeId: number; seasonIndex: number; episodeIndex: number; lang: Lang }) => {
      const first = await postJson<{
        stream?: Stream;
        blocked?: boolean;
        plan?: PlanEntry[];
        base?: string;
        lang?: Lang;
        error?: string;
      }>("/api/franime/resolve", payload);
      if (first.ok && first.json.stream) return first.json.stream;
      if (!first.json.blocked || !first.json.plan?.length) {
        throw new Error(first.json.error ?? `Erreur ${first.status}`);
      }

      const base = first.json.base ?? "https://api.franime.fr";
      let lastError = first.json.error ?? "";
      for (const entry of first.json.plan.slice(0, 4)) {
        setBusy(`Contournement via le relais du serveur (${entry.name})…`);
        let text: string | null = null;
        const targetUrl = `https://api.franime.fr${entry.path}`;
        // api.franime.fr renvoie `access-control-allow-origin: https://franime.fr` :
        // un fetch direct depuis le navigateur est toujours bloqué par le CORS,
        // même avec un cookie cf_clearance valide. On passe donc par une URL
        // same-origin (/api/proxy) qui renvoie ACAO: * et utilise le cookie
        // enregistré côté serveur.
        const candidates = [
          `/api/proxy?url=${encodeURIComponent(targetUrl)}`,
          ...(base !== "https://api.franime.fr"
            ? [
                `${base}/api/proxy?url=${encodeURIComponent(targetUrl)}`,
                `${base}/proxy?url=${encodeURIComponent(targetUrl)}`,
              ]
            : []),
        ];
        for (const candidate of candidates) {
          try {
            const response = await fetch(candidate, { cache: "no-store" });
            const body = await response.text();
            if (!response.ok) {
              let detail = `HTTP ${response.status}`;
              try {
                const parsed = JSON.parse(body) as { error?: string };
                if (parsed.error) detail = parsed.error;
              } catch {
                /* HTML Cloudflare */
              }
              throw new Error(detail);
            }
            text = body;
            break;
          } catch (cause) {
            lastError = `${candidate} → ${(cause as Error).message}`;
          }
        }
        if (text === null) {
          continue;
        }
        setBusy(`Décodage du lecteur ${entry.name}…`);
        const next = await postJson<{ stream?: Stream; error?: string }>("/api/franime/resolve", {
          ...payload,
          lang: first.json.lang ?? payload.lang,
          apiResponses: { [String(entry.player)]: text },
        });
        if (next.ok && next.json.stream) return next.json.stream;
        lastError = next.json.error ?? lastError;
      }
      setManualBridge({
        payload,
        plan: first.json.plan,
        lang: first.json.lang ?? payload.lang,
      });
      setManualPlayer(first.json.plan[0]?.player ?? 0);
      throw new Error(
        `${lastError}. Mode manuel disponible ci-dessous : ouvre un lien dans un onglet et colle la réponse.`,
      );
    },
    [],
  );

  const showStream = useCallback(
    (anime: Details, sIndex: number, eIndex: number, stream: Stream) => {
      const target = anime.seasons[sIndex];
      if (!target) return;
      setNow({
        stream,
        title: anime.title,
        seasonTitle: target.title,
        globalNumber: target.globalOffset + eIndex + 1,
        poster: posterUrl(anime.poster),
      });
      void refreshHistory();
      setTimeout(() => playerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    },
    [refreshHistory],
  );

  const play = useCallback(
    async (anime: Details, sIndex: number, eIndex: number, wanted: Lang) => {
      const target = anime.seasons[sIndex];
      if (!target) return;
      setError(null);
      setManualBridge(null);
      setBusy("Résolution de la source…");
      try {
        const stream = await resolveWithBridge({
          animeId: anime.id,
          seasonIndex: sIndex,
          episodeIndex: eIndex,
          lang: wanted,
        });
        showStream(anime, sIndex, eIndex, stream);
      } catch (cause) {
        setError((cause as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [resolveWithBridge, showStream],
  );

  const submitManualBridge = useCallback(async () => {
    if (!manualBridge || !manualText.trim() || !details) return;
    setError(null);
    setBusy("Décodage de la réponse collée…");
    try {
      const res = await postJson<{ stream?: Stream; error?: string }>("/api/franime/resolve", {
        ...manualBridge.payload,
        lang: manualBridge.lang,
        apiResponses: { [String(manualPlayer)]: manualText.trim() },
      });
      if (!res.ok || !res.json.stream) {
        throw new Error(res.json.error ?? `Erreur ${res.status}`);
      }
      showStream(
        details,
        manualBridge.payload.seasonIndex,
        manualBridge.payload.episodeIndex,
        res.json.stream,
      );
      setManualBridge(null);
      setManualText("");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(null);
    }
  }, [manualBridge, manualText, manualPlayer, details, showStream]);

  const openAnime = useCallback(
    async (id: number, options?: { season?: number; episode?: number; autoplay?: boolean }) => {
      setError(null);
      setBusy("Chargement de la fiche…");
      try {
        const response = await fetch(`/api/franime/anime?id=${id}`, { cache: "no-store" });
        const json = (await response.json()) as { ok: boolean; anime?: Details; error?: string };
        if (!json.ok || !json.anime) throw new Error(json.error ?? "Fiche introuvable");
        const anime = json.anime;
        const sIndex = options?.season ?? 0;
        setDetails(anime);
        setSeasonIndex(sIndex);
        setLang((current) => pickLang(anime.seasons[sIndex], current));
        setBusy(null);
        if (options?.autoplay && options.episode !== undefined) {
          await play(anime, sIndex, options.episode, pickLang(anime.seasons[sIndex], lang));
        } else {
          setTimeout(() => panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
        }
      } catch (cause) {
        setError((cause as Error).message);
        setBusy(null);
      }
    },
    [play, lang],
  );

  const runFind = useCallback(
    async (title: string, episode: number) => {
      setError(null);
      setBusy("Recherche dans le catalogue FRAnime…");
      try {
        const response = await fetch(
          `/api/franime/find?q=${encodeURIComponent(title)}&ep=${episode}`,
          { cache: "no-store" },
        );
        const json = (await response.json()) as {
          ok: boolean;
          anime?: Details;
          seasonIndex?: number;
          episodeIndex?: number;
          error?: string;
        };
        if (!json.ok || !json.anime) throw new Error(json.error ?? "Épisode introuvable");
        const anime = json.anime;
        const sIndex = json.seasonIndex ?? 0;
        setDetails(anime);
        setSeasonIndex(sIndex);
        const chosen = pickLang(anime.seasons[sIndex], lang);
        setLang(chosen);
        await play(anime, sIndex, json.episodeIndex ?? 0, chosen);
      } catch (cause) {
        setError((cause as Error).message);
        setBusy(null);
      }
    },
    [play, lang],
  );

  const neighbours = useMemo(() => {
    if (!details || !now || now.stream.animeId !== details.id) return null;
    const { seasonIndex: s, episodeIndex: e } = now.stream;
    const currentSeason = details.seasons[s];
    if (!currentSeason) return null;
    const prev =
      e > 0
        ? { s, e: e - 1 }
        : s > 0 && details.seasons[s - 1]?.episodeCount
          ? { s: s - 1, e: details.seasons[s - 1].episodeCount - 1 }
          : null;
    const next =
      e + 1 < currentSeason.episodeCount
        ? { s, e: e + 1 }
        : details.seasons[s + 1]?.episodeCount
          ? { s: s + 1, e: 0 }
          : null;
    return { prev, next };
  }, [details, now]);

  /* ---------------------------- access settings ---------------------------- */

  const saveAccess = useCallback(async () => {
    setAccessMsg("Enregistrement…");
    const body: Record<string, string | null> = {};
    if (cookieInput.trim()) body.cfClearance = cookieInput.trim();
    if (uaInput.trim()) body.userAgent = uaInput.trim();
    if (baseInput.trim()) body.apiBase = baseInput.trim();
    const res = await postJson<{ api?: { state: string; message: string }; error?: string }>(
      "/api/franime/settings",
      body,
    );
    if (res.ok && res.json.api) {
      setAccessMsg(`${res.json.api.state === "ok" ? "✓" : "•"} ${res.json.api.message}`);
      setCookieInput("");
      await refreshStatus(true);
    } else {
      setAccessMsg(res.json.error ?? "Échec de l'enregistrement");
    }
  }, [cookieInput, uaInput, baseInput, refreshStatus]);

  const clearAccess = useCallback(async () => {
    await postJson("/api/franime/settings", { cfClearance: null, userAgent: null, apiBase: null });
    setAccessMsg("Réglages d'accès effacés.");
    await refreshStatus(true);
  }, [refreshStatus]);

  /* ---------------------------- render ---------------------------- */

  const catalogueEmpty = status !== null && status.catalogue.titles === 0;
  const apiState = status?.api.state;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-24 pt-6 sm:px-6">
      {/* status bar */}
      <div className="mb-6 flex flex-wrap items-center gap-2 text-xs">
        {status ? (
          <>
            <span className="rounded-full border border-violet-400/30 bg-violet-500/10 px-3 py-1 font-medium text-violet-200">
              {fmt.format(status.catalogue.titles)} titres · {fmt.format(status.catalogue.episodes)} épisodes
              {status.catalogue.vf ? ` · ${fmt.format(status.catalogue.vf)} avec VF` : ""}
            </span>
            <span
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 font-medium ${
                apiState === "ok"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : apiState === "blocked"
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
                    : apiState === "mirror"
                      ? "border-cyan-500/30 bg-cyan-500/10 text-cyan-200"
                      : "border-red-500/30 bg-red-500/10 text-red-200"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  apiState === "ok"
                    ? "bg-emerald-400"
                    : apiState === "blocked"
                      ? "bg-amber-400"
                      : apiState === "mirror"
                        ? "bg-cyan-400"
                        : "bg-red-400"
                }`}
              />
              {apiState === "ok"
                ? "API FRAnime accessible depuis le serveur"
                : apiState === "blocked"
                  ? "Serveur bloqué par Cloudflare → mode navigateur"
                  : apiState === "mirror"
                    ? "Miroir catalogue détecté → proxy lecture manquant"
                    : "API FRAnime injoignable"}
            </span>
          </>
        ) : (
          <span className="text-slate-500">Vérification de l&apos;accès à FRAnime…</span>
        )}
        <button
          type="button"
          onClick={() => setShowAccess((value) => !value)}
          className="rounded-full bg-white/5 px-3 py-1 font-medium text-slate-300 hover:bg-white/10"
        >
          ⚙ Accès FRAnime
        </button>
        {status && status.catalogue.titles > 0 ? (
          <button
            type="button"
            onClick={() => (apiState === "ok" ? void loadFromServer() : void loadFromBrowser())}
            className="rounded-full bg-white/5 px-3 py-1 font-medium text-slate-300 hover:bg-white/10"
          >
            ↻ Mettre à jour le catalogue
          </button>
        ) : null}
      </div>

      {showAccess ? (
        <section className="mb-6 rounded-2xl border border-white/10 bg-slate-900/70 p-5">
          <h2 className="text-sm font-semibold text-white">Accès à api.franime.fr</h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Cloudflare protège l&apos;API. Si l&apos;IP du serveur est bannie, colle ici le cookie{" "}
            <code className="rounded bg-white/10 px-1">cf_clearance</code> et le User-Agent de ton navigateur (ouvre franime.fr, puis
            outils développeur → Application → Cookies), ou indique l&apos;URL d&apos;un relais que tu contrôles. Les valeurs sont stockées
            côté serveur et ne sont jamais renvoyées.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <label className="text-xs text-slate-400">
              cf_clearance {status?.api.hasCookie ? <span className="text-emerald-400">(défini)</span> : null}
              <input
                type="password"
                value={cookieInput}
                onChange={(event) => setCookieInput(event.target.value)}
                placeholder="valeur du cookie"
                className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-violet-400/60"
              />
            </label>
            <label className="text-xs text-slate-400">
              User-Agent (identique au navigateur)
              <input
                value={uaInput}
                onChange={(event) => setUaInput(event.target.value)}
                placeholder="Mozilla/5.0 …"
                className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-violet-400/60"
              />
            </label>
            <label className="text-xs text-slate-400">
              URL de base / relais Vercel {status?.api.customBase ? <span className="text-emerald-400">(personnalisée)</span> : null}
              <input
                value={baseInput}
                onChange={(event) => setBaseInput(event.target.value)}
                placeholder="https://mon-relais.vercel.app"
                className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-violet-400/60"
              />
            </label>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void saveAccess()}
              className="rounded-lg bg-violet-500 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-400"
            >
              Enregistrer et tester
            </button>
            <button
              type="button"
              onClick={() => void clearAccess()}
              className="rounded-lg bg-white/5 px-4 py-2 text-sm text-slate-300 hover:bg-white/10"
            >
              Tout effacer
            </button>
            {accessMsg ? <span className="text-xs text-slate-300">{accessMsg}</span> : null}
          </div>
          {status ? <p className="mt-3 text-[11px] text-slate-500">{status.api.message}</p> : null}
        </section>
      ) : null}

      {/* catalogue loader */}
      {catalogueEmpty || loader.phase !== "idle" ? (
        <section
          onDragOver={(event) => {
            event.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragOver(false);
            void onFile(event.dataTransfer.files?.[0]);
          }}
          className={`mb-8 overflow-hidden rounded-3xl border p-6 transition ${
            dragOver
              ? "border-violet-400 bg-violet-500/20"
              : "border-violet-400/25 bg-gradient-to-br from-violet-500/10 via-slate-900 to-slate-900"
          }`}
        >
          <p className="text-xs font-semibold uppercase tracking-widest text-violet-300">Catalogue FRAnime</p>
          <h2 className="mt-2 text-xl font-bold text-white">
            {catalogueEmpty ? "Charge le catalogue complet pour tout parcourir" : "Mise à jour du catalogue"}
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-300">
            Les ~11 Mo de <code className="rounded bg-white/10 px-1">/api/animes</code> sont copiés dans PostgreSQL : ensuite la
            recherche, l&apos;ordre alphabétique et les fiches saisons/épisodes fonctionnent sans rappeler FRAnime. Tu peux aussi
            glisser-déposer le fichier ici.
          </p>

          <div className="mt-5 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={loader.phase === "running"}
              onClick={() => void loadFromBrowser()}
              className="rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-400 disabled:opacity-50"
            >
              ① Depuis mon navigateur
            </button>
            <button
              type="button"
              disabled={loader.phase === "running" || Boolean(busy)}
              onClick={() => void probeBrowser()}
              className="rounded-xl bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/20 disabled:opacity-50"
            >
              Tester l&apos;accès
            </button>
            <button
              type="button"
              disabled={loader.phase === "running"}
              onClick={() => void loadFromServer()}
              className="rounded-xl bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/20 disabled:opacity-50"
            >
              ② Depuis le serveur
            </button>
            <button
              type="button"
              disabled={loader.phase === "running"}
              onClick={() => fileRef.current?.click()}
              className="rounded-xl bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/20 disabled:opacity-50"
            >
              ③ Fichier JSON (ou glisser-déposer)
            </button>
            <button
              type="button"
              onClick={() => setPasteOpen((value) => !value)}
              className="rounded-xl bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/20"
            >
              ④ Coller le JSON
            </button>
            <a
              href={`${status?.api.base ?? "https://api.franime.fr"}/api/animes/`}
              target="_blank"
              rel="noreferrer"
              className="rounded-xl px-4 py-2.5 text-sm text-violet-300 underline decoration-violet-400/40 hover:text-violet-200"
            >
              ouvrir api/animes/ ↗
            </a>
          </div>

          {/* URL import */}
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <label className="min-w-[280px] flex-1 text-xs text-slate-400">
              ⑤ Depuis une URL (ex. ton miroir Vercel)
              <input
                value={urlInput}
                onChange={(event) => setUrlInput(event.target.value)}
                placeholder="https://api-franime.vercel.app"
                className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-violet-400/60"
              />
            </label>
            <button
              type="button"
              disabled={loader.phase === "running" || !urlInput.trim()}
              onClick={() => void loadFromUrl(urlInput)}
              className="rounded-lg bg-amber-400 px-5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
            >
              Charger depuis cette URL ▸
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json,application/x-ndjson"
              className="hidden"
              onChange={(event) => {
                void onFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </div>

          {attempts.length ? (
            <ul className="mt-4 space-y-1.5 rounded-xl border border-white/10 bg-slate-950/50 p-3">
              {attempts.map((attempt) => (
                <li key={attempt.url} className="flex flex-wrap items-baseline gap-2 text-xs">
                  <span className={attempt.ok ? "font-bold text-emerald-400" : "font-bold text-red-400"}>
                    {attempt.ok ? "✓" : "✕"}
                  </span>
                  <code className="text-slate-400">{attempt.url}</code>
                  <span className={attempt.ok ? "text-emerald-300" : "text-slate-500"}>{attempt.detail}</span>
                </li>
              ))}
            </ul>
          ) : null}

          {pasteOpen ? (
            <div className="mt-4">
              <p className="text-xs text-slate-400">
                Ouvre <code className="rounded bg-white/10 px-1">api.franime.fr/api/animes/</code> dans un onglet, fais
                <strong> Ctrl+S</strong> (ou Cmd+S) pour enregistrer la page, puis ouvre le fichier dans un éditeur et colle son
                contenu ici — ou colle directement la réponse si tu l&apos;as dans la console.
              </p>
              <textarea
                value={pasteText}
                onChange={(event) => setPasteText(event.target.value)}
                rows={5}
                placeholder='[{"id":1,"titleO":"…","titles":{…},"affiche":"…","saisons":[…]}]'
                className="mt-2 w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 outline-none focus:border-violet-400/60"
              />
              <button
                type="button"
                disabled={loader.phase === "running" || !pasteText.trim()}
                onClick={() => void importText(pasteText)}
                className="mt-2 rounded-lg bg-violet-500 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-400 disabled:opacity-50"
              >
                Importer le contenu collé
              </button>
            </div>
          ) : null}

          {loader.phase !== "idle" ? (
            <div className="mt-5">
              <p
                className={`text-sm ${
                  loader.phase === "error" ? "text-red-300" : loader.phase === "done" ? "text-emerald-300" : "text-slate-200"
                }`}
              >
                {loader.message}
              </p>
              {loader.phase === "running" && loader.total > 0 ? (
                <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-violet-400 transition-all"
                    style={{ width: `${Math.round((loader.done / loader.total) * 100)}%` }}
                  />
                </div>
              ) : null}
              {loader.phase === "running" && loader.total > 0 ? (
                <p className="mt-1 text-xs text-slate-500">
                  {fmt.format(loader.done)} / {fmt.format(loader.total)}
                </p>
              ) : null}
              {loader.hint ? <p className="mt-2 text-xs text-amber-200">{loader.hint}</p> : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* quick find */}
      <section className="mb-6 rounded-2xl border border-white/10 bg-slate-900/60 p-5">
        <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">Trouver un épisode précis</p>
        <form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const episode = Number.parseInt(findEp, 10);
            if (findTitle.trim() && episode > 0) void runFind(findTitle.trim(), episode);
          }}
        >
          <label className="min-w-[220px] flex-1 text-xs text-slate-400">
            Titre
            <input
              value={findTitle}
              onChange={(event) => setFindTitle(event.target.value)}
              className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-violet-400/60"
            />
          </label>
          <label className="w-28 text-xs text-slate-400">
            Épisode n°
            <input
              value={findEp}
              onChange={(event) => setFindEp(event.target.value.replace(/\D/g, ""))}
              inputMode="numeric"
              className="mt-1 w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-violet-400/60"
            />
          </label>
          <div className="flex rounded-lg bg-white/5 p-0.5 text-xs">
            {(["vf", "vo"] as Lang[]).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setLang(code)}
                className={`rounded-md px-3 py-1.5 font-semibold ${
                  lang === code ? "bg-white text-slate-950" : "text-slate-300 hover:bg-white/10"
                }`}
              >
                {LANG_NAME[code]}
              </button>
            ))}
          </div>
          <button
            type="submit"
            disabled={Boolean(busy) || catalogueEmpty}
            className="rounded-lg bg-amber-400 px-5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
          >
            Lancer ▸
          </button>
        </form>
        <p className="mt-2 text-[11px] text-slate-500">
          Numérotation globale : les saisons sont mises bout à bout dans l&apos;ordre du catalogue FRAnime.
        </p>
      </section>

      {busy ? (
        <div className="mb-6 flex items-center gap-3 rounded-xl border border-violet-400/30 bg-violet-500/10 px-4 py-3 text-sm text-violet-100">
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-violet-300 border-t-transparent" />
          {busy}
        </div>
      ) : null}

      {error ? (
        <div className="mb-6 rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm leading-relaxed text-red-200">
          {error}
        </div>
      ) : null}

      {/* mode manuel : le navigateur passe Cloudflare en navigation directe (pas de CORS) */}
      {manualBridge ? (
        <section className="mb-6 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-5">
          <h2 className="text-sm font-semibold text-amber-100">
            Mode navigateur manuel (Vercel sans relais 24/7)
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Ouvre un des liens ci-dessous <strong>dans un nouvel onglet</strong> : en navigation directe,
            ton navigateur envoie automatiquement <code className="rounded bg-white/10 px-1">cf_clearance</code>
            et le CORS ne s&apos;applique pas. Passe le contrôle Cloudflare si demandé, copie tout le texte
            affiché (la réponse contenant <code className="rounded bg-white/10 px-1">watch2</code>) et colle-le ici.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {manualBridge.plan.slice(0, 6).map((entry) => (
              <button
                key={entry.player}
                type="button"
                onClick={() => {
                  setManualPlayer(entry.player);
                  window.open(`https://api.franime.fr${entry.path}`, "_blank", "noopener,noreferrer");
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  manualPlayer === entry.player
                    ? "bg-amber-400 text-slate-950"
                    : "bg-white/10 text-slate-200 hover:bg-white/20"
                }`}
              >
                Ouvrir {entry.name} #{entry.player} ↗
              </button>
            ))}
          </div>
          <textarea
            value={manualText}
            onChange={(event) => setManualText(event.target.value)}
            rows={4}
            placeholder='Colle ici la réponse de l&#39;onglet (ex. {"url":"https://...watch2?..."})'
            className="mt-3 w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 outline-none focus:border-amber-400/60"
          />
          <button
            type="button"
            disabled={Boolean(busy) || !manualText.trim()}
            onClick={() => void submitManualBridge()}
            className="mt-2 rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
          >
            Décoder et lire ▸
          </button>
        </section>
      ) : null}

      {/* player */}
      {now ? (
        <section ref={playerRef} className="mb-10 grid scroll-mt-4 gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div>
            <HlsPlayer src={now.stream.streamUrl} poster={now.poster} embedUrl={now.stream.providerUrl} />
            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                disabled={!neighbours?.prev || Boolean(busy)}
                onClick={() => neighbours?.prev && details && void play(details, neighbours.prev.s, neighbours.prev.e, lang)}
                className="rounded-lg bg-white/10 px-3 py-1.5 font-semibold text-slate-200 hover:bg-white/20 disabled:opacity-30"
              >
                ◂ Précédent
              </button>
              <button
                type="button"
                disabled={!neighbours?.next || Boolean(busy)}
                onClick={() => neighbours?.next && details && void play(details, neighbours.next.s, neighbours.next.e, lang)}
                className="rounded-lg bg-violet-500 px-3 py-1.5 font-semibold text-white hover:bg-violet-400 disabled:opacity-30"
              >
                Suivant ▸
              </button>
              <span className="rounded-full bg-white/10 px-2.5 py-1 text-slate-300">lecteur {now.stream.player}</span>
              <span className="rounded-full bg-white/10 px-2.5 py-1 text-slate-300">{LANG_NAME[now.stream.lang]}</span>
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-emerald-300">
                {now.stream.fromCache ? "cache PostgreSQL" : "résolu à l'instant"}
              </span>
              {now.stream.fellBack ? (
                <span className="rounded-full bg-amber-500/15 px-2.5 py-1 text-amber-200">
                  {LANG_NAME[now.stream.requestedLang]} indisponible → {LANG_NAME[now.stream.lang]}
                </span>
              ) : null}
            </div>
          </div>
          <aside className="rounded-2xl border border-white/10 bg-slate-900/70 p-5">
            <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">En lecture</p>
            <h3 className="mt-1 text-lg font-bold text-white">{now.title}</h3>
            <p className="mt-2 text-sm text-slate-300">
              {now.seasonTitle} · épisode {now.stream.episodeIndex + 1}
            </p>
            <p className="text-xs text-slate-500">numérotation globale : n°{now.globalNumber}</p>
            <dl className="mt-4 space-y-2 text-xs text-slate-400">
              <div className="flex justify-between gap-3">
                <dt>Format</dt>
                <dd className="font-mono text-slate-300">{now.stream.kind === "hls" ? "HLS (m3u8)" : "MP4"}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Titre FRAnime</dt>
                <dd className="font-mono text-slate-300">#{now.stream.animeId}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Indices (0-based)</dt>
                <dd className="font-mono text-slate-300">
                  s{now.stream.seasonIndex} · e{now.stream.episodeIndex}
                </dd>
              </div>
            </dl>
          </aside>
        </section>
      ) : null}

      {/* anime panel */}
      {details ? (
        <section ref={panelRef} className="mb-10 scroll-mt-4 overflow-hidden rounded-3xl border border-white/10 bg-slate-900/60">
          <div className="flex flex-col gap-5 p-6 sm:flex-row">
            {posterUrl(details.poster) ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={posterUrl(details.poster) ?? ""}
                alt=""
                referrerPolicy="no-referrer"
                className="h-60 w-40 flex-none rounded-2xl object-cover"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-xl font-bold text-white sm:text-2xl">{details.title}</h2>
                <button
                  type="button"
                  onClick={() => setDetails(null)}
                  className="rounded-lg bg-white/5 px-2.5 py-1 text-xs text-slate-400 hover:bg-white/10"
                >
                  fermer ✕
                </button>
              </div>
              {details.titleO && details.titleO !== details.title ? (
                <p className="text-sm text-slate-500">{details.titleO}</p>
              ) : null}
              <p className="mt-2 text-xs text-slate-400">
                {details.seasons.length} saison(s) · {fmt.format(details.totalEpisodes)} épisode(s) · FRAnime #{details.id}
              </p>
              {details.genres.length ? (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {details.genres.slice(0, 8).map((genre) => (
                    <span key={genre} className="rounded-full bg-white/5 px-2.5 py-0.5 text-[11px] text-slate-300">
                      {genre}
                    </span>
                  ))}
                </div>
              ) : null}
              {details.synopsis ? (
                <p className="mt-3 line-clamp-5 text-sm leading-relaxed text-slate-400">{details.synopsis}</p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap gap-2 border-t border-white/10 px-6 py-4">
            {details.seasons.map((item) => (
              <button
                key={item.index}
                type="button"
                onClick={() => {
                  setSeasonIndex(item.index);
                  setLang((current) => pickLang(item, current));
                }}
                className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${
                  seasonIndex === item.index ? "bg-violet-500 text-white" : "bg-white/5 text-slate-300 hover:bg-white/15"
                }`}
              >
                {item.title}
                <span className={`ml-2 text-xs ${seasonIndex === item.index ? "text-violet-100" : "text-slate-500"}`}>
                  {item.episodeCount ? `${item.globalOffset + 1}–${item.globalOffset + item.episodeCount}` : "vide"}
                </span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-white/10 px-6 py-3">
            <span className="text-xs uppercase tracking-widest text-slate-500">Langue</span>
            {(["vf", "vo"] as Lang[]).map((code) => {
              const count = code === "vf" ? season?.vfCount : season?.voCount;
              return (
                <button
                  key={code}
                  type="button"
                  disabled={!count}
                  onClick={() => setLang(code)}
                  className={`rounded-lg px-3 py-1 text-xs font-semibold transition disabled:opacity-30 ${
                    lang === code ? "bg-white text-slate-950" : "bg-white/5 text-slate-300 hover:bg-white/15"
                  }`}
                >
                  {LANG_NAME[code]} <span className="font-normal opacity-60">{count ?? 0}</span>
                </button>
              );
            })}
          </div>

          <div className="border-t border-white/10 px-6 py-5">
            <h3 className="mb-3 text-sm font-semibold uppercase tracking-widest text-slate-500">Épisodes</h3>
            {season && season.episodes.length ? (
              <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8">
                {season.episodes.map((episode) => {
                  const players = lang === "vf" ? episode.vf : episode.vo;
                  const other = lang === "vf" ? episode.vo : episode.vf;
                  const available = players.length > 0;
                  const active =
                    now?.stream.animeId === details.id &&
                    now.stream.seasonIndex === season.index &&
                    now.stream.episodeIndex === episode.index;
                  return (
                    <button
                      key={episode.index}
                      type="button"
                      disabled={Boolean(busy) || (!available && other.length === 0)}
                      title={episode.title ?? `Épisode ${episode.index + 1}`}
                      onClick={() => void play(details, season.index, episode.index, lang)}
                      className={`rounded-xl border px-2 py-3 text-center transition disabled:opacity-30 ${
                        active
                          ? "border-amber-400 bg-amber-400/20"
                          : available
                            ? "border-white/10 bg-white/5 hover:border-violet-400/60 hover:bg-violet-400/10"
                            : "border-dashed border-white/10 bg-transparent hover:border-white/30"
                      }`}
                    >
                      <span className="block text-base font-bold text-white">{episode.index + 1}</span>
                      <span className="block text-[10px] text-slate-500">
                        n°{season.globalOffset + episode.index + 1}
                        {!available && other.length ? ` · ${LANG_NAME[lang === "vf" ? "vo" : "vf"]}` : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-slate-500">Aucun épisode référencé pour cette saison.</p>
            )}
          </div>
        </section>
      ) : null}

      {/* catalogue browser */}
      <section>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="relative min-w-[240px] flex-1">
            <input
              value={q}
              onChange={(event) => {
                setQ(event.target.value);
                setLetter("");
              }}
              placeholder="Rechercher dans tout le catalogue (ex. La douce agonie d'Adam)…"
              className="w-full rounded-xl border border-white/10 bg-slate-900/80 px-4 py-3 text-white outline-none placeholder:text-slate-500 focus:border-violet-400/60 focus:ring-2 focus:ring-violet-400/20"
            />
          </div>
          <div className="flex rounded-xl bg-white/5 p-1 text-xs">
            {([
              ["", "Tout"],
              ["vf", "VF"],
              ["vo", "VOSTFR"],
            ] as const).map(([code, label]) => (
              <button
                key={code}
                type="button"
                onClick={() => setLangFilter(code)}
                className={`rounded-lg px-3 py-2 font-semibold ${
                  langFilter === code ? "bg-white text-slate-950" : "text-slate-300 hover:bg-white/10"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="mb-4 flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => setLetter("")}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
              letter === "" ? "bg-violet-500 text-white" : "bg-white/5 text-slate-300 hover:bg-white/15"
            }`}
          >
            A–Z
          </button>
          {LETTERS.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => {
                setLetter(item);
                setQ("");
              }}
              className={`w-7 rounded-md py-1 text-xs font-semibold ${
                letter === item ? "bg-violet-500 text-white" : "bg-white/5 text-slate-300 hover:bg-white/15"
              }`}
            >
              {item}
            </button>
          ))}
        </div>

        <p className="mb-4 text-xs text-slate-500">
          {listLoading && cards.length === 0
            ? "Chargement…"
            : `${fmt.format(total)} titre(s)${q ? ` pour « ${q} »` : letter ? ` en « ${letter} »` : " dans le catalogue"}`}
          {fuzzy ? " — correspondances approchantes" : ""}
        </p>

        {cards.length ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
            {cards.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={() => void openAnime(card.id)}
                className="group text-left"
              >
                <div className="relative aspect-[2/3] overflow-hidden rounded-xl border border-white/10 bg-gradient-to-br from-violet-900/40 to-slate-900">
                  <span className="absolute inset-0 grid place-items-center text-4xl font-black text-white/10">
                    {card.title.slice(0, 1).toUpperCase()}
                  </span>
                  {posterUrl(card.poster) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={posterUrl(card.poster) ?? ""}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={(event) => {
                        event.currentTarget.style.display = "none";
                      }}
                      className="absolute inset-0 h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                  ) : null}
                  <div className="absolute inset-x-0 bottom-0 flex gap-1 bg-gradient-to-t from-black/80 to-transparent p-2">
                    {card.hasVf ? (
                      <span className="rounded bg-violet-500 px-1.5 py-0.5 text-[10px] font-bold text-white">VF</span>
                    ) : null}
                    {card.hasVo ? (
                      <span className="rounded bg-white/90 px-1.5 py-0.5 text-[10px] font-bold text-slate-900">VOSTFR</span>
                    ) : null}
                  </div>
                </div>
                <p className="mt-2 line-clamp-2 text-sm font-semibold leading-snug text-slate-100 group-hover:text-violet-300">
                  {card.title}
                </p>
                <p className="text-[11px] text-slate-500">
                  {card.seasonCount} saison(s) · {fmt.format(card.episodeCount)} ép.
                </p>
              </button>
            ))}
          </div>
        ) : !listLoading ? (
          <div className="rounded-2xl border border-dashed border-white/10 px-6 py-12 text-center text-sm text-slate-500">
            {catalogueEmpty
              ? "Le catalogue est vide : charge-le avec l'une des trois méthodes ci-dessus."
              : "Aucun titre ne correspond à ces critères."}
          </div>
        ) : null}

        {cards.length < total ? (
          <div className="mt-6 text-center">
            <button
              type="button"
              disabled={listLoading}
              onClick={() => void loadList(cards.length)}
              className="rounded-xl bg-white/10 px-6 py-2.5 text-sm font-semibold text-white hover:bg-white/20 disabled:opacity-50"
            >
              {listLoading ? "Chargement…" : `Afficher plus (${fmt.format(total - cards.length)} restants)`}
            </button>
          </div>
        ) : null}
      </section>

      {history.length ? (
        <section className="mt-12 rounded-2xl border border-white/10 bg-slate-900/50 p-5">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-widest text-slate-500">
            Historique FRAnime <span className="font-normal normal-case text-slate-600">(équivalent du fichier ani-hsts)</span>
          </h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {history.slice(0, 8).map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  onClick={() =>
                    void openAnime(Number.parseInt(row.animeSlug.replace("franime:", ""), 10), {
                      season: Number.parseInt(row.seasonPath.replace("s", ""), 10) || 0,
                      episode: row.episodeIndex - 1,
                      autoplay: true,
                    })
                  }
                  className="flex w-full items-center justify-between gap-3 rounded-xl bg-white/5 px-3 py-2 text-left text-sm hover:bg-white/10"
                >
                  <span className="min-w-0 truncate text-slate-200">
                    {row.animeTitle}
                    <span className="text-slate-500"> · {row.seasonLabel}</span>
                  </span>
                  <span className="flex-none text-xs text-slate-400">
                    ép. {row.episodeIndex}
                    {row.globalNumber ? ` (n°${row.globalNumber})` : ""} · {row.lang === "vf" ? "VF" : "VOSTFR"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
