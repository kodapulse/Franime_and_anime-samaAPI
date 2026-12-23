import { NextResponse } from "next/server";
import { db } from "@/db";
import { watchEvents } from "@/db/schema";
import {
  FranimeRateLimitError,
  NeedsBridgeError,
  getAnimeDetails,
  resolveFranimeEpisode,
} from "@/lib/franime";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

type Body = {
  animeId?: number;
  seasonIndex?: number;
  episodeIndex?: number;
  lang?: string;
  apiResponses?: Record<string, string>;
};

export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "JSON invalide" }, { status: 400 });
  }

  const { animeId, seasonIndex, episodeIndex } = body;
  const lang = body.lang === "vf" ? "vf" : "vo";
  if (
    !Number.isInteger(animeId) ||
    !Number.isInteger(seasonIndex) ||
    !Number.isInteger(episodeIndex)
  ) {
    return NextResponse.json(
      { ok: false, error: "`animeId`, `seasonIndex` et `episodeIndex` requis" },
      { status: 400 },
    );
  }

  let apiResponses: Record<string, string> | undefined;
  if (body.apiResponses && typeof body.apiResponses === "object") {
    apiResponses = {};
    for (const [key, value] of Object.entries(body.apiResponses).slice(0, 12)) {
      if (/^\d{1,2}$/.test(key) && typeof value === "string" && value.length < 20_000) {
        apiResponses[key] = value;
      }
    }
  }

  try {
    const stream = await resolveFranimeEpisode({
      animeId: animeId as number,
      seasonIndex: seasonIndex as number,
      episodeIndex: episodeIndex as number,
      lang,
      apiResponses,
    });

    void (async () => {
      const details = await getAnimeDetails(stream.animeId).catch(() => null);
      const season = details?.seasons[stream.seasonIndex];
      await db.insert(watchEvents).values({
        animeSlug: `franime:${stream.animeId}`,
        animeTitle: details?.title ?? `FRAnime #${stream.animeId}`,
        seasonPath: `s${stream.seasonIndex}`,
        seasonLabel: season?.title ?? `Saison ${stream.seasonIndex + 1}`,
        lang: stream.lang,
        globalNumber: season ? season.globalOffset + stream.episodeIndex + 1 : null,
        episodeIndex: stream.episodeIndex + 1,
        host: stream.player,
      });
    })().catch(() => undefined);

    return NextResponse.json({ ok: true, stream });
  } catch (error) {
    if (error instanceof NeedsBridgeError) {
      return NextResponse.json(
        {
          ok: false,
          blocked: true,
          error: error.message,
          plan: error.plan,
          base: error.base,
          lang: error.lang,
        },
        { status: 409 },
      );
    }
    if (error instanceof FranimeRateLimitError) {
      return NextResponse.json(
        { ok: false, error: error.message, retryAfter: error.retryAfter },
        { status: 429 },
      );
    }
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 502 },
    );
  }
}
