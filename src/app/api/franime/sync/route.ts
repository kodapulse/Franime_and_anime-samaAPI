import { NextResponse } from "next/server";
import {
  FranimeBlockedError,
  FranimeRateLimitError,
  catalogueStats,
  syncCatalogueFromApi,
} from "@/lib/franime";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

/** Server-side catalogue download (only possible when the API is reachable). */
export async function POST() {
  try {
    const { imported } = await syncCatalogueFromApi();
    const stats = await catalogueStats();
    return NextResponse.json({ ok: true, imported, total: stats.titles });
  } catch (error) {
    if (error instanceof FranimeBlockedError) {
      return NextResponse.json(
        { ok: false, blocked: true, error: error.message },
        { status: 409 },
      );
    }
    if (error instanceof FranimeRateLimitError) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: 429 },
      );
    }
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 502 },
    );
  }
}
