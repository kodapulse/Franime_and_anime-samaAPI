"use client";

import { useState } from "react";
import AniApp from "./AniApp";
import FranimeApp from "./FranimeApp";
import HApp from "./HApp";

type Source = "franime" | "sama" | "h";

export default function SourceTabs() {
  // FRAnime bloque les IP de datacenter (Cloudflare WAF) : sur Vercel,
  // anime-sama est la source qui fonctionne sans relais ni cookie.
  const [source, setSource] = useState<Source>("sama");

  return (
    <div>
      <header className="mx-auto w-full max-w-6xl px-4 pt-8 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-gradient-to-br from-violet-400 to-fuchsia-600 text-lg font-black text-slate-950">
            an
          </span>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">AniCLI Web</h1>
            <p className="text-sm text-slate-400">
              Portage du{" "}
              <a
                href="https://github.com/XalyX-industries/Ani-CLI-Multiling"
                target="_blank"
                rel="noreferrer"
                className="text-violet-300 underline decoration-violet-300/40 hover:decoration-violet-300"
              >
                fork Ani-CLI-Multiling
              </a>{" "}
              · VF / VOSTFR
            </p>
          </div>
        </div>

        <nav className="mt-6 inline-flex rounded-xl bg-white/5 p-1 text-sm" aria-label="Source">
          {(
            [
              ["sama", "anime-sama", "VF / VOSTFR · direct Vercel"],
              ["h", "H · VOSTFR", "MP4 direct"],
              ["franime", "FRAnime", "relais ou mode manuel"],
            ] as const
          ).map(([id, label, hint]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSource(id)}
              className={`rounded-lg px-4 py-2 font-semibold transition ${
                source === id ? "bg-white text-slate-950" : "text-slate-300 hover:bg-white/10"
              }`}
            >
              {label}
              <span className={`ml-2 text-xs font-normal ${source === id ? "text-slate-500" : "text-slate-500"}`}>{hint}</span>
            </button>
          ))}
        </nav>
      </header>

      {source === "franime" ? <FranimeApp /> : source === "h" ? <HApp /> : <AniApp embedded />}

      <footer className="mx-auto w-full max-w-6xl px-4 pb-10 text-xs leading-relaxed text-slate-600 sm:px-6">
        Cette application n&apos;héberge aucun contenu : elle interroge des sites tiers comme le fait le script ani-cli et affiche les
        lecteurs qu&apos;ils renvoient. Vérifie la législation de ton pays avant utilisation.
      </footer>
    </div>
  );
}
