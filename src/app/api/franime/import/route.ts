import { NextResponse } from "next/server";
import { catalogueStats, importEntries } from "@/lib/franime";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Body = {
  entries?: unknown;
  url?: string;
};

/**
 * Accepts either:
 *  - { entries: [...] }  — a chunk of anime objects (max 400)
 *  - { url: "https://..." } — a URL hosting the full catalogue JSON
 *  (e.g. a Vercel deployment of the franime animes dump)
 */
export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "JSON invalide" }, { status: 400 });
  }

  // ---- URL mode: fetch the catalogue from an external URL ----
  if (typeof body.url === "string" && body.url.trim()) {
    const url = body.url.trim();
    try {
      new URL(url); // validate
    } catch {
      return NextResponse.json({ ok: false, error: "URL invalide" }, { status: 400 });
    }
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) {
        return NextResponse.json(
          { ok: false, error: `L'URL a répondu HTTP ${response.status}` },
          { status: 502 },
        );
      }
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return NextResponse.json(
          { ok: false, error: "La réponse n'est pas du JSON valide" },
          { status: 502 },
        );
      }
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object"
          ? ((parsed as Record<string, unknown>).animes ??
            (parsed as Record<string, unknown>).data ??
            (parsed as Record<string, unknown>).items)
          : null;
      if (!Array.isArray(list) || !list.length) {
        return NextResponse.json(
          { ok: false, error: "Le JSON ne contient pas de liste d'animes" },
          { status: 400 },
        );
      }
      const imported = await importEntries(list);
      const stats = await catalogueStats();
      return NextResponse.json({ ok: true, imported, total: stats.titles });
    } catch (error) {
      return NextResponse.json(
        { ok: false, error: (error as Error).message },
        { status: 502 },
      );
    }
  }

  // ---- entries mode: direct chunk upload ----
  if (!Array.isArray(body.entries)) {
    return NextResponse.json(
      { ok: false, error: "`entries` (tableau) ou `url` (chaîne) requis" },
      { status: 400 },
    );
  }
  if (body.entries.length > 400) {
    return NextResponse.json(
      { ok: false, error: "Lot trop grand (400 titres maximum)" },
      { status: 413 },
    );
  }
  try {
    const imported = await importEntries(body.entries);
    const stats = await catalogueStats();
    return NextResponse.json({ ok: true, imported, total: stats.titles });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: (error as Error).message },
      { status: 500 },
    );
  }
}
