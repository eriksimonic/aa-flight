// Live-capture tab detection (scripts/shot.mjs --live opens the game with ?agentshot=<token>).
// Such a tab boots straight into Free Cam (no menu) and never touches the shared
// localStorage, so it cannot overwrite the user's saved view or sticky settings.
// Safe to import headless: returns false when there is no window.
export function isAgentShotPage() {
  try {
    return typeof window !== 'undefined' && !!window.location
      && /[?&]agentshot=/.test(window.location.search || '');
  } catch {
    return false;
  }
}
