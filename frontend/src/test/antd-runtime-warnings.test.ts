import { describe, expect, it } from 'vitest';
import appSource from '../App.tsx?raw';
import automaticDispatchSource from '../pages/AutomaticDispatchPage.tsx?raw';
import dispatchSource from '../pages/DispatchPage.tsx?raw';
import fleetSource from '../pages/FleetPage.tsx?raw';
import editDriverSource from '../components/EditDriverModal.tsx?raw';
import editVehicleSource from '../components/EditVehicleModal.tsx?raw';

const messageConsumers = [
  ['AutomaticDispatchPage', automaticDispatchSource],
  ['DispatchPage', dispatchSource],
  ['EditDriverModal', editDriverSource],
  ['EditVehicleModal', editVehicleSource],
] as const;

function expectNoStaticFeedbackApi(source: string) {
  expect(source).not.toMatch(/import\s*\{[^{}]*\b(?:message|notification)\b[^{}]*\}\s*from\s*['"]antd['"]/);
  expect(source).not.toMatch(/\bModal\.(confirm|info|success|error|warning)\s*\(/);
}

describe('Ant Design runtime warning guardrails', () => {
  it('does not use Spin tip outside a nested or fullscreen pattern', () => {
    expect(appSource).not.toMatch(/<Spin\b[^>]*\btip=/);
  });

  for (const [name, source] of messageConsumers) {
    it(`${name} uses the App message instance instead of the static API`, () => {
      expect(source).toContain('App as AntdApp');
      expect(source).toContain('AntdApp.useApp()');
      expectNoStaticFeedbackApi(source);
    });
  }

  it('keeps FleetPage free of the static API when it displays errors inline', () => {
    expectNoStaticFeedbackApi(fleetSource);
  });
});
