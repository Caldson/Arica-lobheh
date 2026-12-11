// 词典 API —— 数据存在 Cloudflare KV（免费额度内），不连任何数据库
//
// KV 里的布局（key → value 都是字符串，对象用 JSON 存）：
//   dict:word:kala      → {"word":"kala","zh":["水"],"pos":"n.","defs":[...],...}   一个词条
//   dict:zh:水          → {"words":["kala","wela"]}                                反查索引（中文→词）
//   dict:meta           → {"updated_at":"...","count":123}                         统计
//
// 三个核心操作就是：env.KV.put() / env.KV.get() / env.KV.delete()

import { json } from "./http.js";

const WORD_PREFIX = "dict:word:";
const ZH_PREFIX = "dict:zh:";
const META_KEY = "dict:meta";

/* ───────── 小工具 ───────── */

// 词条 key 统一小写、去空格，保证 "Kala" 和 "kala" 查到同一个词
function norm(word) {
  return String(word).trim().toLowerCase();
}

function entryKey(word) {
  return WORD_PREFIX + norm(word);
}

function zhKey(zh) {
  return ZH_PREFIX + String(zh).trim();
}

function bearerToken(request) {
  const header = request.headers.get("Authorization") ?? "";
  const m = header.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

// 写操作要管理员令牌。令牌存在环境变量 ADMIN_TOKEN 里（wrangler secret put ADMIN_TOKEN）
function checkAdmin(request, env) {
  if (!env.ADMIN_TOKEN) {
    return json(
      { error: "admin_token_not_configured", hint: "运行 npx wrangler secret put ADMIN_TOKEN 设置写权限令牌" },
      501,
    );
  }
  if (bearerToken(request) !== env.ADMIN_TOKEN) {
    return json({ error: "unauthorized", hint: "请求头需要 Authorization: Bearer <ADMIN_TOKEN>" }, 401);
  }
  return null; // null = 通过
}

// 校验并规整一个词条（新增/导入共用）
function normalizeEntry(raw) {
  if (!raw || typeof raw !== "object") return { error: "词条必须是对象" };

  const word = typeof raw.word === "string" ? raw.word.trim() : "";
  if (!word) return { error: "缺少 word 字段" };
  if (word.length > 64) return { error: "word 太长（最多 64 字符）" };

  const zhRaw = raw.zh ?? raw.translations ?? [];
  const zh = (Array.isArray(zhRaw) ? zhRaw : [zhRaw])
    .filter((x) => typeof x === "string" && x.trim())
    .map((x) => x.trim());
  if (!zh.length) return { error: "至少需要一个中文释义（zh 数组）" };

  const defsRaw = raw.defs ?? raw.meanings ?? [];
  const defs = (Array.isArray(defsRaw) ? defsRaw : [defsRaw])
    .filter((x) => typeof x === "string" && x.trim())
    .map((x) => x.trim());

  return {
    entry: {
      word,
      zh,
      pos: typeof raw.pos === "string" ? raw.pos.trim() : "",          // 词性
      ipa: typeof raw.ipa === "string" ? raw.ipa.trim() : "",          // 读音
      defs,                                                            // 详细释义
      examples: Array.isArray(raw.examples) ? raw.examples : [],        // 例句
      tags: Array.isArray(raw.tags) ? raw.tags : [],
      note: typeof raw.note === "string" ? raw.note : "",
      updated_at: new Date().toISOString(),
    },
  };
}

// 维护中文 → 词 的反查索引（一个中文可能对应多个词）
async function indexZh(env, word, zhList) {
  for (const zh of zhList) {
    const key = zhKey(zh);
    const prev = (await env.KV.get(key, "json")) ?? { words: [] };
    if (!prev.words.includes(word)) {
      prev.words.push(word);
      await env.KV.put(key, JSON.stringify(prev));
    }
  }
}

async function unindexZh(env, word, zhList) {
  for (const zh of zhList) {
    const key = zhKey(zh);
    const prev = await env.KV.get(key, "json");
    if (!prev?.words) continue;
    const words = prev.words.filter((w) => w !== word);
    if (words.length) await env.KV.put(key, JSON.stringify({ words }));
    else await env.KV.delete(key);
  }
}

async function bumpMeta(env, delta) {
  const meta = (await env.KV.get(META_KEY, "json")) ?? { count: 0 };
  meta.count = Math.max(0, (meta.count ?? 0) + delta);
  meta.updated_at = new Date().toISOString();
  await env.KV.put(META_KEY, JSON.stringify(meta));
}

// 真正保存一个词条（新增或更新都走这里）
async function saveEntry(env, entry) {
  const key = entryKey(entry.word);
  const old = await env.KV.get(key, "json");

  // 先写词条
  await env.KV.put(key, JSON.stringify(entry));

  // 中文释义变了，要同步反查索引
  const oldZh = old?.zh ?? [];
  const removed = oldZh.filter((z) => !entry.zh.includes(z));
  const added = entry.zh.filter((z) => !oldZh.includes(z));
  if (added.length) await indexZh(env, entry.word, added);
  if (removed.length) await unindexZh(env, entry.word, removed);

  // 新词才加计数
  if (!old) await bumpMeta(env, 1);

  return { created: !old };
}

/* ───────── 路由 ───────── */

export async function handleDict(request, env, url, path, method) {
  if (!path.startsWith("/dict")) return null;

  // 没绑定 KV 时明确告诉调用方
  if (!env.KV) {
    return json(
      {
        error: "kv_not_configured",
        hint: "先运行 npx wrangler kv namespace create ARICA_KV，把 id 填进 wrangler.jsonc 的 kv_namespaces",
      },
      501,
    );
  }

  switch (`${method} ${path}`) {
    // 查词（正查 + 反查）：GET /api/dict/lookup?q=kala   或  ?q=水
    case "GET /dict/lookup": {
      const q = url.searchParams.get("q");
      if (!q || !q.trim()) return json({ error: "missing_q", hint: "用法：/api/dict/lookup?q=kala" }, 400);

      // ① 先按词查
      let entry = await env.KV.get(entryKey(q), "json");
      let matchedBy = "word";

      // ② 查不到就按中文反查
      if (!entry) {
        const hit = await env.KV.get(zhKey(q), "json");
        if (hit?.words?.length) {
          entry = await env.KV.get(entryKey(hit.words[0]), "json");
          matchedBy = "zh";
        }
      }

      if (!entry) return json({ found: false, q, hint: "词库里没有这个词" }, 404);
      return json({ found: true, matchedBy, entry });
    }

    // 列表：GET /api/dict/list?limit=50&cursor=xxx
    case "GET /dict/list": {
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 50) || 50, 100);
      const cursor = url.searchParams.get("cursor") ?? undefined;

      const page = await env.KV.list({ prefix: WORD_PREFIX, limit, cursor });
      const words = [];
      for (const k of page.keys) {
        const entry = await env.KV.get(k.name, "json");
        if (entry) words.push({ word: entry.word, zh: entry.zh, pos: entry.pos });
      }
      return json({
        count: words.length,
        words,
        cursor: page.list_complete ? null : page.cursor,
      });
    }

    // 统计：GET /api/dict/stats
    case "GET /dict/stats": {
      const meta = (await env.KV.get(META_KEY, "json")) ?? { count: 0 };
      return json({ count: meta.count ?? 0, updated_at: meta.updated_at ?? null });
    }

    // 新增/更新词条：POST /api/dict   （需要管理员令牌）
    case "POST /dict": {
      const denied = checkAdmin(request, env);
      if (denied) return denied;

      const body = await request.json().catch(() => null);
      const { entry, error } = normalizeEntry(body);
      if (error) return json({ error: "invalid_entry", message: error }, 400);

      const { created } = await saveEntry(env, entry);
      return json({ ok: true, created, word: entry.word }, created ? 201 : 200);
    }

    // 删除词条：DELETE /api/dict?word=kala  （需要管理员令牌）
    case "DELETE /dict": {
      const denied = checkAdmin(request, env);
      if (denied) return denied;

      const word = url.searchParams.get("word");
      if (!word) return json({ error: "missing_word" }, 400);

      const key = entryKey(word);
      const old = await env.KV.get(key, "json");
      if (!old) return json({ error: "not_found", word }, 404);

      await env.KV.delete(key);
      await unindexZh(env, old.word, old.zh ?? []);
      await bumpMeta(env, -1);
      return json({ ok: true, deleted: old.word });
    }

    // 批量导入：POST /api/dict/import  body: { "entries": [ ... ] }   （需要管理员令牌）
    // ⚠️ 免费版 KV 每天只有 1000 次写，一次导入别太多条
    case "POST /dict/import": {
      const denied = checkAdmin(request, env);
      if (denied) return denied;

      const body = await request.json().catch(() => null);
      const list = Array.isArray(body) ? body : body?.entries;
      if (!Array.isArray(list)) return json({ error: "invalid_body", hint: '需要 { "entries": [...] }' }, 400);
      if (list.length > 200) {
        return json({ error: "too_many", hint: "一次最多 200 条（免费版每天 1000 次写）" }, 400);
      }

      const imported = [];
      const failed = [];
      for (const raw of list) {
        const { entry, error } = normalizeEntry(raw);
        if (error) {
          failed.push({ word: raw?.word ?? "(无)", error });
          continue;
        }
        await saveEntry(env, entry);
        imported.push(entry.word);
      }

      return json({ ok: true, imported: imported.length, failed: failed.length, words: imported, errors: failed });
    }

    // 打印 KV 里所有中文反查索引（调试用）
    case "GET /dict/zh": {
      const page = await env.KV.list({ prefix: ZH_PREFIX, limit: 100 });
      const items = [];
      for (const k of page.keys) {
        const v = await env.KV.get(k.name, "json");
        items.push({ zh: k.name.slice(ZH_PREFIX.length), words: v?.words ?? [] });
      }
      return json({ count: items.length, items });
    }

    default:
      return json(
        {
          error: "not_found",
          routes: [
            "GET    /api/dict/lookup?q=词或中文",
            "GET    /api/dict/list?limit=50",
            "GET    /api/dict/stats",
            "GET    /api/dict/zh",
            "POST   /api/dict            （管理员）新增/更新",
            "DELETE /api/dict?word=kala  （管理员）",
            "POST   /api/dict/import     （管理员）批量导入",
          ],
        },
        404,
      );
  }
}
