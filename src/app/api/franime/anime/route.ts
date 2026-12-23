import { NextResponse } from "next/server";
import { getAnimeDetails } from "@/lib/franime";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const id = Number.parseInt(new URL(request.url).searchParams.get("id") ?? "", 10);
  if (Number.isNaN(id)) {
    return NextResponse.json({ ok: false, error: "Paramètre `id` requis" }, { status: 400 });
  }
  try {
    const anime = await getAnimeDetails(id);
    if (!anime) {
      return NextResponse.json(
        { ok: false, error: "Titre introuvable dans le catalogue local" },
        { status: 404 },
      );
    }
    return NextResponse.json({ ok: true, anime });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 500 },
    );
  }
}
