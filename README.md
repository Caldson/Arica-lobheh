# Arica Älobheh

由 **Cloudflare Workers（Static Assets）** 托管的站点。不需要 GitHub Pages —— 仓库负责源码，`npx wrangler deploy` 负责发布。

## 结构

```
wrangler.jsonc    # Worker 配置（名字、静态目录、域名）
src/index.js      # Worker 代码（目前只有 /api/hello 示例）
public/           # 静态站点根目录，直接访问的 HTML/CSS/JS/图片都放这里
```

## 第一次部署

```powershell
npm install
npx wrangler login          # 浏览器授权
npx wrangler deploy         # 先发布到 arica-alobheh.<你的子域>.workers.dev
```

打开命令输出的 `*.workers.dev` 地址，应该能看到起始页和 `/api/hello`。
本地调试用 `npm run dev`（http://localhost:8787）。

## 接上自己的域名

1. 主机名是 `aad.caldson.us.ci`。它现在指向 GitHub Pages（CNAME → `Caldson.github.io`，橙云代理），
   要让 Worker 接管，必须先把这条 hostname 释放出来：
   - GitHub 仓库 **Settings → Pages → Custom domain** 里移除 `aad.caldson.us.ci`；
   - Cloudflare **DNS** 里删除 `aad` 那条 CNAME。
2. 在 `wrangler.jsonc` 的 `routes` 里取消注释：

   ```jsonc
   "routes": [
     { "pattern": "aad.caldson.us.ci", "custom_domain": true }
   ]
   ```

3. `npx wrangler deploy`。

Cloudflare 会自动创建 DNS 记录并签发证书（通常几分钟内生效）。
**不要**在 DNS 面板手工建这个 hostname 的 CNAME —— 已存在 CNAME 时 Custom Domain 会创建失败。

验证：

```powershell
curl -I https://aad.caldson.us.ci     # 应看到 cf-ray 响应头
npx wrangler tail                     # 实时看请求日志
```

## 换成自己的站点

把 `public/` 里的文件替换成你的站点即可（`public/index.html` 是入口）。
纯静态站可以直接删掉 `src/index.js` 和 `wrangler.jsonc` 里的 `main` 字段；
想加接口/鉴权/重定向时再放回来。

可选的静态站能力（放在 `public/` 根目录）：

- `public/_headers`：统一设置 CSP、HSTS、缓存头
- `public/_redirects`：301 / 路径重写，例如 ` /old  /new  301`

## 发布到 GitHub（可选，用于自动部署）

GitHub Desktop 里点 **Publish repository**，然后二选一：

- **Workers Builds**（推荐）：Cloudflare 面板 → Workers & Pages → 选 `arica-alobheh` → Settings → Builds → 连接仓库，
  Build command 留空，Deploy command 保持 `npx wrangler deploy`。之后 push 即部署，PR 还有预览地址。
  注意面板里的 Worker 名字必须和 `wrangler.jsonc` 的 `name` 完全一致。
- **GitHub Actions**：用 `cloudflare/wrangler-action@v3`，secrets 放 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`。

## 常用命令

```powershell
npm run dev                  # 本地开发
npm run deploy               # 部署
npm run dry-run              # 只打包检查，不上传
npx wrangler tail            # 实时日志
npx wrangler deployments list
npx wrangler rollback <version-id>
```
