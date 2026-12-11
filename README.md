# Arica Älobheh

由 **Cloudflare Workers** 托管的站点 + API，域名 `aad.caldson.us.ci`。

```
Arica Älobheh/
├─ CNAME              # ← GitHub Pages 的自定义域文件，切换到 Worker 时要删掉
├─ README.md          # 本文件
└─ worker/           # ← Worker 项目，所有部署命令都在这个目录里跑
   ├─ wrangler.jsonc  # Worker 配置（名字、静态目录、域名、绑定）
   ├─ .env            # CLOUDFLARE_API_TOKEN（不进 git）
   ├─ src/index.js    # API 代码：/api/* 的路由
   └─ public/         # 静态站点根目录，直接访问的文件都放这里
```

## 部署

```powershell
cd "C:\Users\minec\Desktop\项目\GitHub\Arica Älobheh\worker"
npx wrangler deploy
```

token 已经在 `worker/.env` 里（`CLOUDFLARE_API_TOKEN=cfut_...`），不用每次输入。

> `*.workers.dev` 域名在多数国内网络不可达（连接超时），**不要用它判断部署成败**，
> 一切以 `npx wrangler deploy` 的命令输出为准，验证直接访问 `aad.caldson.us.ci`。

本地开发：

```powershell
npm run dev        # http://localhost:8787
```

## 切换域名（一次性操作）

`aad.caldson.us.ci` 目前还是 **GitHub Pages** 的自定义域，要让 Worker 接管必须按顺序做：

1. 删掉仓库根目录的 `CNAME` 文件（内容就是 `aad.caldson.us.ci`），并 push；
2. GitHub 仓库 **Settings → Pages** → 移除 Custom domain（或 Unpublish）；
3. Cloudflare **DNS** → 删除 `aad` 那条 `CNAME → caldson.github.io`；
4. `npx wrangler deploy`（在 `worker/` 目录里）。

第 4 步时 Cloudflare 会自动为 `aad.caldson.us.ci` 创建 DNS 记录并签发证书，1～3 分钟生效。
**不要**自己先去 DNS 面板建这条记录 —— 已存在 CNAME 时 Custom Domain 会创建失败。

回滚：把 `aad` 的 DNS 改回 `CNAME → caldson.github.io`（橙云），GitHub Pages 重新设置自定义域即可。

验证：

```powershell
node -e "fetch('https://aad.caldson.us.ci/api/hello').then(r=>r.json()).then(j=>console.log(j))"
```

## API

`src/index.js` 里已有最小实现：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/hello` | 冒烟测试，返回站点名 / 时间 / 机房 |
| POST | `/api/echo` | 回显 JSON 请求体 |
| GET | `/api/kv?key=test` | 读 KV（未绑定时返回 501） |
| PUT | `/api/kv?key=test` | 写 KV |

浏览器里可以打开 `aad.caldson.us.ci/api-demo.html` 点按钮试。
同源调用直接写相对路径：

```js
const data = await fetch("/api/hello").then(r => r.json());
```

### 数据存哪

绑定前先在面板建资源，再把 id/name 填进 `wrangler.jsonc`（文件里有注释好的模板）：

| 需求 | 用 | 特点 |
|---|---|---|
| 配置、开关、缓存 | **KV** | 读快；写入全球同步有约 1 分钟延迟 |
| 用户、文章、评论 | **D1** | SQLite + SQL |
| 图片、附件、上传 | **R2** | 免 10 GB，出站不收费 |
| 实时/强一致计数 | **Durable Objects** | 按请求 + 时长计费 |

### 密钥

```powershell
npx wrangler secret put API_KEY      # 线上
# 本地写在 .dev.vars（已在 .gitignore 里）
```

## 静态站点

`worker/public/` 就是站点根目录，`index.html` 是入口。
静态文件由 Cloudflare 边缘直接服务，**不计 Worker 请求额度**，只有 `/api/*` 才进代码。

可选的静态站能力（放 `public/` 根目录）：

- `public/_headers`：统一设置 CSP、HSTS、缓存头
- `public/_redirects`：301 / 路径重写，例如 `/old  /new  301`

## 改成从 GitHub 自动部署（可选）

- **Workers Builds**：面板 → Workers & Pages → `arica-alobheh` → Settings → Builds → 连接仓库，
  Root directory 填 `worker`，Build command 留空，Deploy command 保持 `npx wrangler deploy`。
  注意面板里的 Worker 名必须和 `wrangler.jsonc` 的 `name` 完全一致。
- **GitHub Actions**：`cloudflare/wrangler-action@v3`，`workingDirectory: worker`，secrets 放
  `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`。

## 常用命令

```powershell
npm run dev          # 本地开发
npm run deploy       # 部署
npm run dry-run      # 只打包检查，不上传
npx wrangler tail    # 实时日志
npx wrangler deployments list
npx wrangler rollback <version-id>
```
