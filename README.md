# blogonCF

[![CI](https://github.com/louis16s/blogonCF/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/louis16s/blogonCF/actions/workflows/ci.yml) [![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

用 Notion 写作，在 Cloudflare Workers 上发布。首页按分类展示文章，正文和子页面在本站显示，密码由 Worker 校验。D1 保存公开内容索引、预览和限流记录，无需单独配置 KV 或 R2。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Flouis16s%2FblogonCF.git)

[示例站](https://530555.xyz) · [快速部署](#一键部署) · [Notion 字段](#notion-数据库约定) · [配置中心](#配置中心) · [本地开发](#本地开发) · [常见问题](#常见问题) · [版本记录](CHANGELOG.md)

- **阅读**　保留 Notion 的标题层级、块样式、公式、媒体和子数据库。长文接近末尾时自动续读，侧栏目录可直接跳转。
- **发现**　支持全文搜索、词云、城市列表、站点 RSS 和外部 RSS 聚合。
- **外观**　从 Notion 设置标题、头像、标签页图标、明暗主题、首页相机动画和页脚短句。

## 一键部署

### 准备 Notion

1. 创建一个有读取权限的 Notion 内部集成，把文章数据库连接到该集成。博客无需修改 Notion 原文。
2. 按[字段表](#notion-数据库约定)建库，添加一篇测试文章。把 `type` 设为 `Post`，`status` 设为 `Published`，`slug` 填 `hello`，设置日期并写一段正文。
3. 在数据库设置的 **Manage data sources → Copy data source ID** 复制内容数据源 ID。数据库地址里的页面 ID 和视图参数 `v` 都可能与它不同。[Notion 数据源说明](https://developers.notion.com/guides/get-started/upgrade-guide-2025-09-03)

| Worker 绑定 | 填写内容 |
| --- | --- |
| `NOTION_TOKEN` | **必填，Secret**。Notion 内部集成令牌，只在 Worker 端使用 |
| `NOTION_DATA_SOURCE_ID` | **必填**。文章数据库的 Data Source ID |
| `NOTION_CONFIG_DATA_SOURCE_ID` | 可选。独立[配置中心](#配置中心)的数据源 ID，需连接同一个集成 |
| `SITE_URL` | 可选。正式站点地址，如 `https://blog.example.com`，用于 RSS 和站点地图等绝对链接 |

首次部署可只填前两项。未使用的可选项留空，移除示例占位值。请勿将真实令牌写入 `wrangler.jsonc`、`.env.example`、Git 提交或 Issue。

### 网页部署

1. 点击上面的 **Deploy to Cloudflare**，选择账号和 Git 仓库，按提示填写绑定。确认 D1 的绑定名为 `DB`。
2. 使用仓库根目录，核对构建命令 `pnpm run build` 和部署命令 `pnpm run deploy`。后者会先执行 D1 迁移。如果控制台要求指定 Node.js，请使用 **22.19.0 或更新的 22.x**。
3. 部署成功后[配置访问地址](#配置访问地址)，再验证首页与 `/blog/hello`。

[Cloudflare 部署按钮](https://developers.cloudflare.com/workers/platform/deploy-buttons/)会根据模板准备资源。如果页面显示“无法获取存储库内容”，检查 GitHub App 对仓库的访问权限，或用下面的命令行方式直接下载仓库。

### 命令行部署

本版本的 Wrangler 和 Miniflare 要求 **Node.js 22.19.0** 或更高版本。建议使用最新的 22.x 和 [`package.json`](package.json) 指定的 **pnpm 11.9.0**。已有本地仓库时，在项目根目录执行最后两条命令即可。

```bash
git clone --depth 1 https://github.com/louis16s/blogonCF.git my-blog
cd my-blog
pnpm install --frozen-lockfile
pnpm run setup:cloudflare
```

向导会询问 Worker 名称、可选站点地址和两个 Data Source ID。确认账号与名称后，它将创建或复用 D1、写入 `wrangler.jsonc`、构建并发布。已有 Worker 时，务必在提示里输入现有名称。最后在 Wrangler 的交互提示中输入 `NOTION_TOKEN`。向导会改写当前目录的配置，提交前请检查 `git diff -- wrangler.jsonc`。

### 配置访问地址

模板默认关闭 `workers.dev` 和预览网址。**发布成功后还需要一个访问入口**。

- 正式站点在 Worker 的 **Settings → Domains & Routes → Add → Custom Domain** 中绑定由 Cloudflare 托管的域名。配置 `SITE_URL` 后，RSS 和站点地图会使用该地址。
- 只想用 `workers.dev` 试用时，在自己的 `wrangler.jsonc` 中将 `workers_dev` 改为 `true` 并重新部署。详见 [Cloudflare 路由说明](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)。

打开首页，确认有测试文章。访问 `/blog/hello` 应能读到正文，`/sitemap.xml` 应显示站点地图。启用站点 RSS 后可检查 `/rss.xml`。

## 手动部署

已有 Worker 或 D1 时，先按照[命令行部署](#命令行部署)下载仓库并安装依赖，跳过向导，改用以下步骤。

```bash
pnpm exec wrangler login
pnpm run cloudflare:auth
```

1. 在 [`wrangler.jsonc`](wrangler.jsonc) 中确认 `name` 与目标 Worker 完全一致，模板名为 `blogoncf`。已有 D1 时填入其名称和 `database_id`。新建时运行 `pnpm exec wrangler d1 create blogincf-rate-limit`，将返回值填入 `d1_databases[0].database_id`，保留 `binding` 为 `DB`。
2. 在 `vars` 中设置数据源 ID 和站点地址，或在控制台配置。模板启用了 `keep_vars`，配置文件中的同名值仍会覆盖控制台值。
3. 按下列顺序构建、校验并发布。新站可在 Worker 创建后设置 Secret，已有站点无需重复输入有效的令牌。

```bash
pnpm test
pnpm run deploy
pnpm exec wrangler secret put NOTION_TOKEN --config wrangler.jsonc
```

`pnpm test` 包含构建，`pnpm run deploy` 复用该产物。后续更新可直接运行 `pnpm run release`，完成构建、认证检查、远程 D1 迁移和发布。部署前确认当前 Cloudflare 账号与 D1 绑定无误。

## Notion 数据库约定

请按下表设置属性名和类型，特别是用于筛选的 `type`、`status` 和用于排序的 `date`。`type` 和 `status` 都使用单选 Select。每个可读页面使用唯一的 `slug`，文章 `hello` 的站内路径是 `/blog/hello`。

| 字段 | 类型 | 用途 |
| --- | --- | --- |
| `title` | Title | 标题 |
| `type` | Select | `Post`、`Page`、`Link` 或 `Notice` |
| `status` | Select | 只有 `Published` 对外可见 |
| `slug` | Rich text | 文章/页面路径，或 Link 的跳转地址 |
| `summary` | Rich text | 摘要。其中的 Notion 超链接也可作为跳转目标 |
| `category` | Select | 文章分类 |
| `tags` | Multi-select | 文章标签 |
| `date` | Date | 发布时间和排序 |
| `password` | Rich text | 非空时启用密码保护 |

### 内容类型

- 文章使用 `Post + Published`
- 独立内容页使用 `Page + Published`
- 外部小工具使用 `Link + Published`，目标可写在 URL 属性、`slug` 的文字链接或其他带链接的富文本属性中
- “关于我”可使用 `me` slug，会映射到 `/about`
- 其余页面使用 `/page/{slug}`
- 标题或 slug 为 `RSS` 的 Page 会映射到 `/rss.xml`

### 资讯页聚合外部 RSS

新建一个已发布的 `Page`，标题包含“资讯”或 `slug` 设为 `links`、`news`。在正文中插入 **Bookmark（书签）**，每个书签填写一个订阅源地址。每页最多聚合 8 个来源。

```text
https://example.com/feed.xml
https://example.org/rss
```

本站会在该页面下方自动渲染订阅动态的标题、来源、日期和摘要。文章仍在原站点打开。RSS 2.0 和 Atom 都可用。无效链接会被静默跳过，不影响 Notion 正文显示。本地、内网和非 `http(s)` 地址会被拒绝。订阅结果写入 D1，并由每小时的 Cron Trigger 刷新。源站短暂失败时会回退到最近一次成功结果。

如果只想保留聚合结果，可用两行独立的标记包住书签。

```text
------[hide]------
https://example.com/feed.xml
------[hide]------
```

Notion 自动转换出的 `———[hide]———` 也会被识别。标记和中间内容不会渲染，但 Worker 仍会读取其中的 RSS 地址。该标记只控制显示，避免在其中存放私密内容。

## 配置中心

公共接口只读取白名单项，避免把配置数据库中的其他字段暴露给访客。配置数据库建议包含 `配置名`（Title）、`配置值`（Rich text）、`备注`（Rich text）、`启用`（Checkbox）、`类型`（Select，取值 `Config` 或 `Link`）、`链接`（URL）、`分组`（Select）和 `排序`（Number）。推荐按 `排序` 升序显示。

| 分组 | 配置项 | 作用 |
| --- | --- | --- |
| 01 · 站点身份 | `SITE_TITLE`、`SITE_DESCRIPTION`、`SITE_LANGUAGE` | 站点标题、搜索/分享描述与语言代码 |
| 01 · 站点身份 | `AUTHOR`、`SINCE` | 作者和创始年份 |
| 02 · 品牌资源 | `FAVICON_URL`、`AVATAR_URL`、`OG_IMAGE_URL` | 标签页图标、侧栏头像和分享卡片图片。优先读取同一行“图片”列，文本地址仅用于兼容旧配置 |
| 03 · 内容功能 | `WORD_CLOUD_ENABLED`、`CATEGORIES_ENABLED`、`RSS_ENABLED`、`SEARCH_ENABLED` | 词云、分类、RSS 与全文搜索开关 |
| 03 · 内容功能 | `TOOLS_DEFAULT_OPEN`、`CATEGORIES_DEFAULT_OPEN` | 访客没有保存过偏好时，侧栏分组是否默认展开 |
| 03 · 内容功能 | `TOC_DEFAULT_STATE` | 目录默认状态可选 `auto`、`open` 或 `closed`。长目录在 `auto` 下默认折叠 |
| 03 · 内容功能 | `DATABASE_PUBLIC_FIELDS` | 子数据库允许公开的字段名，以逗号或换行分隔。未配置时只公开标题，避免泄露 Notion 视图中隐藏的底层属性 |
| 04 · 主题配色 | `THEME_MODE` | 默认主题可选 `system`、`light` 或 `dark` |
| 04 · 主题配色 | `THEME_PRESET` | 配色预设可选 `warm`、`neutral`、`forest` 或 `ocean` |
| 04 · 主题配色 | `THEME_TOGGLE_ENABLED` | 是否允许访客切换明暗主题 |
| 04 · 主题配色 | `LIGHT_BACKGROUND`、`LIGHT_SURFACE`、`LIGHT_TEXT`、`LIGHT_ACCENT` | 可选的浅色主题覆盖色，只接受完整的 `#RRGGBB` |
| 04 · 主题配色 | `DARK_BACKGROUND`、`DARK_SURFACE`、`DARK_TEXT`、`DARK_ACCENT` | 可选的深色主题覆盖色，只接受完整的 `#RRGGBB` |
| 05 · 首页 | `POST_COUNT_TEXT` | 文章数量文案，使用 `{count}` 作为数量占位符 |
| 05 · 首页 | `INTRO_ENABLED`、`INTRO_SOUND_ENABLED`、`INTRO_TITLE`、`INTRO_SUBTITLE` | 首页开屏动画与文字。音效默认关闭，设为 true 后访客可点击开启 |
| 06 · 页脚与链接 | `FOOTER_CREDIT`、`FOOTER_QUOTES` | 页脚来源说明和随机短句。每行短句以 `主句｜副句` 保存 |
| 06 · 页脚与链接 | `REPOSITORY_URL` | 侧栏项目仓库地址，仅接受 GitHub HTTPS 仓库链接 |
| 99 · 高级设置 | `NOTION_DATA_SOURCE_ID` | 文章/Page/Link 数据源 ID。启用后优先于 Worker 的同名普通变量 |

配置项需要勾选 `启用`。布尔开关建议填写 `true` 或 `false`。年份会从文本中提取四位数。未配置、未启用或格式不合法时使用安全默认值。自定义颜色优先于配色预设，因此通常只需修改 `THEME_PRESET`。需要精调时再启用单项颜色覆盖。

配置数据源可增加一个 `图片`（Files & media）属性。为 `FAVICON_URL`、`AVATAR_URL` 或 `OG_IMAGE_URL` 直接上传一张图片后，Worker 会提供稳定的站内图片地址，并在每次缓存更新时重新解析 Notion 的临时文件链接。地址会附带该配置行的编辑版本，因此更换图片后不会继续命中浏览器中的旧文件。更换图片只需替换该行文件，无需复制 URL。图片属性优先于 `配置值` 和 `链接`。移除图片后自动回退到原有地址配置。

**首页公告**　在内容数据库创建一条 `type = Notice`、`status = Published` 的记录，用 `title` 写公告主句、`summary` 写副句。页面 Emoji 会显示为公告图标。存在多条公告时只展示 `date` 最新的一条。没有已发布 Notice 时首页不显示公告区域。

**导航链接**　在配置数据源把 `类型` 设为 `Link`，`配置名` 填显示名称，`链接` 填 HTTPS 或站内路径，`备注` 填副标题并勾选 `启用`。这些链接会与内容数据库中的 `Link + Published` 合并并按目标去重。

**凭据**　Worker 读取配置中心前就需要 `NOTION_TOKEN` 和 `NOTION_CONFIG_DATA_SOURCE_ID`。令牌保存在 Worker Secret，配置数据源 ID 使用 Worker 变量。

例如，创建 `SITE_TITLE`、`THEME_PRESET`、`INTRO_ENABLED` 三行，依次填入自己的站名、`forest`、`false`，勾选启用。刷新配置后站点会使用新标题和 `forest` 配色，进入首页时跳过开屏动画。

## 本地开发

使用仓库锁定的 pnpm 版本。Node.js 22 已安装 Corepack 时可在项目根目录运行 `corepack enable`。检查 `node --version` 和 `pnpm --version` 后执行以下命令。

```bash
pnpm install --frozen-lockfile
pnpm exec wrangler d1 migrations apply DB --local --config wrangler.jsonc
pnpm run dev
```

打开终端显示的本地地址。未配置 Notion 时，首页会提示“请先配置 Notion 内容源”。要预览真实内容，把 [`.env.example`](.env.example) 复制为 `.env`，填入测试数据源与令牌，清空未使用的占位值后重启。请将生产配置与测试环境分开。

### 提交前验证

在干净检出中运行下面的命令。测试使用本地数据和模拟请求，无需生产 Secret 或个人 Wrangler 配置。`pnpm test` 会先检查类型、构建生产产物，再运行 Node 测试。

```bash
pnpm run audit:ci
pnpm run lint
pnpm test
pnpm exec wrangler d1 migrations apply DB --local --config wrangler.jsonc
pnpm exec playwright install chromium
pnpm run test:e2e
```

- 首次在 Linux CI 中安装浏览器可使用 `pnpm exec playwright install --with-deps chromium`。升级 Playwright 后重新安装对应版本的 Chromium。浏览器测试自行启动 `127.0.0.1:43117`，运行前请保持该端口空闲。
- 只复查页面元数据时，先运行 `pnpm run build`，然后运行 `node --test tests/rendered-html.test.mjs`。浏览器测试覆盖桌面和移动端的开屏、目录、密码流程与词云交互。
- 用 `pnpm exec wrangler deploy --dry-run --config wrangler.jsonc` 检查生成的 Worker 和绑定。该命令不发布。检查账号使用 `pnpm run cloudflare:auth`，生成数据库迁移使用 `pnpm run db:generate`。

### 依赖维护

[Dependabot](.github/dependabot.yml) 在工作日按北京时间 08:15 检查 npm 依赖，每周检查 GitHub Actions。开发和运行依赖分组更新，主版本升级单独评估。

[自动合并](.github/workflows/merge-patches.yml) 仅处理同仓库 Dependabot 的 npm **补丁** PR。要求单个已签名提交、只变更 `package.json` 和 `pnpm-lock.yaml`、直接依赖为精确稳定补丁、锁文件变动通过策略检查，且[完整 CI](.github/workflows/ci.yml) 测试过的提交与 `main` 基线都未改变。次版本、人工补充提交或涉及源码的更新均保留人工审核。

升级构建工具时，先核对它们的 Node.js 要求，再验证 SSR 标题、分享卡片、静态资源路径、D1 迁移和浏览器交互。检查开屏传输量时应保留浏览器缓存，区分网络下载与缓存命中。[Playwright 开启请求拦截会禁用 HTTP 缓存](https://playwright.dev/docs/api/class-page#page-route)。

[每日审计](.github/workflows/dependency-audit.yml) 计划于北京时间 07:37 检查完整依赖树，`main` 的依赖清单、锁文件或版本约束变动后也会立即复查。常规 CI 在高危、严重漏洞或审计异常时停止。

若主分支和多个 PR 同时报错，先比对公告编号。用 `pnpm why <包名>` 核对日志中的依赖路径，检查 [`pnpm-workspace.yaml`](pnpm-workspace.yaml) 的版本约束。修复间接依赖时，按受影响的主版本限定范围，执行 `pnpm install --lockfile-only` 更新锁文件，再运行 `pnpm install --frozen-lockfile` 与 `pnpm audit`。旧分支要同步修复后的 `main`，重跑旧提交仍会使用旧锁文件。

## 常见问题

| 现象 | 优先检查 |
| --- | --- |
| 部署成功，找不到访问链接 | 在 Worker 的 Domains & Routes 核对路由。模板默认关闭 `workers.dev`，见[配置访问地址](#配置访问地址) |
| 提示内容源未配置或暂时不可用 | 核对 Worker 的 `NOTION_TOKEN`、数据源 ID 及集成授权。在配置中心启用的 `NOTION_DATA_SOURCE_ID` 优先于同名 Worker 变量 |
| 首页空白或文章链接打不开 | 按[字段表](#notion-数据库约定)核对大小写和字段类型，确认 `date` 列存在，文章状态为 `Published`，`slug` 唯一 |
| 搜索或词云还没有新文章 | 查看 `DB` 绑定、迁移和定时触发器。公开正文索引每 15 分钟同步，密码文章正文不参与 |
| 密码正确却无法进入子页面 | 检查 D1 迁移、HTTPS 和当前域名的 Cookie。会话绑定根页面，更改密码后须重新解锁 |
| 替换图标后仍显示旧图 | 确认配置行已启用且文件上传在“图片”列。等待公共配置的 5 分钟缓存刷新，再检查浏览器标签 |
| CI 报找不到 Chromium 或构建产物 | 按[提交前验证](#提交前验证)执行安装与构建，确保 Playwright 与当前锁文件一致 |

## 数据与性能架构

访客请求由 Worker 处理。Notion 保存原文，D1 保存公开文章索引、目录进度、外部订阅快照和限流记录。私密正文不进入共享缓存。站点没有强制的 KV 或 R2 依赖。

| 路径 | 读取与缓存 |
| --- | --- |
| 首页与导航 | Worker 并行读取公开文章、链接和公共配置，服务端生成 HTML。优先复用内存和边缘缓存，文章页可复用导航与文章数 |
| 长文与目录 | 首批读取最多 300 个顶层块，后续接近末尾时自动加载。上游响应较快的轻量文本可扩到 600 块。短文直接生成目录，长文独立索引，正文和目录共享同时发出的相同请求 |
| 子页面与子数据库 | 切换页面时保留已打开的共同上级，取消已离开页面的续读。图标查询被限流时保留标题和入口，子数据库分页失败时可重试 |
| 图片与媒体 | 图集预留空间，接近可视区域时加载。先检查文章和块的访问权限，再解析临时文件地址。配置 Cloudflare Images 时优先在 Worker 转换 HEIC |
| 搜索与词云 | 优先使用 D1 的 `content_index`。用短期元数据快照核对可公开页面，密码正文、标签和代码块不会进入词云。词云界面、公式与 HEIC 解码按需加载 |
| 静态资源 | Assets 优先处理带内容哈希的脚本与样式，浏览器缓存一年。公开配置图片带编辑版本，边缘缓存 5 分钟，浏览器缓存 1 天。小图标可在后续文档中复用 |

**同步时间**　一个 Cron Trigger 每 15 分钟增量同步。查询窗口向前重叠 5 分钟，整轮成功后才推进游标。只有版本变化或需要补齐索引的文章才重新读取正文。每小时整点刷新外部 RSS，每天 UTC 03:15 全量对账并清理过期限流记录。归档和删除的索引清理可能要等到下一次对账。

**用量控制**　关闭搜索或词云后，对应接口跳过正文索引读取。首页和文章没有定时轮询。正文、目录、搜索、词云和文章媒体使用 `no-store`，打开文章时检查当前发布状态和密码。遇到短期限流时，阅读器按响应提示重试，密码提交不会自动重发。应用内缓存可以节省 Notion 和 D1 读取，动态请求到达 Worker 后仍会占用请求额度。[Cloudflare 计费说明](https://developers.cloudflare.com/workers/platform/pricing/)

**城市数据**　城市列表基于 [GeoNames](https://www.geonames.org/) 的 `cities15000`（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，快照 2026-11-05），收录首都、一级行政中心、人口不少于 25 万的城市及部分别名。简繁别名来自 [OpenCC](https://github.com/BYVoid/OpenCC)（[Apache-2.0](licenses/OpenCC-Apache-2.0.txt)）。仅匹配公开文章标题与正文，可能存在同名误识和遗漏。更新数据时运行 `node scripts/update-city-data.mjs /path/to/cities15000.txt /path/to/TSCharacters.txt`。

## 版本与发布

- 版本号采用 `MAJOR.MINOR.PATCH`。兼容功能迭代提升 MINOR，兼容修复提升 PATCH，破坏性变更提升 MAJOR。
- 每次发布先在 [CHANGELOG.md](CHANGELOG.md) 记录用户可见变化，再同步更新 `package.json` 版本号。Git 标签使用 `v` 前缀，例如 `v1.1.0`。
- Cloudflare Worker 发布由 `pnpm run release` 执行构建、D1 迁移和部署。部署完成后可在 Cloudflare Dashboard 的 Deployments 中查看版本 ID，并使用上一部署版本即时回滚。
- D1 结构变化必须采用新的向前兼容迁移。先部署兼容代码，再逐步清理旧结构，避免 Worker 回滚时读不到字段。

## 安全设计

- 密码文章在校验成功前不会读取或返回正文块。成功后使用按文章隔离、短期有效的 HttpOnly 会话，密码不会在子页面请求中反复传输
- D1 对失败尝试做时间窗限流
- Notion 图片、视频、音频、PDF 与附件统一使用短期、版本绑定的站内地址。每次读取重新验证根页面、所属页面、块父链、发布状态和密码会话，再解析临时源地址
- 外部 RSS 只从已发布资讯页中的 `http(s)` 链接读取，并拒绝本机与私网地址
- 导航只接受 `http(s)` 或站内绝对路径，拒绝 `javascript:` 等危险协议
- 富文本和媒体地址在 Worker 规范化层过滤危险协议。HTML 响应附带 CSP、权限策略和防嗅探响应头
- 公共站点配置采用显式字段白名单
- 面向访客的内容查询只公开 `Published` 页面。增量同步会检查最近编辑记录的类型与发布状态，以便从公开索引移除草稿。只有 `Post + Published` 进入文章搜索索引。

发现安全问题请阅读 [SECURITY.md](SECURITY.md)，不要在公开 Issue 中粘贴令牌或未公开文章。

## 项目结构

```text
app/        页面、组件与样式
server/     服务端渲染期间共享的单次请求数据
scripts/    初始化、依赖审计与维护工具
worker/     Cloudflare Worker 路由、带超时重试的 Notion 客户端、元数据聚合、外部抓取和 Config 规范化模块
shared/     浏览器与 Worker 共用的纯逻辑
db/         D1 数据结构、公开内容索引、预览缓存与限流逻辑
drizzle/    D1 迁移
tests/      渲染、接口、密码和边界测试
public/     站点图标、开屏素材和分享图
.github/    持续集成与依赖更新配置
```

## 参与贡献

欢迎修复 Notion 块兼容、可访问性、性能和文档问题。提交前请运行 `pnpm test` 与 `pnpm lint`，详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## License

[MIT](LICENSE) © 2020–present louis16s。
