import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCurrentArticle, NotionContentPage } from "../../components/NotionContentPage";
import { decodeRouteSegment } from "../../../shared/url";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const decoded = decodeRouteSegment(slug);
  const payload = await getCurrentArticle("page");
  const title = payload.post?.title || decoded;
  const description = payload.post?.summary || payload.config?.siteDescription || "Notion page";
  return {
    title,
    description,
    alternates: { canonical: `/page/${encodeURIComponent(decoded)}` },
    openGraph: { type: "website", title, description, url: `/page/${encodeURIComponent(decoded)}` },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function NotionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const decoded = decodeRouteSegment(slug);
  const payload = await getCurrentArticle("page");
  if (payload.status === 404) notFound();
  return <NotionContentPage slug={decoded} payload={payload} contentKind="page" />;
}
