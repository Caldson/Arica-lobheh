// Worker 入口，两条职责：
//   1. 静态站点 —— 交给 public/（Cloudflare 边缘直接服务，不计 Worker 请求）
//   2. API      —— /api/*（或 api.* 子域的全部路径）进这里的代码
//
// 想换框架：npm i hono，然后把 handleApi 换成 `return app.fetch(request, env, ctx)`。

const API_PREFIX = "/api";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isApiHost = url.hostname.startsWith("api.");
    const isApiPath = url.pathname === API_PREFIX || url.pathname.startsWith(API_PREFIX + "/");

    // 静态资源请求直接放行，不经过下面的路由逻辑，也不消耗 Worker 请求额度
    if (!isApiHost && !isApiPath) {
      return env.ASSETS.fetch(request);
    }

    // 跨域预检（只有在 api.* 子域被别的站点调用时才需要）
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    try {
      const res = await handleApi(request, env, ctx, url, isApiHost);
      // HEAD 只回状态码和响应头（curl -I、部分监控探针会用）
      return request.method === "HEAD"
        ? new Response(null, { status: res.status, headers: res.headers })
        : res;
    } catch (err) {
      console.error("api_error", err);
      return json({ error: "internal_error", message: String(err?.message ?? err) }, 500, request);
    }
  },
};

async function handleApi(request, env, ctx, url, isApiHost) {
  // 统一成 /xxx 形式：/api/hello → /hello；api 主机下 /hello → /hello
  let path = url.pathname;
  if (path.startsWith(API_PREFIX)) path = path.slice(API_PREFIX.length);
  if (path === "") path = "/";

  // HEAD 按 GET 路由，否则 curl -I 会拿到 404
  const method = request.method === "HEAD" ? "GET" : request.method;
  const route = `${method} ${path}`;

  switch (route) {
    // 冒烟测试：确认 Worker 真的在跑
    case "GET /hello":
      return json(
        {
          ok: true,
          site: env.SITE_NAME ?? "site",
          time: new Date().toISOString(),
          colo: request.cf?.colo ?? null,
        },
        200,
        request,
      );

    // 回显请求体，用来验证前端 POST 是否通了
    case "POST /echo": {
      const body = await request.json().catch(() => null);
      if (body === null) return json({ error: "invalid_json" }, 400, request);
      return json({ method: request.method, received: body }, 200, request);
    }

    // KV 读（需先在 wrangler.jsonc 里绑定 kv_namespaces，binding 名 CACHE）
    case "GET /kv": {
      if (!env.CACHE) return json({ error: "KV binding CACHE 未配置" }, 501, request);
      const key = url.searchParams.get("key") ?? "test";
      return json({ key, value: await env.CACHE.get(key) }, 200, request);
    }

    // KV 写
    case "PUT /kv": {
      if (!env.CACHE) return json({ error: "KV binding CACHE 未配置" }, 501, request);
      const key = url.searchParams.get("key");
      const value = await request.text();
      if (!key) return json({ error: "missing_key" }, 400, request);
      await env.CACHE.put(key, value);
      return json({ ok: true, key, bytes: value.length }, 200, request);
    }

    // D1 查询示例（需绑定 d1_databases，binding 名 DB）
    // case "GET /db/ping":
    //   return json({ rows: await env.DB.prepare("select 1 as n").all() }, 200, request);

    default:
      return json(
        {
          error: "not_found",
          method: request.method,
          path: `${isApiHost ? url.pathname : path}`,
          routes: [
            "GET /api/hello",
            "POST /api/echo",
            "GET /api/kv?key=test",
            "PUT /api/kv?key=test",
          ],
        },
        404,
        request,
      );
  }
}

/* ---------- 小工具 ---------- */

function json(data, status = 200, request = null) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(request ? corsHeaders(request) : {}),
  };
  return new Response(JSON.stringify(data, null, 2), { status, headers });
}

// 允许跨域调用 API 的来源（站点在 GitHub Pages，和 api.* 不同源，必须放行）
const ALLOWED_ORIGINS = new Set([
  "https://aad.caldson.us.ci",
  "https://caldson.us.ci",
  "https://www.caldson.us.ci",
]);

// 只在请求带 Origin 时才回 CORS 头，并且只回白名单里的来源
function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
    "access-control-allow-headers": "Content-Type, Authorization",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}
