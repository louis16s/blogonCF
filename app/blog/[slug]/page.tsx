import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCurrentArticle, NotionContentPage } from "../../components/NotionContentPage";
import { decodeRouteSegment } from "../../../shared/url";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const decoded = decodeRouteSegment(slug);
  const payload = await getCurrentArticle("post");
  const title = payload.post?.title || decoded;
  const description = payload.post?.summary || payload.config?.siteDescription || "Notion article";
  return {
    title,
    description,
    alternates: { canonical: `/blog/${encodeURIComponent(decoded)}` },
    openGraph: { type: "article", title, description, url: `/blog/${encodeURIComponent(decoded)}` },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function ArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const decoded = decodeRouteSegment(slug);
  const payload = await getCurrentArticle("post");
  if (payload.status === 404) notFound();
  return <NotionContentPage slug={decoded} payload={payload} contentKind="post" />;
}
