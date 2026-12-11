// Worker 入口：/api/* 走这里的代码，其余请求交给 public/ 里的静态文件。
// 纯静态站其实可以删掉 main / src，只留 assets —— 想加接口时再放回来。
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/hello") {
      return Response.json({
        ok: true,
        site: "arica-alobheh",
        time: new Date().toISOString(),
      });
    }

    return env.ASSETS.fetch(request);
  },
};
