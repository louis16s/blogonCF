export const INTRO_DURATION_MS = 6000;
export const INTRO_READY_LIMIT_MS = 2000;
export const CAMERA_SOURCES = "/s3-compact.webp 960w, /s3-medium.webp 1152w, /s3-chrome.webp 1536w";
// The photo fills 80% of the viewBox and reaches 1.3x on the focus pull.
export const CAMERA_SIZES = "(max-width: 880px) 88vw, 770px";

export const THEME_BOOTSTRAP_SCRIPT = `(() => {
  const root = document.documentElement;
  let theme = "light";
  try {
    const savedTheme = window.localStorage.getItem("blog-theme");
    const configuredTheme = root.dataset.themeDefault || "system";
    const savedThemeAllowed = root.dataset.themeToggle !== "disabled";
    theme = savedThemeAllowed && (savedTheme === "dark" || savedTheme === "light")
      ? savedTheme
      : configuredTheme === "dark" || configuredTheme === "light"
        ? configuredTheme
        : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    const configuredTheme = root.dataset.themeDefault || "system";
    try { theme = configuredTheme === "dark" || configuredTheme === "light" ? configuredTheme : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; } catch {}
  }
  root.dataset.theme = theme;
})();`;

export const INTRO_BOOTSTRAP_SCRIPT = `(() => {
  let reducedMotion = false;
  try { reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch {}
  const root = document.documentElement;
  const skipIntro = reducedMotion || window.location?.hash === "#word-cloud";
  root.dataset.intro = skipIntro ? "complete" : "playing";
  if (skipIntro) return;
  // Keep the page usable even when the client bundle fails to hydrate.
  const skip = (event) => {
    if (event.type === "click" ? event.target.closest?.("[data-skip-intro]") : event.key === "Escape")
      root.dataset.intro = "complete";
  };
  document.addEventListener("click", skip);
  document.addEventListener("keydown", skip);
  window.setTimeout(() => {
    document.removeEventListener("click", skip);
    document.removeEventListener("keydown", skip);
    if (!document.body.classList.contains("intro-playing")) root.dataset.intro = "complete";
  }, ${INTRO_READY_LIMIT_MS});
})();`;

export function completeIntro(root, body) {
  root.dataset.intro = "complete";
  body.classList.remove("intro-playing");
}
