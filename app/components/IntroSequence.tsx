"use client";

import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { cameraSound } from "./cameraSound";
import { Rangefinder } from "./Rangefinder";
import { completeIntro, INTRO_DURATION_MS } from "./introState";

export function IntroSequence({ enabled = true, soundEnabled = false, title = "louis16s", subtitle = "正在对焦生活" }: { enabled?: boolean; soundEnabled?: boolean; title?: string; subtitle?: string }) {
  const [visible, setVisible] = useState(true);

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

  // A layout effect prevents the homepage from flashing before the intro when
  // this component mounts after an in-app navigation from another route.
  useLayoutEffect(() => {
    if (!enabled) {
      const frame = window.requestAnimationFrame(finish);
      return () => window.cancelAnimationFrame(frame);
    }
    if (document.documentElement.dataset.intro !== "playing") {
      let reducedMotion = false;
      try {
        reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      } catch {}
      if (reducedMotion) {
        const frame = window.requestAnimationFrame(finish);
        return () => window.cancelAnimationFrame(frame);
      }
      document.documentElement.dataset.intro = "playing";
    }

    document.body.classList.add("intro-playing");
    const timer = window.setTimeout(finish, INTRO_DURATION_MS);
    return () => {
      stopAudio();
      window.clearTimeout(timer);
      document.body.classList.remove("intro-playing");
    };
  }, [enabled, finish, stopAudio]);

  if (!enabled || !visible) return null;

  return (
    <div
      className="site-intro"
      style={{ "--intro-time": `${INTRO_DURATION_MS}ms` } as CSSProperties}
      aria-label="网站开场动画"
      onAnimationEnd={(event) => { if (event.target === event.currentTarget) finish(); }}
    >
      {soundEnabled && <button type="button" className="intro-skip intro-sound" aria-pressed={audible}
        onClick={(event) => toggleSound(event.currentTarget.parentElement!)}>{audible ? "关闭音效" : "开启音效"}</button>}
      <button className="intro-skip" type="button" onClick={finish}>跳过</button>
      <div className="intro-stage" aria-hidden="true">
        <Rangefinder />
        <div className="intro-caption"><strong>{title}</strong><span>{subtitle}</span></div>
        <span className="intro-progress" />
      </div>
      <span className="s3-curtain" aria-hidden="true" />
    </div>
  );
}
