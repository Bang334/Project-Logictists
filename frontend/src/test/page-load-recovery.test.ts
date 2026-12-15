import { beforeEach, expect, it, vi } from 'vitest';
import { recoverPageLoad } from '../utils/pageLoadRecovery';

const failure = (message: string) => Object.assign(new Event('vite:preloadError'), { payload: new Error(message) });
const missingModule = failure('Failed to fetch dynamically imported module: http://localhost/assets/customers.js');

beforeEach(() => sessionStorage.clear());

it('reloads once for a missing asset even when the new document encounters the same error', () => {
  const reload = vi.fn();
  recoverPageLoad(missingModule, { navigator: { onLine: true }, sessionStorage, location: { reload } });
  recoverPageLoad(missingModule, { navigator: { onLine: true }, sessionStorage, location: { reload } });
  expect(reload).toHaveBeenCalledTimes(1);
});

it('leaves offline, runtime and unavailable session storage failures to the page boundary', () => {
  const reload = vi.fn();
  const offline = { navigator: { onLine: false }, sessionStorage, location: { reload } };
  const online = { ...offline, navigator: { onLine: true } };
  recoverPageLoad(missingModule, offline);
  recoverPageLoad(failure('Invalid response shape'), online);
  recoverPageLoad(missingModule, { ...online, sessionStorage: {
    getItem: () => null,
    setItem: () => { throw new Error('Storage unavailable'); },
  } });
  expect(reload).not.toHaveBeenCalled();
});
