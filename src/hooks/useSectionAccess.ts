"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { firstAllowedSectionPath, type SectionId } from "@/lib/auth/sections";

export interface SectionAccess {
  /** null until /api/auth answers, so callers can avoid flashing the wrong nav. */
  isAdmin: boolean | null;
  /** False when the session has expired or there is none. */
  authenticated: boolean;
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
  const [authenticated, setAuthenticated] = useState(false);
  const [allowedSections, setAllowedSections] = useState<SectionId[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;

    fetch('/api/auth')
      .then(r => r.json())
      .then(data => {
        if (cancelled) return;
        // Every signed-in answer names a role now, the local bypass included. A
        // missing role used to be read as that bypass — which made a signed-out
        // visitor, whose answer has no role either, an admin as far as the nav
        // and the buttons were concerned.
        const signedIn = data.authenticated === true;
        setAuthenticated(signedIn);
        setIsAdmin(signedIn && data.role === 'admin');
        setAllowedSections(Array.isArray(data.allowedSections) ? data.allowedSections : []);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        // Unknown is not signed out: a network blip must not bounce the user to
        // the login screen. The data endpoints still refuse what they should.
        setAuthenticated(true);
        setIsAdmin(false);
        setAllowedSections([]);
        setLoaded(true);
      });

    return () => { cancelled = true; };
  }, []);

  return {
    isAdmin,
    authenticated,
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
    if (!access.loaded) return;
    if (!access.authenticated) {
      router.replace('/setup');
      return;
    }
    if (access.isAdmin !== false) return;
    if (access.allowedSections.includes(section)) return;

    const fallback = firstAllowedSectionPath(access.allowedSections.join(',') || '-');
    router.replace(fallback ?? '/setup');
  }, [access.loaded, access.authenticated, access.isAdmin, access.allowedSections, section, router]);

  return access;
}
