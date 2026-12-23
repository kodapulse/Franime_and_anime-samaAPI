import { NextResponse } from "next/server";
import { resolveEpisode } from "@/lib/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const slug = params.get("slug")?.trim();
  const season = params.get("season")?.trim();
  const lang = params.get("lang")?.trim() || "vostfr";
  const index = Number.parseInt(params.get("index") ?? "", 10);
  const global = params.get("global");
  const globalNumber = global ? Number.parseInt(global, 10) : null;

  if (!slug || !season || Number.isNaN(index)) {
    return NextResponse.json(
      { ok: false, error: "Paramètres `slug`, `season` et `index` requis" },
      { status: 400 },
    );
  }

  try {
    const episode = await resolveEpisode(slug, season, lang, index, {
      seasonLabel: season,
      globalNumber,
    });
    return NextResponse.json({
      ok: true,
      episode: { ...episode, streamUrl: episode.streamUrl ?? null },
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 502 },
    );
  }
}
