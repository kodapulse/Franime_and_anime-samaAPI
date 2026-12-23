export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(request: Request) {
  const urlParams = new URL(request.url).searchParams;
  const targetUrl = urlParams.get("url");

  if (!targetUrl || !targetUrl.startsWith("https://api.franime.fr/")) {
    return new Response(JSON.stringify({ error: "Invalid or missing 'url' parameter" }), {
      status: 400,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    });
  }

  try {
    const fetchResponse = await fetch(targetUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Referer": "https://franime.fr/",
        "Origin": "https://franime.fr"
      }
    });

    const body = await fetchResponse.text();

    return new Response(body, {
      status: fetchResponse.status,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": fetchResponse.headers.get("Content-Type") || "text/plain"
      }
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: (error as Error).message }), {
      status: 500,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    });
  }
}
