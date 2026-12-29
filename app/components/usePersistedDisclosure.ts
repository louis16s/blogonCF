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
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setOpen(readDisclosureState(browserStorage(), key, defaultOpen));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [defaultOpen, key]);

  const onToggle = useCallback((event: SyntheticEvent<HTMLDetailsElement>) => {
    const nextOpen = event.currentTarget.open;
    setOpen(nextOpen);
    writeDisclosureState(browserStorage(), key, nextOpen);
  }, [key]);

  return { open, onToggle };
}
