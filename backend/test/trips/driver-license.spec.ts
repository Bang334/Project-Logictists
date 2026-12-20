import { canDriverDriveVehicle, isDriverCompatibleWithVehicleSlot } from '../../src/trips/interprovincial-policy';

describe('declared vehicle license category', () => {
  it.each([
    ['B', 'B', true], ['B', 'C1', false], ['B', 'C', false],
    ['C1', 'B', true], ['C1', 'C1', true], ['C1', 'C', false],
    ['C', 'B', true], ['C', 'C1', true], ['C', 'C', true],
  ])('checks driver %s against vehicle %s', (license, required, expected) => {
    expect(canDriverDriveVehicle(license, 1_000, 'Xe tải thùng', required)).toBe(expected);
    expect(isDriverCompatibleWithVehicleSlot({
      driver: { license_class: license },
      vehicle: { payload_limit_kg: 1_000, required_license_category: required, depot: { id: 'depot' } },
    })).toBe(expected);
  });

  it('requires CE for a tractor even with a lower declared category', () => {
    expect(canDriverDriveVehicle('C', 1_000, 'Xe đầu kéo', 'B')).toBe(false);
    expect(canDriverDriveVehicle('CE', 1_000, 'Xe đầu kéo', 'CE')).toBe(true);
  });
});
