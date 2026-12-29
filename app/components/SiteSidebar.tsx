"use client";
/* eslint-disable @next/next/no-img-element -- Notion-configured avatars may come from arbitrary HTTPS hosts. */

import Link from "next/link";
import { useMemo } from "react";
import type { CSSProperties } from "react";
import {
  CaretDown,
  Cloud,
  Compass,
  ArrowSquareOut,
  FolderOpen,
  GithubLogo,
  Info,
  List,
  Newspaper,
  Rss,
  Wrench,
} from "@phosphor-icons/react";
import { SITE_LABELS, type SiteConfig, type SiteLink } from "../data/types";
import { usePersistedDisclosure } from "./usePersistedDisclosure";
import { useSiteBootstrap } from "./siteBootstrap";
import { useArticleToc, type ArticleHeading } from "./ArticleTocContext";

type ContentSyncState = "loading" | "live" | "unavailable";
type SidebarHeading = ArticleHeading;

type SidebarProps = {
  siteLinks?: SiteLink[];
  postCount?: number;
  syncState?: ContentSyncState;
  categories?: string[];
  activeCategory?: string;
  onCategoryChange?: (category: string) => void;
  siteConfig?: SiteConfig;
  headings?: SidebarHeading[];
};

export function SiteSidebar({ siteLinks, postCount, syncState, categories = [], activeCategory, onCategoryChange, siteConfig, headings = [] }: SidebarProps) {
  const articleToc = useArticleToc();
  const resolvedHeadings = articleToc?.headings ?? headings;
  const tocStatus = articleToc?.status ?? "ready";
  const pendingHeadingId = articleToc?.pendingHeadingId || "";
  const retryHeadings = articleToc?.retryHeadings;
  const needsPostStats = typeof postCount !== "number";
  const bootstrap = useSiteBootstrap({ initialConfig: siteConfig, initialLinks: siteLinks, includePosts: needsPostStats });
  const resolvedLinks = bootstrap.links;
  const config = bootstrap.config;
  const tocDefaultOpen = config.tocDefaultState === "open"
    || (config.tocDefaultState === "auto" && resolvedHeadings.length > 0 && resolvedHeadings.length <= 8);
  const toolsDisclosure = usePersistedDisclosure({ key: "blog.sidebar.tools.v1", defaultOpen: config.toolsDefaultOpen });
  const categoriesDisclosure = usePersistedDisclosure({ key: "blog.sidebar.categories.v2", defaultOpen: config.categoriesDefaultOpen });
  // v2 resets the old "hidden until two headings" preference so a newly
  // indexed single-chapter article is visible immediately after deployment.
  const tocDisclosure = usePersistedDisclosure({ key: "blog.sidebar.toc.v2", defaultOpen: tocDefaultOpen });
  const toolLinks = useMemo(() => resolvedLinks.filter((link) => link.kind === "tool"), [resolvedLinks]);
  const navLinks = useMemo(() => resolvedLinks.filter((link) => link.kind === "nav"), [resolvedLinks]);
  const rssLink = resolvedLinks.find((link) => link.kind === "rss");
  const wordCloudHref = onCategoryChange ? "#word-cloud" : "/#word-cloud";
  const aboutLink = navLinks.find((link) => link.href.includes("#about") || link.title.includes("关于"));
  const newsLink = navLinks.find((link) => link.href.includes("/page/links") || link.title.includes("资讯"));
  const sitemapLink = navLinks.find((link) => link.href.includes("sitemap") || link.title.includes("地图"));
  const assignedNavIds = new Set([aboutLink?.id, newsLink?.id, sitemapLink?.id].filter(Boolean));
  const extraNavLinks = navLinks.filter((link) => !assignedNavIds.has(link.id));
  const resolvedSyncState = syncState
    || (typeof postCount === "number" ? "live" : bootstrap.failed ? "unavailable" : bootstrap.loaded ? "live" : "loading");
  const resolvedPostCount = typeof postCount === "number" ? postCount : bootstrap.loaded ? bootstrap.posts.length : undefined;
  const countLabel = resolvedSyncState === "live" && typeof resolvedPostCount === "number"
    ? `${resolvedPostCount} 篇公开文章`
    : resolvedSyncState === "loading" ? "正在读取公开文章" : "内容源暂时不可用";
  const syncLabel = resolvedSyncState === "live" ? "Notion 实时同步中" : resolvedSyncState === "loading" ? "正在同步" : "同步中断";
  const navigateToHeading = (event: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    if (!articleToc || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    articleToc.setPendingHeadingId(id);
  };

  return (
    <aside className="site-sidebar" aria-label="站点导航">
      <div className="sidebar-main">
        <div className="sidebar-brand">
          {/* A document navigation runs the homepage's pre-paint intro script. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a className="sidebar-identity" href="/" aria-label="返回首页">
            {config.avatarUrl ? <img src={config.avatarUrl} alt={config.author} width="52" height="52" /> : null}
            <strong>{config.author}</strong>
          </a>
        </div>

        <nav className="sidebar-nav" aria-label="主导航">
          {aboutLink && (
            <a href={aboutLink.href} target={aboutLink.external ? "_blank" : undefined} rel={aboutLink.external ? "noreferrer" : undefined}>
              <Info aria-hidden size={19} weight="regular" />{aboutLink.title || "关于我"}
            </a>
          )}
          {newsLink && (newsLink.external ? (
            <a href={newsLink.href} target="_blank" rel="noreferrer"><Newspaper aria-hidden size={19} weight="regular" />{newsLink.title || "资讯"}</a>
          ) : (
            <Link prefetch={false} href={newsLink.href}><Newspaper aria-hidden size={19} weight="regular" />{newsLink.title || "资讯"}</Link>
          ))}
          {extraNavLinks.map((link) => link.external ? (
            <a href={link.href} target="_blank" rel="noreferrer" key={link.id}><ArrowSquareOut aria-hidden size={19} />{link.title}</a>
          ) : (
            <Link prefetch={false} href={link.href} key={link.id}><Compass aria-hidden size={19} />{link.title}</Link>
          ))}
        </nav>

        {config.wordCloudEnabled ? <a className="sidebar-cloud-link" href={wordCloudHref}><Cloud aria-hidden size={17} weight="regular" />{SITE_LABELS.wordCloud}</a> : null}

        {toolLinks.length > 0 && (
          <details
            className="sidebar-section sidebar-tools"
            open={toolsDisclosure.open}
            onToggle={toolsDisclosure.onToggle}
          >
            <summary><span><Wrench aria-hidden size={16} />{SITE_LABELS.tools} <small>{toolLinks.length}</small></span><CaretDown className="section-caret" aria-hidden size={14} /></summary>
            <div className="sidebar-tool-list">
              {toolLinks.map((link) => (
                <a href={link.href} target={link.external ? "_blank" : undefined} rel={link.external ? "noreferrer" : undefined} key={link.id} title={link.summary || link.title}>
                  <span className="tool-link-label">{link.iconImage ? <img className="tool-link-icon" src={link.iconImage} alt="" loading="lazy" /> : link.icon ? <span aria-hidden>{link.icon}</span> : null}<span>{link.title}</span></span><ArrowSquareOut aria-hidden size={13} />
                </a>
              ))}
            </div>
          </details>
        )}

        {(resolvedHeadings.length > 0 || tocStatus !== "ready") && (
          <details className="sidebar-section sidebar-toc" open={tocDisclosure.open} onToggle={tocDisclosure.onToggle}>
            <summary><span><List aria-hidden size={16} />目录 <small>{tocStatus === "loading" ? "读取中" : tocStatus === "error" ? "暂不可用" : resolvedHeadings.length > 8 ? "较长" : ""}</small></span><CaretDown className="section-caret" aria-hidden size={14} /></summary>
            <nav className="sidebar-toc-list" aria-label="文章目录">
              {resolvedHeadings.length > 0
                ? resolvedHeadings.map((heading) => <a href={`#${heading.id}`} className={pendingHeadingId === heading.id ? "is-loading" : undefined} aria-busy={pendingHeadingId === heading.id || undefined} onClick={(event) => navigateToHeading(event, heading.id)} style={{ "--toc-level": heading.level } as CSSProperties} key={heading.id}>{heading.label}</a>)
                : <div className="sidebar-toc-state" role="status">
                    {tocStatus === "loading" ? "正在从 Notion 整理完整目录…" : <><span>目录暂时无法读取。</span><button type="button" className="sidebar-toc-retry" onClick={retryHeadings}>继续读取</button></>}
                  </div>}
            </nav>
          </details>
        )}

        {config.categoriesEnabled && categories.length > 0 && onCategoryChange && (
          <details
            className="sidebar-section sidebar-categories"
            open={categoriesDisclosure.open}
            onToggle={categoriesDisclosure.onToggle}
          >
            <summary><span><FolderOpen aria-hidden size={16} />{SITE_LABELS.categories}</span><CaretDown className="section-caret" aria-hidden size={14} /></summary>
            <div className="sidebar-category-list" role="group" aria-label="按分类筛选">
              {categories.map((item) => (
                <button type="button" className={item === activeCategory ? "active" : ""} aria-pressed={item === activeCategory} onClick={() => onCategoryChange(item)} key={item}>{item}</button>
              ))}
            </div>
          </details>
        )}

        <details className="mobile-menu">
          <summary><List aria-hidden size={18} /><span>菜单</span><CaretDown className="section-caret" aria-hidden size={13} /></summary>
          <nav
            className="mobile-menu-list"
            aria-label="移动端菜单"
            onClick={(event) => {
              if (event.target instanceof Element && event.target.closest("a, button")) event.currentTarget.closest(".mobile-menu")?.removeAttribute("open");
            }}
          >
            {aboutLink && (
              <a href={aboutLink.href} target={aboutLink.external ? "_blank" : undefined} rel={aboutLink.external ? "noreferrer" : undefined}>
                {aboutLink.title || "关于我"}{aboutLink.external ? <small>外部</small> : null}
              </a>
            )}
            {newsLink && (newsLink.external ? (
              <a href={newsLink.href} target="_blank" rel="noreferrer">{newsLink.title || "资讯"}<small>外部</small></a>
            ) : (
              <Link prefetch={false} href={newsLink.href}>{newsLink.title || "资讯"}</Link>
            ))}
            {extraNavLinks.map((link) => link.external ? (
              <a href={link.href} target="_blank" rel="noreferrer" key={link.id}>{link.title}<small>外部</small></a>
            ) : (
              <Link prefetch={false} href={link.href} key={link.id}>{link.title}</Link>
            ))}
            {config.wordCloudEnabled ? <a href={wordCloudHref}>{SITE_LABELS.wordCloud}</a> : null}
            {toolLinks.length > 0 && (
              <details className="mobile-menu-group mobile-menu-disclosure">
                <summary><span>{SITE_LABELS.tools}</span><small>{toolLinks.length}</small><CaretDown className="section-caret" aria-hidden size={13} /></summary>
                <div className="mobile-menu-disclosure-content">
                  {toolLinks.map((link) => (
                    <a href={link.href} target={link.external ? "_blank" : undefined} rel={link.external ? "noreferrer" : undefined} key={link.id}><span className="tool-link-label">{link.iconImage ? <img className="tool-link-icon" src={link.iconImage} alt="" loading="lazy" /> : link.icon ? <span aria-hidden>{link.icon}</span> : null}<span>{link.title}</span></span>{link.external && <small>外部</small>}</a>
                  ))}
                </div>
              </details>
            )}
            {(resolvedHeadings.length > 0 || tocStatus !== "ready") && (
              <details className="mobile-menu-group mobile-menu-disclosure">
                <summary><span>目录</span><small>{tocStatus === "loading" ? "读取中" : tocStatus === "error" ? "暂不可用" : resolvedHeadings.length}</small><CaretDown className="section-caret" aria-hidden size={13} /></summary>
                <div className="mobile-menu-disclosure-content mobile-toc-list">
                  {resolvedHeadings.length > 0
                    ? resolvedHeadings.map((heading) => <a href={`#${heading.id}`} className={pendingHeadingId === heading.id ? "is-loading" : undefined} aria-busy={pendingHeadingId === heading.id || undefined} onClick={(event) => navigateToHeading(event, heading.id)} key={heading.id}>{heading.label}</a>)
                    : <div className="sidebar-toc-state" role="status">
                        {tocStatus === "loading" ? "正在整理目录…" : <><span>目录暂时无法读取。</span><button type="button" className="sidebar-toc-retry" onClick={retryHeadings}>继续读取</button></>}
                      </div>}
                </div>
              </details>
            )}
            {config.categoriesEnabled && categories.length > 0 && onCategoryChange && (
              <details className="mobile-menu-group mobile-menu-disclosure mobile-category-list">
                <summary><span>{SITE_LABELS.categories}</span><CaretDown className="section-caret" aria-hidden size={13} /></summary>
                <div className="mobile-menu-disclosure-content">
                  {categories.map((item) => (
                    <button type="button" className={item === activeCategory ? "active" : ""} aria-pressed={item === activeCategory} onClick={() => onCategoryChange(item)} key={item}>{item}</button>
                  ))}
                </div>
              </details>
            )}
            <div className="mobile-menu-status" aria-live="polite">
              <span>{countLabel}</span>
              <span className={`source ${resolvedSyncState === "live" ? "live" : ""}`}>{syncLabel}</span>
            </div>
            {config.repositoryUrl ? <a href={config.repositoryUrl} target="_blank" rel="noreferrer">{repositoryLabel(config.repositoryUrl)}<small>GitHub</small></a> : null}
          </nav>
        </details>

      </div>

      <div className="sidebar-footer">
        <div className="sidebar-sync-meta" aria-live="polite">
          <span>{countLabel}</span>
          <span className={`source ${resolvedSyncState === "live" ? "live" : ""}`}>{syncLabel}</span>
        </div>
        {config.repositoryUrl ? <a className="sidebar-repo-link" href={config.repositoryUrl} target="_blank" rel="noreferrer"><GithubLogo aria-hidden size={14} />{repositoryLabel(config.repositoryUrl)}</a> : null}
        {config.rssEnabled && rssLink ? <a className="sidebar-repo-link" href={rssLink.href}><Rss aria-hidden size={14} />{SITE_LABELS.rss}</a> : null}
      </div>
    </aside>
  );
}

function repositoryLabel(value: string) {
  try { return new URL(value).pathname.split("/").filter(Boolean).at(-1) || "GitHub"; }
  catch { return "GitHub"; }
}
