"use client";

import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { cameraSound } from "./cameraSound";
import { Rangefinder } from "./Rangefinder";
import { CAMERA_SIZES, CAMERA_SOURCES, completeIntro, INTRO_DURATION_MS, INTRO_READY_LIMIT_MS } from "./introState";

export function IntroSequence({ soundEnabled = false, title = "louis16s", subtitle = "正在对焦生活" }: { soundEnabled?: boolean; title?: string; subtitle?: string }) {
  const [visible, setVisible] = useState(true);
  const [texture, setTexture] = useState("");

  const audio = useRef<AudioContext | null>(null);
  const [audible, setAudible] = useState(false);
  const stopAudio = useCallback(() => {
    void audio.current?.close().catch(() => {});
    audio.current = null;
  }, []);
  function toggleSound(stage: HTMLElement) {
    if (audio.current) stopAudio();
    else {
      try { audio.current = cameraSound(stage); } catch { return; }
    }
    setAudible(Boolean(audio.current));
  }

  const finish = useCallback(() => {
    stopAudio();
    completeIntro(document.documentElement, document.body);
    setVisible(false);
  }, [stopAudio]);

  // Only mount the SVG after its single shared texture has decoded. CSS and
  // SVG animation clocks now start together even on a cold, slow connection.
  useLayoutEffect(() => {
    if (!visible) return;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (motion?.matches || document.documentElement.dataset.intro === "complete") {
      const frame = window.requestAnimationFrame(finish);
      return () => window.cancelAnimationFrame(frame);
    }
    let active = true;
    const content = document.querySelector<HTMLElement>(".blog-frame");
    if (content) content.inert = true;
    document.documentElement.dataset.intro = "playing";
    document.body.classList.add("intro-playing");
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") finish(); };
    document.addEventListener("keydown", escape);
    motion?.addEventListener?.("change", finish);
    const image = new Image();
    image.sizes = CAMERA_SIZES;
    image.srcset = CAMERA_SOURCES;
    image.src = "/s3-chrome.webp";
    let timer = window.setTimeout(finish, INTRO_READY_LIMIT_MS);
    void image.decode().then(() => {
      if (!active) return;
      window.clearTimeout(timer);
      setTexture(new URL(image.currentSrc || image.src).pathname);
      // animationend is authoritative. This guard covers disabled animations.
      timer = window.setTimeout(finish, INTRO_DURATION_MS + 150);
    }).catch(() => { if (active) finish(); });
    return () => {
      active = false;
      if (content) content.inert = false;
      document.removeEventListener("keydown", escape);
      motion?.removeEventListener?.("change", finish);
      stopAudio();
      window.clearTimeout(timer);
      document.body.classList.remove("intro-playing");
    };
  }, [visible, finish, stopAudio]);

  if (!visible) return null;

  return (
    <div
      className="site-intro"
      data-ready={texture ? "" : undefined}
      style={{ "--intro-time": `${INTRO_DURATION_MS}ms` } as CSSProperties}
      aria-label="网站开场动画"
      onAnimationEnd={(event) => { if (event.target === event.currentTarget) finish(); }}
    >
      {soundEnabled && texture && <button type="button" className="intro-skip intro-sound" aria-pressed={audible}
        onClick={(event) => toggleSound(event.currentTarget.parentElement!)}>{audible ? "关闭音效" : "开启音效"}</button>}
      <button className="intro-skip" data-skip-intro type="button" onClick={finish}>跳过</button>
      <div className="intro-stage" aria-hidden="true">
        {texture && <Rangefinder texture={texture} />}
        <div className="intro-caption"><strong>{title}</strong><span>{subtitle}</span></div>
        {texture && <span className="intro-progress" />}
      </div>
      {texture && <span className="s3-curtain" aria-hidden="true" />}
    </div>
  );
}
