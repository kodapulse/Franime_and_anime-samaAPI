import { NextResponse } from "next/server";
import { findGlobalEpisode } from "@/lib/service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Full non-interactive pipeline, the equivalent of:
 *   ani-cli --site anime-sama -S 1 -e <global episode> "<query>"
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = params.get("q")?.trim();
  const episode = Number.parseInt(params.get("ep") ?? "", 10);
  const slug = params.get("slug")?.trim() || undefined;
  if (!query || Number.isNaN(episode)) {
    return NextResponse.json(
      { ok: false, error: "Paramètres `q` et `ep` requis" },
      { status: 400 },
    );
  }
  try {
    const result = await findGlobalEpisode(query, episode, slug);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 502 },
    );
  }
}
