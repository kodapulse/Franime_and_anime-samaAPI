import { NextResponse } from "next/server";
import { locateGlobalEpisode } from "@/lib/franime";

export const dynamic = "force-dynamic";

/**
 * "Episode N of <title>" with global numbering across the seasons of a title:
 * the equivalent of `ani-cli --site franime -S 1 -e N "<title>"`, minus playback
 * (the client then resolves the stream, with the browser bridge if needed).
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const q = params.get("q")?.trim();
  const ep = Number.parseInt(params.get("ep") ?? "", 10);
  if (!q || Number.isNaN(ep) || ep < 1) {
    return NextResponse.json(
      { ok: false, error: "Paramètres `q` et `ep` (≥ 1) requis" },
      { status: 400 },
    );
  }
  try {
    const result = await locateGlobalEpisode(q, ep);
    return NextResponse.json({
      ok: true,
      anime: result.details,
      alternatives: result.alternatives,
      seasonIndex: result.season.index,
      episodeIndex: result.episodeIndex,
      globalNumber: result.globalNumber,
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 404 },
    );
  }
}
