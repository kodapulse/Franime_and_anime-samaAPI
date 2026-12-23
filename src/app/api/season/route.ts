import { NextResponse } from "next/server";
import { loadSeason } from "@/lib/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const slug = params.get("slug")?.trim();
  const season = params.get("season")?.trim();
  const lang = params.get("lang")?.trim() || "vostfr";
  const offsetParam = params.get("offset");
  const offset = offsetParam === null ? null : Number.parseInt(offsetParam, 10);

  if (!slug || !season) {
    return NextResponse.json(
      { ok: false, error: "Paramètres `slug` et `season` requis" },
      { status: 400 },
    );
  }
  if (offsetParam !== null && Number.isNaN(offset)) {
    return NextResponse.json(
      { ok: false, error: "Paramètre `offset` invalide" },
      { status: 400 },
    );
  }

  try {
    const globalOffset = Number.isNaN(offset as number) ? null : offset;
    // anime-sama mirrors ani-cli's per-episode fallback: try the requested
    // language, then fall back to VOSTFR when the season is not dubbed yet.
    let page = await loadSeason(slug, season, lang, globalOffset).catch(() => null);
    let fellBackTo: string | null = null;

    if (!page && lang !== "vostfr") {
      page = await loadSeason(slug, season, "vostfr", globalOffset);
      fellBackTo = "vostfr";
    }
    if (!page) throw new Error(`Saison ${season} introuvable`);

    return NextResponse.json({
      ok: true,
      page: { ...page, jeton: undefined },
      languages: page.languages,
      fellBackTo,
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 502 },
    );
  }
}
