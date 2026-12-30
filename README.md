# blogonCF

用 Notion 写博客，由 Cloudflare Workers 渲染和发布。访客可以在站内阅读文章、独立页面和子页面，浏览分类、全文搜索和词云。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Flouis16s%2FblogonCF.git)

[线上示例](https://530555.xyz) · [部署](#一键部署) · [Notion 字段](#notion-数据库约定) · [配置中心](#配置中心) · [本地开发](#本地开发)

- 首页展示全部公开文章，支持分类、全文搜索、词云和城市列表。
- 支持 Notion 富文本、公式、媒体、子页面和子数据库。长文章分段加载，目录独立读取。Google 地图分享短链显示为地图卡片，其他嵌入内容保留原网页入口。
- 密码文章、独立页面、公告和外部工具链接均由 Notion 管理。
- 支持站点 RSS、外部 RSS 聚合、站点地图，以及适配移动端的明暗主题。

## 一键部署

部署前准备一个 Cloudflare 账号、一个 Notion 内部集成，以及博客数据库的 **Data Source ID**。将数据库连接到该集成，并确认至少有一条 `Post + Published` 记录。配置中心可以等站点上线后再添加。

### 网页部署

点击上方 **Deploy to Cloudflare**。Cloudflare 会复制公开仓库、创建 Worker、准备 D1，并在部署页面要求填写 Notion 配置。按钮使用完整、已编码的 `.git` 地址，避免 Dashboard 手工输入时的 URL 识别问题。

如果 Cloudflare 页面提示“无法获取存储库内容”，这通常是其 GitHub App 授权或 Git 接入层的问题，不代表仓库不可访问。可重新安装 Cloudflare Workers & Pages GitHub App，或直接使用下面不依赖 GitHub App 的官方 CLI 方式。

### 命令行部署

需要 Node.js 22.13.0 或更新版本，以及仓库 `packageManager` 字段指定的 pnpm 版本。第一条命令通过 Cloudflare 官方 C3 的 tar 模式下载公开模板，不经过 Dashboard 的 Git 克隆：

```bash
pnpm create cloudflare@latest my-blog --template github:louis16s/blogonCF --template-mode tar --no-agents --no-deploy --no-open --git
cd my-blog && pnpm setup:cloudflare
```

`setup:cloudflare` 只询问 Worker 名称、可选站点地址和两个 Notion Data Source ID，随后检查 Cloudflare 认证，创建或复用 D1，写入配置、构建并部署。未登录时按交互提示操作。最后按 Wrangler 提示粘贴一次 `NOTION_TOKEN` 即可。

网页部署时会显示以下配置：

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `NOTION_TOKEN` | Secret | 是 | Notion Integration 的内部集成密钥 |
| `NOTION_DATA_SOURCE_ID` | Variable | 是 | 博客数据库的 Data Source ID；缺失时站点会显示配置错误，不会尝试作者或示例数据库 |
| `NOTION_CONFIG_DATA_SOURCE_ID` | Variable | 可选 | 站点公共配置数据库的 Data Source ID |
| `SITE_URL` | Variable | 可选 | RSS 与站点地图使用的规范站点地址；未设置时使用当前请求域名 |

无论使用哪种方式，都要把文章数据库和可选的配置数据库共享给同一个 Notion Integration。

> 不要把 Notion Token、Cloudflare Token 或 GitHub Token 写进 `wrangler.jsonc`、`.env.example`、提交记录或 Issue。

Cloudflare 的一键部署会从公开仓库创建副本并配置 Workers Builds。仓库不包含 D1 数据库实例 ID、站点域名或 Notion 数据源 ID；部署时需填写自己的 Notion 配置，D1 会由 Cloudflare 初始化。详见 [Deploy to Cloudflare 官方文档](https://developers.cloudflare.com/workers/platform/deploy-buttons/) 和 [C3 远程模板文档](https://developers.cloudflare.com/workers/get-started/guide/)。若是把仓库连接到已有 Worker，Worker 名称需与 `wrangler.jsonc` 中的 `blogincf` 一致，构建目录应为仓库根目录。

## 手动部署

已有 D1 或需要手工管理 Worker 资源时，可以按以下步骤部署。

### 1. 准备环境

- Node.js `>=22.13.0`
- pnpm
- Cloudflare 账号
- 一个可读取博客数据库的 Notion Integration

```bash
git clone https://github.com/louis16s/blogonCF.git
cd blogonCF
corepack enable
pnpm install
```

### 2. 配置本地 Notion

复制 `.env.example` 为 `.env`，填入自己的值：

```dotenv
NOTION_TOKEN=ntn_your_token
SITE_URL=https://your-blog.example.com
NOTION_DATA_SOURCE_ID=your_blog_data_source_id
NOTION_CONFIG_DATA_SOURCE_ID=your_config_data_source_id
```

数据库 URL 中的长 ID 不一定等于 Data Source ID。可在 Notion API、数据库连接信息或接口响应的 `collection://...` 中确认。Integration 必须被邀请到数据库，否则 API 会返回未找到或无权限。

### 3. 创建 D1

```bash
pnpm wrangler login
pnpm wrangler d1 create blogincf-rate-limit
```

把命令返回的 `database_id` 写入 `wrangler.jsonc` 的 `d1_databases[0].database_id`，然后执行迁移：

```bash
pnpm wrangler d1 migrations apply DB --remote --config wrangler.jsonc
```

### 4. 设置线上变量

令牌使用 Worker Secret：

```bash
pnpm wrangler secret put NOTION_TOKEN
```

把 `SITE_URL` 和两个 Data Source ID 写进 `wrangler.jsonc` 的 `vars`，或在 Cloudflare Dashboard 中添加普通变量。模板启用 `keep_vars`，因此后续用通用模板部署时，Dashboard 单独设置的变量会保留；如果你把值写进 Wrangler 配置，配置文件则是该变量的部署来源。不要把 Token 放进 `vars`。

### 5. 构建并发布

```bash
pnpm test
pnpm release
```

`pnpm release` 会构建 vinext Worker、检查 Wrangler 认证、执行 D1 迁移并发布。Cloudflare Workers Builds 会分别调用 `pnpm build` 与 `pnpm deploy`，不会重复构建；未登录时会在迁移前直接给出认证提示，不会产生无效的远程 D1 请求。

部署完成后，用 Worker 地址打开首页并进入一篇公开文章。首页没有文章时，先核对 Data Source ID、Notion 集成授权和记录状态。需要绑定域名时，见[自定义域名](#自定义域名)。

## Notion 数据库约定

项目直接读取 Notion 数据库。字段名区分大小写时请保持一致。

| 字段 | 类型 | 用途 |
| --- | --- | --- |
| `title` | Title | 标题 |
| `type` | Select | `Post`、`Page`、`Link` 或 `Notice` |
| `status` | Select | 只有 `Published` 对外可见 |
| `slug` | Rich text | 文章/页面路径，或 Link 的跳转地址 |
| `summary` | Rich text | 摘要；其中的 Notion 超链接也可作为跳转目标 |
| `category` | Select | 文章分类 |
| `tags` | Multi-select | 文章标签 |
| `date` | Date | 发布时间和排序 |
| `password` | Rich text | 非空时启用密码保护 |

### 内容类型

- 文章继续使用 `Post + Published`
- 独立内容页使用 `Page + Published`
- 外部小工具使用 `Link + Published`，目标可写在 URL 属性、`slug` 的文字链接或其他带链接的富文本属性中
- “关于我”可使用 `me` slug，会映射到 `/about`
- 其余页面使用 `/page/{slug}`
- 标题或 slug 为 `RSS` 的 Page 会映射到 `/rss.xml`

### 资讯页聚合外部 RSS

Notion 本身不能显示别人的 RSS，但本站可以。新建或保留一个已发布的 `Page`（标题包含“资讯”，或 slug 为 `links`/`news`），在正文插入一个或多个 **Bookmark（书签）**，每个书签的 URL 填入订阅源地址，例如：

```text
https://example.com/feed.xml
https://example.org/rss
```

本站会在该页面下方自动渲染订阅动态的标题、来源、日期和摘要；文章仍在原站点打开。RSS 2.0 和 Atom 都可用。无效链接会被静默跳过，不影响 Notion 正文显示；本地、内网和非 `http(s)` 地址会被拒绝。订阅结果写入 D1，并由每小时的 Cron Trigger 刷新；源站短暂失败时会回退到最近一次成功结果。

若订阅源只用于聚合、不希望在资讯正文中显示，可用两行标记包住它们：

```text
------[hide]------
https://example.com/feed.xml
------[hide]------
```

Notion 自动转换出的 `———[hide]———` 也会被识别。标记和中间内容不会渲染，但 Worker 仍会读取其中的 RSS 地址。

## 配置中心

公共接口只读取白名单项，避免把配置数据库中的其他字段暴露给访客。配置数据库建议包含 `配置名`（Title）、`配置值`（Rich text）、`备注`（Rich text）、`启用`（Checkbox）、`类型`（Select：`Config`/`Link`）、`链接`（URL）、`分组`（Select）和 `排序`（Number）。推荐按 `排序` 升序显示。

| 分组 | 配置项 | 作用 |
| --- | --- | --- |
| 01 · 站点身份 | `SITE_TITLE`、`SITE_DESCRIPTION`、`SITE_LANGUAGE` | 站点标题、搜索/分享描述与语言代码 |
| 01 · 站点身份 | `AUTHOR`、`SINCE` | 作者和创始年份 |
| 02 · 品牌资源 | `FAVICON_URL`、`AVATAR_URL`、`OG_IMAGE_URL` | 标签页图标、侧栏头像和分享卡片图片；优先读取同一行“图片”列，文本地址仅用于兼容旧配置 |
| 03 · 内容功能 | `WORD_CLOUD_ENABLED`、`CATEGORIES_ENABLED`、`RSS_ENABLED`、`SEARCH_ENABLED` | 词云、分类、RSS 与全文搜索开关 |
| 03 · 内容功能 | `TOOLS_DEFAULT_OPEN`、`CATEGORIES_DEFAULT_OPEN` | 访客没有保存过偏好时，侧栏分组是否默认展开 |
| 03 · 内容功能 | `TOC_DEFAULT_STATE` | 目录默认状态：`auto`、`open` 或 `closed`；长目录在 `auto` 下默认折叠 |
| 03 · 内容功能 | `DATABASE_PUBLIC_FIELDS` | 子数据库允许公开的字段名，以逗号或换行分隔；未配置时只公开标题，避免泄露 Notion 视图中隐藏的底层属性 |
| 04 · 主题配色 | `THEME_MODE` | 默认主题：`system`、`light` 或 `dark` |
| 04 · 主题配色 | `THEME_PRESET` | 配色预设：`warm`、`neutral`、`forest` 或 `ocean` |
| 04 · 主题配色 | `THEME_TOGGLE_ENABLED` | 是否允许访客切换明暗主题 |
| 04 · 主题配色 | `LIGHT_BACKGROUND`、`LIGHT_SURFACE`、`LIGHT_TEXT`、`LIGHT_ACCENT` | 可选的浅色主题覆盖色，只接受完整的 `#RRGGBB` |
| 04 · 主题配色 | `DARK_BACKGROUND`、`DARK_SURFACE`、`DARK_TEXT`、`DARK_ACCENT` | 可选的深色主题覆盖色，只接受完整的 `#RRGGBB` |
| 05 · 首页 | `POST_COUNT_TEXT` | 文章数量文案，使用 `{count}` 作为数量占位符 |
| 05 · 首页 | `INTRO_ENABLED`、`INTRO_SOUND_ENABLED`、`INTRO_TITLE`、`INTRO_SUBTITLE` | 首页开屏动画与文字。音效默认关闭，设为 true 后访客可点击开启 |
| 06 · 页脚与链接 | `FOOTER_CREDIT`、`FOOTER_QUOTES` | 页脚来源说明和随机短句；每行短句以 `主句｜副句` 保存 |
| 06 · 页脚与链接 | `REPOSITORY_URL` | 侧栏项目仓库地址，仅接受 GitHub HTTPS 仓库链接 |
| 99 · 高级设置 | `NOTION_DATA_SOURCE_ID` | 文章/Page/Link 数据源 ID；启用后优先于 Worker 的同名普通变量 |

配置项需要启用；年份会从文本中提取四位数。未配置、未启用或格式不合法时使用安全默认值。自定义颜色优先于配色预设，因此通常只需修改 `THEME_PRESET`；需要精调时再启用单项颜色覆盖。

Config 数据源可增加一个 `图片`（Files & media）属性。为 `FAVICON_URL`、`AVATAR_URL` 或 `OG_IMAGE_URL` 直接上传一张图片后，Worker 会提供稳定的站内图片地址，并在每次缓存更新时重新解析 Notion 的临时文件链接。地址会附带该配置行的编辑版本，因此更换图片后不会继续命中浏览器中的旧文件。更换图片只需替换该行文件，无需复制 URL。图片属性优先于 `配置值` 和 `链接`；移除图片后自动回退到原有地址配置。

首页公告不属于 Config。请在内容数据库创建一条 `type = Notice`、`status = Published` 的记录：`title` 是公告主句，`summary` 是副句，页面 Emoji 会显示为公告图标。存在多条公告时只展示 `date` 最新的一条；没有已发布 Notice 时首页不显示公告区域。

Config 数据源也能存导航链接：把 `类型` 设为 `Link`，`配置名` 填显示名称，`链接` 填 HTTPS 或站内路径，`备注` 填副标题并勾选 `启用`。这些链接会与内容数据库中的 `Link + Published` 合并并按目标去重。

`NOTION_TOKEN` 不能放在 Notion Config：读取 Config 本身就需要该 Token，而且公共配置会发送到浏览器。Token 必须使用 Cloudflare Secret；`NOTION_CONFIG_DATA_SOURCE_ID` 也必须通过 Worker 变量启动，否则程序无法定位 Config 数据源。

`type` 应保持为单选（Select）。不要改成 Multi-select，否则查询条件无法稳定区分文章、页面和外部链接。

## 本地开发

安装依赖后，将 `.env.example` 复制为 `.env` 并填写 Notion 配置，再启动开发环境。

```bash
pnpm dev
```

常用命令：

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 启动本地 Worker 和前端开发环境 |
| `pnpm build` | 生成 `dist/server` 与 `dist/client` |
| `pnpm test` | 完整构建并运行接口、渲染和安全测试 |
| `pnpm test:e2e` | 对构建产物运行桌面和移动端浏览器测试；首次运行前执行 `pnpm exec playwright install chromium` |
| `pnpm lint` | 运行 ESLint |
| `pnpm audit:ci` | 检查完整依赖树，高危、严重漏洞及审计异常会阻止 CI 通过 |
| `pnpm deploy` | 迁移 D1 并部署已经构建的产物（供 Workers Builds 使用） |
| `pnpm release` | 本地完整构建并部署 |
| `pnpm cloudflare:auth` | 只检查 Wrangler 登录状态，不执行迁移或发布 |
| `pnpm setup:cloudflare` | 新账号交互式初始化并部署 |
| `pnpm db:generate` | 数据库结构变化后生成 D1 迁移 |

### 依赖维护

Dependabot 在工作日按北京时间 08:15 检查 npm 依赖，分别为生产和开发依赖的补丁、次版本创建 PR。主版本升级单独评估。GitHub Actions 每周检查一次。

[自动合并](.github/workflows/merge-patches.yml) 仅处理同仓库 Dependabot 的 npm 补丁 PR。完整 CI 的每一步都要成功，且测试过的提交和 main 基线都未改变。仅允许单个已签名提交修改 package.json 和 pnpm-lock.yaml，直接依赖须为精确的稳定补丁升级，锁文件新增版本须在已有主次版本范围内。其他更新留给人工审核。基线变化后需要 Dependabot 重新变基并通过完整 CI。

每天北京时间 07:37，独立的 [依赖审计](.github/workflows/dependency-audit.yml) 检查锁文件，任何级别的漏洞都会触发提醒。常规 CI 在构建前运行 `pnpm run audit:ci`，遇到高危或严重漏洞会停止。若上游暂无兼容修复，使用 `pnpm why <包名>` 定位依赖链，检查 `pnpm-workspace.yaml` 中的版本覆盖并验证兼容性。

## 自定义域名

在 Cloudflare Dashboard 打开 Worker 的 **Settings → Domains & Routes → Add → Custom Domain**，选择已托管在同一 Cloudflare 账号中的域名。设置 `SITE_URL` 后，RSS 和站点地图固定使用该规范地址；未设置时使用当前请求域名。

## 数据与性能架构

城市识别使用 [GeoNames](https://www.geonames.org/) 的 `cities15000` 地名数据（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)；快照 2026-11-05），提取首都、一级行政中心和人口不少于 25 万的城市及其部分别名。简繁字形映射来自 [OpenCC](https://github.com/BYVoid/OpenCC)（Apache-2.0，见 `licenses/OpenCC-Apache-2.0.txt`），仅用于生成地名别名。匹配可能有同名误识和遗漏；只读取公开文章标题与正文。更新时下载并解压 GeoNames 的 `cities15000.zip` 和 OpenCC 的 `TSCharacters.txt`，运行 `node scripts/update-city-data.mjs /path/to/cities15000.txt /path/to/TSCharacters.txt`。

- 首页由 Worker 并行读取文章、菜单和公共配置后直接 SSR，不等待浏览器二次拼装。
- 首页开屏按屏幕宽度与像素密度选择一张相机图，解码后同步启动机身与光圈动效。关闭开屏或启用系统的“减少动态效果”时跳过相机图下载。素材加载失败或超过 2 秒，直接进入主页。词云深链接直接打开词云，不等待开屏播放。
- 从首页进入文章时，优先复用仍然有效的菜单和文章计数。文章与独立页面共用服务端读取流程，首批内容出错后可以手动重试。
- 静态资源采用 Assets 优先路由，哈希文件使用一年不可变缓存；关闭独立的 Workers Caching（该模式连缓存命中的静态资源也计入请求用量）。应用内部的 Cache API 保留：它能减少 Notion/D1 读取和 CPU，但不能免除动态入站请求额度。参见 [Cloudflare 官方计费说明](https://developers.cloudflare.com/workers/platform/pricing/)。
- 正文分段在 Worker 内按 Notion 版本复用缓存；每次访问检查当前发布状态和密码。正文、目录、搜索、词云及媒体对浏览器使用 `no-store`，避免设置密码后继续复用旧响应。文章入口保留摄影过渡动画，通过一次文档导航打开文章。
- 限流过期记录只在每日对账时清理一次，而不是每 15 分钟清理；限流判断仍实时执行。公开接口的缓存键只保留实际业务参数，追踪参数不会触发新的缓存条目。
- 公共 Config、导航、文章清单、资讯 RSS 使用带版本化键的 Workers Cache；首页命中边缘缓存时不会先查询 Notion Config。搜索和词云使用 15 秒 metadata-only 快照校验公开页面名单，再读取 D1 正文索引与内存词频结果；快照不包含标题、正文或密码。正文缓存绑定 Notion 编辑版本。功能关闭、限流、私密正文和错误响应不会进入共享缓存。
- D1 的 `content_index` 保存公开文章的规范化标题、正文搜索文本和词云正文。搜索与词云优先读取 D1，用户请求不再递归遍历 Notion 块。
- 单条 Cron 每 15 分钟运行一次增量同步；每小时整点同时刷新 RSS，每天 03:15 UTC 做全量对账。增量查询使用 5 分钟重叠窗口；D1 游标只在整轮成功后推进，失败时下一轮会重试。只有版本变化的公开文章才重新读取正文和写入索引；全量对账清理已删除、归档或不再发布的文章。正文编辑和仍处于数据源中的发布状态变化，通常最迟约 15 分钟进入搜索/词云索引；归档或删除因需全量对账发现，清理延迟最长约 24 小时。所有后台任务共用一个 Cron Trigger，适配 Cloudflare Free 计划的账户级触发器配额。
- RSS 源每小时刷新一次，结果与网页预览一起持久化在 D1；单个源失败时保留最近一次成功快照。
- 浏览器端不再对首页和文章做固定间隔轮询；文章刷新、搜索和目录加载只由用户操作触发，长文章续载仍会在接近末尾时预取。
- 图集预留图片空间，浏览器在接近可视区域时加载。Worker 仅合并同时进行的相同媒体元数据查询，逐次检查访问权限。单张图片加载失败时可以单独重试。
- 媒体、子页面和子数据库读取在请求 Notion 前使用共享 D1/IP 限额。遇到 Notion 限流，文章首屏和分段读取会按服务端提示等待最多 60 秒后自动重试一次。密码提交不会自动重发。
- 公共 Config 查询在 Worker isolate 内合并并发请求并短期缓存；Cache API 只作为边缘加速层，D1 作为跨 isolate 的持久快照。
- 首页先检查内存与边缘缓存，再解析配置；缓存按配置库与内容库隔离。关闭搜索或词云后，接口不会继续读取文章元数据及正文索引；上游失败返回不缓存的 JSON 错误，便于客户端重试。
- 词云、KaTeX 和 HEIC 浏览器兜底按需加载；配置 Cloudflare Images 后，HEIC 会优先在 Worker 侧转换。
- Config 中上传的公开图片使用带编辑版本的站内路径，边缘缓存 5 分钟，浏览器缓存 1 天。小型标签页图标与工具图标在首次正常下载后可随页面返回，首次渲染无需等待图片下载。临时回退图标不缓存。
- 长文首批最多读取 300 个顶层块。续读时，轻量文本在上游响应较快时最多合并到 600 块，遇到慢响应、媒体或嵌套内容就停止扩批。目录和正文同时请求同一批 Notion 块时共享该次读取。子页面图标查询遇到限流时保留标题和入口，暂停本批剩余的图标查询。
- Post 和 Page 共享密码授权；会话绑定根页面 ID 和当前密码，修改密码会使已有会话失效。子页面、子数据库与媒体继承根页面授权。
- 失败的空正文索引会在后续增量同步中自动恢复，每轮最多重试 20 篇。非空的截断正文仍复用现有索引。短文直接从完整正文生成目录，长文优先复用完整索引，再按需分批补齐目录。切换子页面时保留已打开的共同上级，取消离开页面的续读请求。
- 子数据库支持分页和站内条目阅读；续页失败后暂停自动加载并提供重试，防止无限重复请求。

### 存储与同步取舍

- Notion 是内容源；Workers Cache 用于短期边缘响应缓存；D1 保存可查询的公开文章索引、同步游标、RSS/预览快照和限流状态。
- 当前没有 KV 依赖。D1 已能用少量 SQL 读取支持搜索、词云和增量版本检查，额外引入 KV 会重复存储并增加一致性维护成本。
- R2 适合较大的不可变文件或媒体归档，但不能替代 D1 的结构化查询；当前图片和附件仍由 Notion 提供并通过 Worker 受控读取，因此暂不复制到 R2。
- 15 分钟增量轮询只查询编辑过的 Notion 数据行，且只为版本发生变化的文章读取正文；较轻量的请求换取通常不超过 15 分钟的搜索/词云索引新鲜度。每日全量对账仍负责发现删除和遗漏。若未来需要接近实时同步，可再增加 Notion Webhook；Webhook 通知仍需读取 Notion 页面，并应保留定期全量对账作为删除和漏事件的兜底。

## 版本与发布

- 使用语义化版本号：`MAJOR.MINOR.PATCH`；兼容功能迭代提升 MINOR，兼容修复提升 PATCH，破坏性变更提升 MAJOR。
- 每次发布先在 `CHANGELOG.md` 记录用户可见变化，再同步更新 `package.json` 版本号。Git 标签使用 `v` 前缀，例如 `v1.1.0`。
- Cloudflare Worker 发布由 `pnpm release` 执行构建、D1 迁移和部署；部署完成后可在 Cloudflare Dashboard 的 Deployments 中查看版本 ID，并使用上一部署版本即时回滚。
- D1 结构变化必须采用新的向前兼容迁移；先部署兼容代码，再逐步清理旧结构，避免 Worker 回滚时读不到字段。

## 安全设计

- 密码文章在校验成功前不会读取或返回正文块；成功后使用按文章隔离、短期有效的 HttpOnly 会话，密码不会在子页面请求中反复传输
- D1 对失败尝试做时间窗限流
- Notion 图片、视频、音频、PDF 与附件统一使用短期、版本绑定的站内地址；每次读取重新验证根页面、所属页面、块父链、发布状态和密码会话，再解析临时源地址
- 外部 RSS 只从已发布资讯页中的 `http(s)` 链接读取，并拒绝本机与私网地址
- 导航只接受 `http(s)` 或站内绝对路径，拒绝 `javascript:` 等危险协议
- 富文本和媒体地址在 Worker 规范化层过滤危险协议；HTML 响应附带 CSP、权限策略和防嗅探响应头
- 公共站点配置采用显式字段白名单
- 面向访客的内容查询只公开 `Published` 页面。增量同步会检查最近编辑记录的类型与发布状态，以便从公开索引移除草稿；只有 `Post + Published` 进入文章搜索索引。

发现安全问题请阅读 [SECURITY.md](SECURITY.md)，不要在公开 Issue 中粘贴令牌或未公开文章。

## 项目结构

```text
app/        页面、组件与样式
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
