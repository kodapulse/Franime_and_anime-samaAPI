import { NextResponse } from "next/server";
import { getConfig } from "@/lib/franime";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-store",
};

export async function GET(request: Request) {
  const urlParams = new URL(request.url).searchParams;
  const targetUrl = urlParams.get("url");

  if (!targetUrl || !targetUrl.startsWith("https://api.franime.fr/")) {
    return NextResponse.json(
      { error: "Invalid or missing 'url' parameter" },
      { status: 400, headers: CORS },
    );
  }

  try {
    const cfg = await getConfig();
    const relayUrl = process.env.FRANIME_RELAY_URL?.replace(/\/+$/, "");
    const relayToken = process.env.FRANIME_RELAY_TOKEN;

    // Sur Vercel, l'IP de sortie est bloquée par Cloudflare : on délègue
    // l'appel au relais tournant sur la machine du navigateur (même IP que
    // cf_clearance), si FRANIME_RELAY_URL est configuré.
    if (relayUrl) {
      const upstream = await fetch(
        `${relayUrl}/api/proxy?url=${encodeURIComponent(targetUrl)}`,
        {
          cache: "no-store",
          headers: {
            "user-agent": cfg.userAgent,
            ...(cfg.cookie ? { cookie: cfg.cookie } : {}),
            ...(relayToken ? { authorization: `Bearer ${relayToken}` } : {}),
          },
        },
      );
      const body = await upstream.text();
      return new Response(body, {
        status: upstream.status,
        headers: {
          ...CORS,
          "Content-Type": upstream.headers.get("content-type") ?? "text/plain",
        },
      });
    }

    const fetchResponse = await fetch(targetUrl, {
      cache: "no-store",
      headers: {
        accept: "application/json",
        origin: "https://franime.fr",
        referer: "https://franime.fr/",
        "user-agent": cfg.userAgent,
        ...(cfg.cookie ? { cookie: cfg.cookie } : {}),
      },
    });

    const body = await fetchResponse.text();
    const blocked =
      fetchResponse.status === 403 ||
      /attention required|sorry, you have been blocked|just a moment|cf-error-details/i.test(
        body.slice(0, 6000),
      );

    if (blocked) {
      return NextResponse.json(
        {
          error:
            "Cloudflare bloque l'IP de ce serveur : cf_clearance doit être obtenu depuis la même IP que ce serveur, avec exactement le même User-Agent.",
          cfRay: fetchResponse.headers.get("cf-ray"),
          hasCookie: Boolean(cfg.cookie),
        },
        { status: 403, headers: CORS },
      );
    }

    if (fetchResponse.status === 429) {
      return NextResponse.json(
        {
          error: "FRAnime limite le débit (429)",
          retryAfter: fetchResponse.headers.get("retry-after"),
        },
        { status: 429, headers: CORS },
      );
    }

    return new Response(body, {
      status: fetchResponse.status,
      headers: {
        ...CORS,
        "Content-Type": fetchResponse.headers.get("Content-Type") || "text/plain",
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: (error as Error).message },
      { status: 502, headers: CORS },
    );
  }
}
