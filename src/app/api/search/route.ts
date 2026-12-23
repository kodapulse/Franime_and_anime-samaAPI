import { NextResponse } from "next/server";
import { recentSearches, search } from "@/lib/service";
import { resolveDomain } from "@/lib/sama";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").trim();
  try {
    const host = await resolveDomain();
    if (!query) {
      return NextResponse.json({
        ok: true,
        host,
        results: [],
        recent: await recentSearches(),
      });
    }
    const results = await search(query);
    return NextResponse.json({
      ok: true,
      host,
      results,
      recent: await recentSearches(),
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 502 },
    );
  }
}
