import { NextResponse } from "next/server";
import { getConfig, probeApi, setSetting } from "@/lib/franime";

export const dynamic = "force-dynamic";

type Body = {
  cfClearance?: string | null;
  userAgent?: string | null;
  apiBase?: string | null;
};

/** Optional access settings. Secrets are write-only: they are never returned. */
export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "JSON invalide" }, { status: 400 });
  }

  if (body.apiBase !== undefined && body.apiBase !== null && body.apiBase !== "") {
    try {
      const url = new URL(body.apiBase);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
    } catch {
      return NextResponse.json(
        { ok: false, error: "URL de base invalide (ex. https://mon-relais.example.com)" },
        { status: 400 },
      );
    }
  }

  if (body.cfClearance !== undefined) {
    await setSetting("franime_cf_clearance", body.cfClearance?.trim().slice(0, 2000) ?? null);
  }
  if (body.userAgent !== undefined) {
    await setSetting("franime_user_agent", body.userAgent?.trim().slice(0, 500) ?? null);
  }
  if (body.apiBase !== undefined) {
    await setSetting("franime_api_base", body.apiBase?.trim().replace(/\/+$/, "") ?? null);
  }

  const [config, probe] = await Promise.all([getConfig(), probeApi(true)]);
  return NextResponse.json({
    ok: true,
    api: {
      state: probe.state,
      message: probe.message,
      base: config.base,
      hasCookie: Boolean(config.cookie),
    },
  });
}
