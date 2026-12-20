const reloadKey = 'tms_last_page_load_recovery';
const reloadCooldownMs = 30_000;
const assetLoadFailure = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS for/i;

type PageLoadBrowser = {
  navigator: Pick<Navigator, 'onLine'>;
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>;
  location: Pick<Location, 'pathname' | 'reload'>;
};

export function recoverPageLoad(event: Event, browser: PageLoadBrowser = window) {
  const error = (event as Event & { payload?: unknown }).payload;
  if (!(error instanceof Error) || !assetLoadFailure.test(error.message) || !browser.navigator.onLine) return;
  // Keep monitoring in the current document. The page boundary offers a manual retry.
  if (browser.location.pathname === '/trips') return;

  try {
    const previous = browser.sessionStorage.getItem(reloadKey);
    const now = Date.now();
    if (previous && now - Number(previous) < reloadCooldownMs) return;
    browser.sessionStorage.setItem(reloadKey, String(now));
  } catch {
    // Without a persisted guard, let the error boundary handle recovery.
    return;
  }

  browser.location.reload();
}
