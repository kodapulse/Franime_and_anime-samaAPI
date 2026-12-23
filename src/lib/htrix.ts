/**
 * Source H (VF / VOSTFR) — trixhentai.com.
 *
 * Vérifiée depuis une IP de datacenter (Vercel) : pas de Cloudflare bloquant,
 * pas de cookie, pas de relais. Les vidéos sont servies en MP4 direct par
 * static1.trixhentai.com (302 depuis www.trixhentai.com, Range HTTP 206).
 *
 *   GET /?s=REQUETE       -> liste de vidéos (/video/<slug>/)
 *   GET /video/<slug>/    -> page avec le MP4 dans wp-content/uploads
 *   GET /                 -> slider "trix-series-card" (data-title / data-video)
 */

const ORIGIN = "https://www.trixhentai.com";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export type TrixCard = {
  title: string;
  pageUrl: string | null;
  videoUrl: string | null;
  poster: string | null;
};

async function getHtml(url: string, timeoutMs = 20_000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "user-agent": UA,
        accept: "text/html,application/xhtml+xml",
        "accept-language": "fr-FR,fr;q=0.9",
      },
    });
    if (!response.ok) throw new Error(`trixhentai a répondu ${response.status}`);
    const text = await response.text();
    if (/just a moment|attention required|sorry, you have been blocked/i.test(text.slice(0, 4000))) {
      throw new Error("trixhentai est protégé par Cloudflare pour cette IP");
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&#039;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .trim();
}

function isTrixUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "www.trixhentai.com" || host === "trixhentai.com" || host.endsWith(".trixhentai.com");
  } catch {
    return false;
  }
}

function parseSlider(html: string): TrixCard[] {
  const out: TrixCard[] = [];
  for (const block of html.matchAll(/<button[^>]*class="trix-series-card"([^>]*)>/g)) {
    const attrs = block[1];
    const title = decodeEntities(attrs.match(/data-title="([^"]*)"/)?.[1] ?? "");
    const videoUrl = decodeEntities(attrs.match(/data-video="([^"]*)"/)?.[1] ?? "");
    if (!title || !videoUrl) continue;
    out.push({ title, pageUrl: null, videoUrl, poster: null });
  }
  return out;
}

function parseSearch(html: string): TrixCard[] {
  const out: TrixCard[] = [];
  const items = html.split(/<div class="item responsive-height/).slice(1);
  for (const item of items) {
    const chunk = item.slice(0, 6000);
    const pageUrl = chunk.match(/href="(https:\/\/www\.trixhentai\.com\/video\/[^"]+)"/)?.[1] ?? null;
    const title = decodeEntities(chunk.match(/<h3><a[^>]*>([\s\S]*?)<\/a><\/h3>/)?.[1] ?? "");
    const poster =
      chunk.match(/data-src="(https:\/\/[^"]+\.(?:jpg|jpeg|webp))"/i)?.[1] ??
      chunk.match(/<img[^>]*src="(https:\/\/[^"]+\.(?:jpg|jpeg|webp))"/i)?.[1] ??
      null;
    if (!pageUrl || !title) continue;
    out.push({ title, pageUrl, videoUrl: null, poster });
  }
  return out;
}

export async function searchTrix(query: string): Promise<TrixCard[]> {
  const q = query.trim();
  if (!q) return parseSlider(await getHtml(`${ORIGIN}/`));
  const html = await getHtml(`${ORIGIN}/?s=${encodeURIComponent(q)}`);
  const results = parseSearch(html);
  // Si la recherche WordPress ne renvoie rien, on garde le slider du site.
  return results.length ? results : parseSlider(html);
}

/** Résout une page /video/<slug>/ (ou une URL MP4) en URL MP4 finale. */
export async function resolveTrix(input: string): Promise<{ streamUrl: string; kind: "mp4" }> {
  let videoUrl = input.trim();
  if (!isTrixUrl(videoUrl)) throw new Error("URL trixhentai invalide");

  if (/\/video\/[^/]+\/?$/.test(new URL(videoUrl).pathname)) {
    const html = await getHtml(videoUrl);
    const mp4 = html.match(/https:\/\/www\.trixhentai\.com\/wp-content\/uploads\/[^"'\s<>]+\.mp4\b/i)?.[0];
    if (!mp4) throw new Error("Aucun fichier MP4 trouvé sur cette page");
    videoUrl = decodeEntities(mp4);
  }
  if (!/\.mp4(\?|$)/i.test(videoUrl)) throw new Error("Lien MP4 attendu");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(videoUrl, {
      method: "GET",
      redirect: "follow",
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "user-agent": UA,
        referer: `${ORIGIN}/`,
        range: "bytes=0-0",
      },
    });
    const type = response.headers.get("content-type") ?? "";
    if (!response.ok || (!type.includes("video/") && !response.url.endsWith(".mp4"))) {
      throw new Error(`Flux MP4 indisponible (HTTP ${response.status})`);
    }
    if (!isTrixUrl(response.url)) throw new Error("Redirection hors de trixhentai refusée");
    return { streamUrl: response.url, kind: "mp4" };
  } catch (error) {
    if ((error as Error).name === "AbortError") throw new Error("trixhentai ne répond pas");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
