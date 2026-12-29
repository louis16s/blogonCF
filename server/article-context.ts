import type { ContentBlock, Post, SiteConfig, SiteLink } from "../app/data/types";
type HeadingSummary = { id: string; label: string; level: number };
import { createRequestContext } from "./request-context";

export type ArticlePayload = {
  post?: Post;
  blocks?: ContentBlock[];
  headings?: HeadingSummary[];
  headingsPending?: boolean;
  nextCursor?: string;
  truncated?: boolean;
  locked?: boolean;
  error?: string;
  retryAfter?: number;
  status?: number;
  config?: SiteConfig;
  links?: SiteLink[];
  postCount?: number;
};

const articleContext = createRequestContext<ArticlePayload>("louis16s.blog.article-context");
export const storeArticlePayload = articleContext.store;
export const readArticlePayload = articleContext.read;
export const clearArticlePayload = articleContext.clear;
