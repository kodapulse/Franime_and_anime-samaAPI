import { NextResponse } from "next/server";
import { syncAnime, withGlobalOffsets } from "@/lib/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const slug = new URL(request.url).searchParams.get("slug")?.trim();
  if (!slug) {
    return NextResponse.json(
      { ok: false, error: "Paramètre `slug` requis" },
      { status: 400 },
    );
  }
  try {
    const anime = await syncAnime(slug);
    const seasons = await withGlobalOffsets(slug, anime.seasons);
    return NextResponse.json({ ok: true, anime: { ...anime, seasons } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 502 },
    );
  }
}
