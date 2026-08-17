"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { firstAllowedSectionPath, type SectionId } from "@/lib/auth/sections";

export interface SectionAccess {
  /** null until /api/auth answers, so callers can avoid flashing the wrong nav. */
  isAdmin: boolean | null;
  allowedSections: SectionId[];
  loaded: boolean;
  can: (section: SectionId) => boolean;
}

/**
 * Resolves which tabs the current session may open.
 *
 * The server is the authority — the endpoints behind each tab enforce the same
 * rule — but the nav needs the answer too, so it does not offer links that
 * would only bounce the user back.
 */
export function useSectionAccess(): SectionAccess {
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [allowedSections, setAllowedSections] = useState<SectionId[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;

    fetch('/api/auth')
      .then(r => r.json())
      .then(data => {
        if (cancelled) return;
        // `role === undefined` is the local-admin bypass, which answers without a role.
        setIsAdmin(data.role === 'admin' || data.role === undefined);
        setAllowedSections(Array.isArray(data.allowedSections) ? data.allowedSections : []);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setIsAdmin(false);
        setAllowedSections([]);
        setLoaded(true);
      });

    return () => { cancelled = true; };
  }, []);

  return {
    isAdmin,
    allowedSections,
    loaded,
    can: (section: SectionId) => isAdmin === true || allowedSections.includes(section),
  };
}

/**
 * Same as above, but sends a user who lacks `section` to the first tab they do
 * have. Pages call this so a typed-in URL cannot park someone on a screen whose
 * data endpoints will only answer 403.
 */
export function useRequireSection(section: SectionId): SectionAccess {
  const access = useSectionAccess();
  const router = useRouter();

  useEffect(() => {
    if (!access.loaded || access.isAdmin !== false) return;
    if (access.allowedSections.includes(section)) return;

    const fallback = firstAllowedSectionPath(access.allowedSections.join(',') || '-');
    router.replace(fallback ?? '/setup');
  }, [access.loaded, access.isAdmin, access.allowedSections, section, router]);

  return access;
}
