import { BlogExplorer } from "./components/BlogExplorer";
import { IntroSequence } from "./components/IntroSequence";
import { CAMERA_SIZES, CAMERA_SOURCES, INTRO_BOOTSTRAP_SCRIPT } from "./components/introState";
import { headers } from "next/headers";
import { readHomePayload } from "../server/home-context";

export default async function Home() {
  const key = (await headers()).get("x-blog-home-context");
  const payload = readHomePayload(key);
  return (
    <>
      {payload?.config.introEnabled !== false && <>
        <link rel="preload" as="image" imageSrcSet={CAMERA_SOURCES} imageSizes={CAMERA_SIZES}
          media="(prefers-reduced-motion: no-preference)" fetchPriority="high" />
        <script dangerouslySetInnerHTML={{ __html: INTRO_BOOTSTRAP_SCRIPT }} />
        <IntroSequence soundEnabled={payload?.config.introSoundEnabled} title={payload?.config.introTitle} subtitle={payload?.config.introSubtitle} />
      </>}
      <BlogExplorer initialPosts={payload?.status ? undefined : payload?.posts} initialLinks={payload?.links} initialNotice={payload?.notice} initialConfig={payload?.config} initialNotionConfigured={payload?.notionConfigured} />
    </>
  );
}
