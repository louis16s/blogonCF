import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCurrentArticle, NotionContentPage } from "../components/NotionContentPage";

export async function generateMetadata(): Promise<Metadata> {
  const payload = await getCurrentArticle("page");
  const title = payload.post?.title || "关于我";
  const description = payload.post?.summary || payload.config?.siteDescription || "About";
  return {
    title,
    description,
    alternates: { canonical: "/about" },
    openGraph: { type: "website", title, description, url: "/about" },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function AboutPage() {
  const payload = await getCurrentArticle("page");
  if (payload.status === 404) notFound();
  return <NotionContentPage slug="about" payload={payload} contentKind="page" />;
}
