// Bookmark cards share a single observer, including cards inside closed toggles.
const callbacks = new Map<Element, () => void>();
let observer: IntersectionObserver | undefined;

export function whenNearViewport(node: Element, run: () => void) {
  if (typeof IntersectionObserver === "undefined") {
    run();
    return () => {};
  }
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) callbacks.get(entry.target)?.();
    }
  }, { rootMargin: "600px 0px" });

  function stop() {
    observer?.unobserve(node);
    callbacks.delete(node);
    if (!callbacks.size) {
      observer?.disconnect();
      observer = undefined;
    }
  }
  callbacks.set(node, () => { stop(); run(); });
  observer.observe(node);
  return stop;
}
