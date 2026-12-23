/**
 * Relais FRAnime pour déploiement Vercel.
 *
 * Cloudflare lie `cf_clearance` à l'IP publique + au User-Agent du navigateur
 * qui a résolu le défi. Depuis Vercel, l'IP de sortie est une IP de datacenter
 * bloquée : le cookie du navigateur est donc toujours refusé (403).
 *
 * Ce relais tourne sur la machine de l'utilisateur (même IP que son navigateur),
 * est exposé via un tunnel entrant (ngrok / Tailscale Funnel / port forwarding),
 * et reçoit les appels `/api/anime/...` de Vercel pour les rejouer vers
 * `https://api.franime.fr` avec le cookie et l'User-Agent transmis.
 *
 * Démarrage :
 *   RELAY_SECRET=une-chaine-longue-alatoire node relay/server.mjs
 *   ngrok http 8787   (ou : tailscale funnel 8787)
 *
 * Puis dans l'app Vercel, variable d'environnement :
 *   FRANIME_RELAY_URL=https://xxxx.ngrok-free.app
 *   FRANIME_RELAY_TOKEN=une-chaine-longue-alatoire
 * Et dans « ⚙ Accès FRAnime » : cf_clearance + User-Agent exact du navigateur.
 */

import http from "node:http";

const PORT = Number(process.env.PORT ?? 8787);
const SECRET = process.env.RELAY_SECRET;
const API_ORIGIN = "https://api.franime.fr";
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

if (!SECRET) {
  console.error("RELAY_SECRET requis. Exemple : RELAY_SECRET=$(openssl rand -hex 24) node relay/server.mjs");
  process.exit(1);
}

const json = (res, status, body) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "cache-control": "no-store",
  });
  res.end(payload);
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  if (url.pathname === "/health") {
    return json(res, 200, { ok: true, service: "franime-relay", time: new Date().toISOString() });
  }

  const auth = req.headers.authorization ?? "";
  if (auth !== `Bearer ${SECRET}`) {
    return json(res, 401, { error: "Jeton de relais invalide" });
  }

  if (req.method !== "GET") {
    return json(res, 405, { error: "Seul GET est autorisé" });
  }

  // Deux formes acceptées :
  //   /api/proxy?url=https://api.franime.fr/api/anime/...
  //   /api/anime/...  (pass-through direct)
  const rawTarget = url.searchParams.get("url") ?? `${API_ORIGIN}${url.pathname}${url.search}`;
  let target;
  try {
    target = new URL(rawTarget);
  } catch {
    return json(res, 400, { error: "URL cible invalide" });
  }
  if (target.origin !== API_ORIGIN || !target.pathname.startsWith("/api/")) {
    return json(res, 400, { error: "Seules les URLs https://api.franime.fr/api/... sont autorisées" });
  }

  const rawCookie = String(req.headers.cookie ?? "").trim();
  const cookie = rawCookie || (process.env.FRANIME_CF_CLEARANCE ? `cf_clearance=${process.env.FRANIME_CF_CLEARANCE}` : "");
  const userAgent = String(req.headers["user-agent"] ?? "") || process.env.FRANIME_USER_AGENT || DEFAULT_UA;

  try {
    const upstream = await fetch(target.toString(), {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
      headers: {
        accept: "application/json",
        origin: "https://franime.fr",
        referer: "https://franime.fr/",
        "user-agent": userAgent,
        ...(cookie ? { cookie } : {}),
      },
    });

    const body = await upstream.text();
    const blocked =
      upstream.status === 403 ||
      /attention required|sorry, you have been blocked|just a moment|cf-error-details/i.test(
        body.slice(0, 6000),
      );

    if (blocked) {
      return json(res, 403, {
        error:
          "Cloudflare refuse le cookie : vérifie que cf_clearance et le User-Agent proviennent du même navigateur que cette machine, et que l'IP n'a pas changé.",
        cfRay: upstream.headers.get("cf-ray"),
        hasCookie: Boolean(cookie),
        userAgent,
      });
    }

    if (upstream.status === 429) {
      return json(res, 429, {
        error: "FRAnime limite le débit (429)",
        retryAfter: upstream.headers.get("retry-after"),
      });
    }

    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "text/plain; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    });
    res.end(body);
    console.log(`${upstream.status} ${target.pathname}${target.search} (cookie=${Boolean(cookie)})`);
  } catch (error) {
    console.error("Erreur relais :", error);
    return json(res, 502, { error: (error instanceof Error ? error.message : String(error)) });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Relais FRAnime prêt sur http://0.0.0.0:${PORT} (secret configuré: ${Boolean(SECRET)})`);
});
