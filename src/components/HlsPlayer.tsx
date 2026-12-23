"use client";

import { useEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import type { ErrorData, LevelSwitchedData, ManifestParsedData } from "hls.js";

export type Quality = { label: string; url: string; height: number | null };

type Props = {
  src: string;
  poster?: string | null;
  qualities?: Quality[];
  /** Player page of the provider, offered as an iframe fallback. */
  embedUrl?: string | null;
};

export default function HlsPlayer({ src, poster, qualities = [], embedUrl }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [levels, setLevels] = useState<{ index: number; label: string }[]>([]);
  const [current, setCurrent] = useState<number>(-1);
  const [error, setError] = useState<string | null>(null);
  const [engine, setEngine] = useState("");
  const [useEmbed, setUseEmbed] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    setError(null);
    setLevels([]);
    setCurrent(-1);
    setEngine("");
    setUseEmbed(false);
    if (!video) return;

    let disposed = false;
    const isHls = /\.m3u8(\?|$)/i.test(src);

    async function boot() {
      if (!video) return;

      if (!isHls) {
        video.src = src;
        setEngine("MP4 direct");
        void video.play().catch(() => undefined);
        return;
      }

      const mod = await import("hls.js");
      const HlsCtor = mod.default;
      if (disposed) return;

      if (HlsCtor.isSupported()) {
        const instance = new HlsCtor({ enableWorker: true });
        hlsRef.current = instance;
        setEngine("HLS (hls.js)");
        instance.loadSource(src);
        instance.attachMedia(video);
        instance.on(HlsCtor.Events.MANIFEST_PARSED, (_e, data: ManifestParsedData) => {
          if (disposed) return;
          setLevels(
            data.levels.map((level, index) => ({
              index,
              label: level.height
                ? `${level.height}p`
                : `${Math.round((level.bitrate ?? 0) / 1000)} kbps`,
            })),
          );
          void video.play().catch(() => undefined);
        });
        instance.on(HlsCtor.Events.LEVEL_SWITCHED, (_e, data: LevelSwitchedData) => {
          if (!disposed) setCurrent(data.level);
        });
        instance.on(HlsCtor.Events.ERROR, (_e, data: ErrorData) => {
          if (data.fatal) setError(`Lecture impossible (${data.details})`);
        });
        return;
      }

      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = src;
        setEngine("HLS natif");
        void video.play().catch(() => undefined);
        return;
      }
      setError("Aucun moteur HLS disponible dans ce navigateur.");
    }

    const onVideoError = () => {
      if (!isHls && !disposed) setError("Le flux direct a été refusé par l'hébergeur.");
    };
    video.addEventListener("error", onVideoError);
    void boot();

    return () => {
      disposed = true;
      video.removeEventListener("error", onVideoError);
      hlsRef.current?.destroy();
      hlsRef.current = null;
      video.removeAttribute("src");
      video.load();
    };
  }, [src]);

  const switchLevel = (index: number) => {
    setCurrent(index);
    if (hlsRef.current) hlsRef.current.currentLevel = index;
  };

  const variants = levels.length > 1 ? levels : qualities.map((q, index) => ({ index, label: q.label }));

  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl shadow-black/40">
        {useEmbed && embedUrl ? (
          <iframe
            src={embedUrl}
            title="Lecteur d'origine"
            allowFullScreen
            allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
            referrerPolicy="no-referrer"
            className="aspect-video w-full bg-black"
          />
        ) : (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video
            ref={videoRef}
            poster={poster ?? undefined}
            controls
            playsInline
            {...({ referrerPolicy: "no-referrer" } as Record<string, string>)}
            className="aspect-video w-full bg-black"
          />
        )}
        {error && !useEmbed ? (
          <div className="absolute inset-x-0 top-0 flex flex-wrap items-center justify-between gap-2 bg-red-500/90 px-4 py-2 text-sm font-medium text-white">
            <span>{error}</span>
            {embedUrl ? (
              <button
                type="button"
                onClick={() => setUseEmbed(true)}
                className="rounded-lg bg-white/90 px-3 py-1 text-xs font-semibold text-red-700 hover:bg-white"
              >
                Utiliser le lecteur d&apos;origine
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full bg-white/10 px-2.5 py-1 font-medium text-slate-300">
          {useEmbed ? "lecteur d'origine (iframe)" : engine || "chargement…"}
        </span>
        {embedUrl ? (
          <button
            type="button"
            onClick={() => setUseEmbed((value) => !value)}
            className="rounded-full bg-white/10 px-2.5 py-1 font-medium text-slate-300 hover:bg-white/20"
          >
            {useEmbed ? "← lecteur intégré" : "lecteur d'origine ↗"}
          </button>
        ) : null}
        {!useEmbed && variants.length > 1 ? (
          <>
            <span className="text-slate-500">Qualité :</span>
            <button
              type="button"
              onClick={() => switchLevel(-1)}
              className={`rounded-full px-2.5 py-1 font-medium transition ${
                current === -1 ? "bg-emerald-500 text-slate-950" : "bg-white/10 text-slate-300 hover:bg-white/20"
              }`}
            >
              auto
            </button>
            {variants.map((level) => (
              <button
                key={`${level.label}-${level.index}`}
                type="button"
                onClick={() => switchLevel(level.index)}
                className={`rounded-full px-2.5 py-1 font-medium transition ${
                  current === level.index ? "bg-emerald-500 text-slate-950" : "bg-white/10 text-slate-300 hover:bg-white/20"
                }`}
              >
                {level.label}
              </button>
            ))}
          </>
        ) : null}
      </div>
    </div>
  );
}
