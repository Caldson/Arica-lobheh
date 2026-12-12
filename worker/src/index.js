// Worker 入口，两条职责：
//   1. 静态站点 —— 交给 public/（Cloudflare 边缘直接服务，不计 Worker 请求）
//   2. API      —— /api/*（或 api.* 子域的全部路径）进这里的代码
//
// 想换框架：npm i hono，然后把 handleApi 换成 `return app.fetch(request, env, ctx)`。

import { json, corsHeaders } from "./http.js";
import { handleDict } from "./dict.js";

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

    // 词典接口在 src/dict.js（数据是 public/dict/ 下的静态 JSON 文件），返回 null 表示不归它管
    const dictResponse = await handleDict(request, env, url, path, method);
    if (dictResponse) return dictResponse;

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

        // 健康检查：GET /api/health
        // 用途：部署完自检、监控探针、给自己一眼看出「服务活着没」
        // 注意：GET 只读不写，正常时返回 200
        case "GET /health": {
            const checks = {
                worker: "ok",
                kv: env.CACHE ? "bound" : "not-bound",
            };
            return json(
                {
                    status: "ok",
                    version: env.SITE_NAME ?? "unknown",
                    time: new Date().toISOString(),
                    checks,
                },
                200,
                request,
            );
        }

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

        // 注意：所有 /dict/* 的接口都在 src/dict.js 里处理（见本文件第 52 行），
        // 不要在这里再写 case "GET /dict/..." —— 永远走不到这里。

        // D1 查询示例（需绑定 d1_databases，binding 名 DB）
        // case "GET /db/ping":
        //   return json({ rows: await env.DB.prepare("select 1 as n").all() }, 200, request);

        // ───────── 新接口模板：复制这段，改路径和处理逻辑即可 ─────────
        //
        // case "GET /你的路径": {
        //   // ① 读查询参数：/api/你的路径?name=小明
        //   const name = url.searchParams.get("name") ?? "匿名";
        //   // ② 处理数据
        //   // ③ 返回
        //   return json({ hello: name }, 200, request);
        // }
        //
        // case "POST /你的路径": {
        //   // ① 读请求体（前端必须发 JSON，否则这里拿到 null）
        //   const body = await request.json().catch(() => null);
        //   if (!body) return json({ error: "invalid_json" }, 400, request);
        //   // ② 校验必填字段
        //   if (!body.name) return json({ error: "missing name" }, 400, request);
        //   // ③ 返回（新建成功习惯用 201）
        //   return json({ ok: true, created: body.name }, 201, request);
        // }

        default:
            return json(
                {
                    error: "not_found",
                    method: request.method,
                    path: `${isApiHost ? url.pathname : path}`,
                    routes: [
                        "GET /api/health",
                        "GET /api/hello",
                        "POST /api/echo",
                        "GET /api/dict/tozh?q=Aricay    aä → 中文",
                        "GET /api/dict/toen?q=Aricay    aä → 英文",
                        "GET /api/dict/zhtoaa?q=你       中文 → aä",
                        "GET /api/dict/entoaa?q=you      英文 → aä",
                        "GET /api/dict/lookup?q=Aricay  完整词条",
                        "GET /api/dict/stats            词条数量",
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
// json() / corsHeaders() / ALLOWED_ORIGINS 已移到 src/http.js，账号接口在 src/accounts.js
