import { headers } from "next/headers";
import { cache } from "react";
import { readArticlePayload, type ArticlePayload } from "../../server/article-context";
import { ArticleClient } from "./ArticleClient";
import { ContentFooter } from "./ContentFooter";
import { SiteSidebar } from "./SiteSidebar";
import { ArticleTocProvider } from "./ArticleTocContext";

type NotionContentPageProps = {
  slug: string;
  payload: ArticlePayload;
  contentKind: "post" | "page";
};

// Metadata and the reader share the same request-local Worker snapshot.
export const getCurrentArticle = cache(async (kind: "post" | "page"): Promise<ArticlePayload> => {
  const key = (await headers()).get("x-blog-article-context");
  return readArticlePayload(key) ?? { error: kind === "page" ? "页面暂时无法读取" : "文章暂时无法读取" };
});

/** Shared shell for every Notion-backed document rendered on this site. */
export function NotionContentPage({ slug, payload, contentKind }: NotionContentPageProps) {
  const locked = Boolean(payload.locked);
  return (
    <ArticleTocProvider key={`${contentKind}:${slug}`} initialHeadings={payload.headings || []}>
      <div className={`blog-frame article-frame${contentKind === "page" ? " site-content-frame" : ""}`}>
        <SiteSidebar siteConfig={payload.config} siteLinks={payload.links} postCount={payload.postCount} />
        <main className="article-shell">
          <article>
            <ArticleClient
              slug={slug}
              contentKind={contentKind}
              initialPost={payload.post}
              initialBlocks={locked ? [] : payload.blocks || []}
              initialHeadings={payload.headings || []}
              initialHeadingsPending={Boolean(payload.headingsPending)}
              initialNextCursor={locked ? undefined : payload.nextCursor}
              initialLocked={locked}
              initialError={payload.error || ""}
              initialRetryAfter={payload.retryAfter}
              initialTruncated={Boolean(payload.truncated)}
              siteConfig={payload.config}
            />
          </article>
          <ContentFooter siteConfig={payload.config} />
        </main>
      </div>
    </ArticleTocProvider>
  );
}
