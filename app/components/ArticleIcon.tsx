export function ArticleIcon({ src }: { src: string }) {
  // The Worker resolves the current signed Notion file from this same-origin path.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} width={30} height={30} alt="" loading="lazy" decoding="async"
    style={{ objectFit: "contain", borderRadius: 5 }} onError={(event) => { event.currentTarget.hidden = true; }} />;
}
