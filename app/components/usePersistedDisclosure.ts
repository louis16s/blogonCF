"use client";

import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import { readDisclosureState, writeDisclosureState } from "./clientState";

type DisclosureOptions = {
  key: string;
  defaultOpen?: boolean;
};

function browserStorage() {
  // Some privacy modes throw when accessing the property itself.
  try { return window.localStorage; } catch { return null; }
}

export function usePersistedDisclosure({ key, defaultOpen = true }: DisclosureOptions) {
  const [preference, setPreference] = useState<boolean | null>(null);
  const open = preference ?? defaultOpen;

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setPreference(readDisclosureState(browserStorage(), key, null));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [key]);

  const onToggle = useCallback((event: SyntheticEvent<HTMLDetailsElement>) => {
    const nextOpen = event.currentTarget.open;
    // Updating the open attribute when headings arrive also fires toggle.
    // Only an actual change from the rendered state is a reader preference.
    if (nextOpen === open) return;
    setPreference(nextOpen);
    writeDisclosureState(browserStorage(), key, nextOpen);
  }, [key, open]);

  return { open, onToggle };
}
