import { NextResponse } from "next/server";
import { db } from "@/db";
import { searchQueries } from "@/db/schema";
import { browseTitles } from "@/lib/franime";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const q = (params.get("q") ?? "").trim().slice(0, 120);
  const letter = (params.get("letter") ?? "").trim().slice(0, 1);
  const langParam = params.get("lang");
  const lang = langParam === "vf" || langParam === "vo" ? langParam : "";
  const offset = Number.parseInt(params.get("offset") ?? "0", 10) || 0;
  const limit = Number.parseInt(params.get("limit") ?? "48", 10) || 48;

  try {
    const result = await browseTitles({ q, letter, lang, offset, limit });
    if (q && offset === 0) {
      void db
        .insert(searchQueries)
        .values({ query: `franime: ${q}`, resultCount: result.total })
        .catch(() => undefined);
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 500 },
    );
  }
}
