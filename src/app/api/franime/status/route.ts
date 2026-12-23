import { NextResponse } from "next/server";
import { catalogueStats, getConfig, probeApi } from "@/lib/franime";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request) {
  const force = new URL(request.url).searchParams.get("force") === "1";
  const [stats, probe, config] = await Promise.all([
    catalogueStats(),
    probeApi(force),
    getConfig(),
  ]);
  return NextResponse.json({
    ok: true,
    catalogue: stats,
    api: {
      state: probe.state,
      message: probe.message,
      base: config.base,
      customBase: config.base !== "https://api.franime.fr",
      hasCookie: Boolean(config.cookie),
      customUserAgent: !config.userAgent.startsWith("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124"),
    },
  });
}
