import { NextResponse } from "next/server";
import { resolveTrix } from "@/lib/htrix";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request) {
  const url = (new URL(request.url).searchParams.get("url") ?? "").trim();
  if (!url) {
    return NextResponse.json({ ok: false, error: "Paramètre `url` requis" }, { status: 400 });
  }
  try {
    const stream = await resolveTrix(url);
    return NextResponse.json({ ok: true, stream });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 502 },
    );
  }
}
