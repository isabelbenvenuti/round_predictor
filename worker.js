// Cloudflare Worker: serves the static app and proxies the IFSC results API
// (which requires a Referer header browsers can't set themselves).

const ALLOWED = /^\/(category_rounds\/\d+\/results|events\/\d+)$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/ifsc/')) {
      const apiPath = url.pathname.slice('/ifsc'.length);
      if (!ALLOWED.test(apiPath)) {
        return Response.json({ error: 'path not allowed' }, { status: 400 });
      }
      const upstream = await fetch('https://ifsc.results.info/api/v1' + apiPath, {
        headers: {
          'Referer': 'https://ifsc.results.info/',
          'Accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (round-predictor)',
        },
        cf: { cacheTtl: 10, cacheEverything: true },
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=10',
        },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
