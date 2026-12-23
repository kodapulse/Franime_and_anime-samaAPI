"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import HlsPlayer from "./HlsPlayer";
import type { TrixCard } from "@/lib/htrix";

type Now = { title: string; streamUrl: string; poster: string | null };

export default function HApp() {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<TrixCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<Now | null>(null);
  const playerRef = useRef<HTMLDivElement | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async (query: string) => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/h/search?q=${encodeURIComponent(query)}`, {
        cache: "no-store",
      });
      const json = (await response.json()) as { ok: boolean; items?: TrixCard[]; error?: string };
      if (id !== requestId.current) return;
      if (!json.ok) throw new Error(json.error ?? "Recherche impossible");
      setItems(json.items ?? []);
    } catch (cause) {
      if (id === requestId.current) setError((cause as Error).message);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void load(q), q ? 350 : 0);
    return () => clearTimeout(timer);
  }, [load, q]);

  const play = useCallback(async (card: TrixCard) => {
    const target = card.videoUrl ?? card.pageUrl;
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/h/stream?url=${encodeURIComponent(target)}`, {
        cache: "no-store",
      });
      const json = (await response.json()) as {
        ok: boolean;
        stream?: { streamUrl: string; kind: "mp4" };
        error?: string;
      };
      if (!json.ok || !json.stream) throw new Error(json.error ?? "Flux introuvable");
      setNow({ title: card.title, streamUrl: json.stream.streamUrl, poster: card.poster });
      setTimeout(() => playerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-24 pt-6 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full border border-fuchsia-400/30 bg-fuchsia-500/10 px-3 py-1 font-medium text-fuchsia-200">
          Source H · MP4 direct · Vercel sans relais
        </span>
      </div>

      <section className="mb-6 flex flex-wrap items-end gap-3">
        <label className="min-w-[240px] flex-1 text-xs text-slate-400">
          Rechercher
          <input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="Titre, personnage, série…"
            className="mt-1 w-full rounded-xl border border-white/10 bg-slate-900/80 px-4 py-3 text-sm text-white outline-none placeholder:text-slate-500 focus:border-fuchsia-400/60"
          />
        </label>
      </section>

      {busy ? (
        <div className="mb-6 flex items-center gap-3 rounded-xl border border-fuchsia-400/30 bg-fuchsia-500/10 px-4 py-3 text-sm text-fuchsia-100">
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-fuchsia-300 border-t-transparent" />
          Résolution du flux MP4…
        </div>
      ) : null}

      {error ? (
        <div className="mb-6 rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      ) : null}

      {now ? (
        <section ref={playerRef} className="mb-10 scroll-mt-4">
          <HlsPlayer src={now.streamUrl} poster={now.poster} />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <h2 className="text-base font-semibold text-white">{now.title}</h2>
            <span className="rounded-full bg-white/10 px-2.5 py-1 text-xs text-slate-300">MP4 direct</span>
          </div>
        </section>
      ) : null}

      {loading && !items.length ? (
        <p className="text-sm text-slate-500">Chargement…</p>
      ) : items.length ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {items.map((card, index) => (
            <button
              key={`${card.title}-${index}`}
              type="button"
              disabled={busy}
              onClick={() => void play(card)}
              className="group text-left disabled:opacity-50"
            >
              <div className="relative aspect-[3/2] overflow-hidden rounded-xl border border-white/10 bg-gradient-to-br from-fuchsia-900/40 to-slate-900">
                <span className="absolute inset-0 grid place-items-center text-3xl font-black text-white/10">
                  {card.title.slice(0, 1).toUpperCase()}
                </span>
                {card.poster ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={card.poster}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={(event) => {
                      event.currentTarget.style.display = "none";
                    }}
                    className="absolute inset-0 h-full w-full object-cover transition duration-300 group-hover:scale-105"
                  />
                ) : null}
              </div>
              <p className="mt-2 line-clamp-2 text-sm font-semibold leading-snug text-slate-100 group-hover:text-fuchsia-300">
                {card.title}
              </p>
            </button>
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-white/10 px-6 py-12 text-center text-sm text-slate-500">
          Aucun résultat.
        </div>
      )}

      <p className="mt-10 text-xs leading-relaxed text-slate-600">
        Réservé aux adultes. Cette application n&apos;héberge aucun contenu : elle affiche les lecteurs publics
        renvoyés par le site tiers. Vérifie la législation applicable avant utilisation.
      </p>
    </div>
  );
}
