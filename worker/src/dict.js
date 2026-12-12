// 词典 API —— 数据就是 public/dict/ 下的 JSON 文件（跟着 git 走，不用 KV）
//
// 目录结构：public/dict/<首字母大写>/<aa>.json
// 词条结构：{ aa, zh, en, "'s", "s'", "'d", "'ve", "desc-zh", "desc-en" }
//
// 四个翻译接口（都是 GET，用 ?q= 传要翻译的内容）：
//   /api/dict/tozh?q=Aricay    aä → 中文      返回 ["你"]
//   /api/dict/toen?q=Aricay    aä → 英文      返回 ["You"]
//   /api/dict/zhtoaa?q=你       中文 → aä      返回 ["Aricay"]
//   /api/dict/entoaa?q=you      英文 → aä      返回 ["Aricay"]
//
// 另外保留两个辅助接口：
//   /api/dict/lookup?q=Aricay  aä → 完整词条
//   /api/dict/stats            词条数量
//
// ⚠️ 反查（中文/英文 → aä）需要索引文件 public/dict/index.json，
//    由 public/dict/build_index.py 生成。新增或修改词条后要重新跑一次：
//        python worker/public/dict/build_index.py

import { json } from "./http.js";

const INDEX_PATH = "/dict/index.json";
const INDEX_TTL_MS = 5 * 60 * 1000;

// 索引在同一个 isolate 里缓存一会儿，避免每个请求都去拉一次静态文件
let indexCache = null;
let indexCachedAt = 0;

/* ───────────────── 底层：读文件 ───────────────── */

// 把 aä 词映射成静态文件路径：Aricay → /dict/A/Aricay.json
function entryPath(aa) {
    const first = aa[0].toUpperCase();
    return `/dict/${encodeURIComponent(first)}/${encodeURIComponent(aa)}.json`;
}

// 读一个词条；文件不存在返回 null
async function readEntry(env, request, aa) {
    if (!aa) return null;
    const res = await env.ASSETS.fetch(new URL(entryPath(aa), request.url));
    if (!res.ok) return null;
    return await res.json();
}

// 读索引（带简单缓存）
async function loadIndex(env, request) {
    const now = Date.now();
    if (indexCache && now - indexCachedAt < INDEX_TTL_MS) return indexCache;

    const res = await env.ASSETS.fetch(new URL(INDEX_PATH, request.url));
    if (!res.ok) return null; // 索引没生成

    indexCache = await res.json();
    indexCachedAt = now;
    return indexCache;
}

/* ───────────────── 查词 ───────────────── */

// 用户输入的 aä 词 → 词条。先用索引做「不区分大小写」的匹配，再退回按原样读文件
async function resolveEntry(env, request, index, q) {
    const query = String(q).trim();
    if (!query) return null;

    // ① 索引里有这个词（不区分大小写）
    const canonical = index?.aaLower?.[query.toLowerCase()];
    const candidates = canonical ? [canonical, query] : [query, query.toLowerCase(), query[0].toUpperCase() + query.slice(1)];

    for (const aa of candidates) {
        const entry = await readEntry(env, request, aa);
        if (entry) return entry;
    }
    return null;
}

// 词条 → 精简的翻译结果
function brief(entry) {
    return { aa: entry.aa, zh: entry.zh, en: entry.en };
}

/* ───────────────── 路由 ───────────────── */

export async function handleDict(request, env, url, path, method) {
    if (!path.startsWith("/dict")) return null;

    if (!env.ASSETS) {
        return json({ error: "assets_not_configured", hint: "wrangler.jsonc 里需要配置 assets.directory" }, 501);
    }

    // 允许两种写法：/api/dict/tozh?q=Aricay  或  /api/dict/tozh/Aricay
    const KNOWN = ["tozh", "toen", "zhtoaa", "entoaa", "lookup"];
    const segments = path.split("/").filter(Boolean); // ["dict", "tozh", "Aricay"]
    let routePath = path;
    let pathQuery = "";
    if (segments.length > 2 && KNOWN.includes(segments[1])) {
        routePath = `/${segments.slice(0, 2).join("/")}`;
        try {
            pathQuery = decodeURIComponent(segments.slice(2).join("/"));
        } catch {
            pathQuery = segments.slice(2).join("/");
        }
    }

    const q =
        url.searchParams.get("q") ??
        url.searchParams.get("word") ??
        url.searchParams.get("text") ??
        pathQuery;

    switch (`${method} ${routePath}`) {
        // aä → 中文
        case "GET /dict/tozh": {
            if (!q) return json({ error: "missing_q", hint: "用法：/api/dict/tozh?q=Aricay" }, 400);
            const index = await loadIndex(env, request);
            const entry = await resolveEntry(env, request, index, q);
            if (!entry) return json({ ok: false, error: "not_found", from: "aa", to: "zh", q }, 404);
            return json({
                ok: true,
                from: "aa",
                to: "zh",
                q,
                count: entry.zh ? 1 : 0,
                results: entry.zh ? [entry.zh] : [],
                entry: brief(entry),
            });
        }

        // aä → 英文
        case "GET /dict/toen": {
            if (!q) return json({ error: "missing_q", hint: "用法：/api/dict/toen?q=Aricay" }, 400);
            const index = await loadIndex(env, request);
            const entry = await resolveEntry(env, request, index, q);
            if (!entry) return json({ ok: false, error: "not_found", from: "aa", to: "en", q }, 404);
            return json({
                ok: true,
                from: "aa",
                to: "en",
                q,
                count: entry.en ? 1 : 0,
                results: entry.en ? [entry.en] : [],
                entry: brief(entry),
            });
        }

        // 中文 → aä（一个中文可能对应多个 aä 词，所以返回列表）
        case "GET /dict/zhtoaa": {
            if (!q) return json({ error: "missing_q", hint: "用法：/api/dict/zhtoaa?q=你" }, 400);
            const index = await loadIndex(env, request);
            if (!index) return indexMissing();
            const words = index.zh?.[q] ?? [];
            return await respondReverse(env, request, words, "zh", "aa", q);
        }

        // 英文 → aä（英文不区分大小写）
        case "GET /dict/entoaa": {
            if (!q) return json({ error: "missing_q", hint: "用法：/api/dict/entoaa?q=you" }, 400);
            const index = await loadIndex(env, request);
            if (!index) return indexMissing();
            const words = index.en?.[q.toLowerCase()] ?? [];
            return await respondReverse(env, request, words, "en", "aa", q);
        }

        // 查完整词条
        case "GET /dict/lookup": {
            if (!q) return json({ error: "missing_q", hint: "用法：/api/dict/lookup?q=Aricay" }, 400);
            const index = await loadIndex(env, request);
            const entry = await resolveEntry(env, request, index, q);
            if (!entry) return json({ ok: false, found: false, error: "not_found", q }, 404);
            return json({ ok: true, found: true, q, entry });
        }

        // 词条数量
        case "GET /dict/stats": {
            const index = await loadIndex(env, request);
            if (!index) return indexMissing();
            return json({
                count: index.count ?? index.aa?.length ?? 0,
                generated_at: index.generated_at ?? null,
                note: "索引由 public/dict/build_index.py 生成",
            });
        }

        default:
            return json(
                {
                    error: "not_found",
                    routes: [
                        "GET /api/dict/tozh?q=Aricay     aä → 中文",
                        "GET /api/dict/toen?q=Aricay     aä → 英文",
                        "GET /api/dict/zhtoaa?q=你        中文 → aä",
                        "GET /api/dict/entoaa?q=you       英文 → aä",
                        "GET /api/dict/lookup?q=Aricay   完整词条",
                        "GET /api/dict/stats             词条数量",
                    ],
                },
                404,
            );
    }
}

// 反查统一响应：把词逐个读成完整词条
async function respondReverse(env, request, words, from, to, q) {
    if (!words.length) {
        return json({ ok: false, error: "not_found", from, to, q }, 404);
    }

    const results = [];
    for (const aa of words) {
        const entry = await readEntry(env, request, aa);
        if (entry) results.push(brief(entry));
    }

    return json({
        ok: true,
        from,
        to,
        q,
        count: results.length,
        // 把要的字段单独列出来，前端不用再挑
        results: results.map((r) => r.aa),
        entries: results,
    });
}

function indexMissing() {
    return json(
        {
            error: "index_missing",
            hint: "先运行 python worker/public/dict/build_index.py 生成 public/dict/index.json",
        },
        501,
    );
}
