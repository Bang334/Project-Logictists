import { describe, expect, it } from 'vitest';
import { DRIVER_LICENSE_SELECT_OPTIONS, getDriverLicenseMeta } from '../utils/driverLicense';

describe('driverLicense (Luật 2024 hiệu lực 01/01/2025 + tương thích bằng cũ)', () => {
  it('hiển thị đúng phân hạng mới B, C1, C, CE', () => {
    expect(getDriverLicenseMeta('B')).toMatchObject({
      code: 'B',
      label: 'Hạng B',
      color: 'green',
      isLegacy: false,
    });
    expect(getDriverLicenseMeta('C1')).toMatchObject({
      code: 'C1',
      label: 'Hạng C1',
      color: 'gold',
      isLegacy: false,
    });
    expect(getDriverLicenseMeta('C')).toMatchObject({
      code: 'C',
      label: 'Hạng C',
      color: 'orange',
      isLegacy: false,
    });
    expect(getDriverLicenseMeta('CE')).toMatchObject({
      code: 'CE',
      label: 'Hạng CE',
      color: 'magenta',
      isLegacy: false,
    });
  });

  it('vẫn giữ tương thích hiển thị cho bằng cũ còn hạn B2 và FC', () => {
    expect(getDriverLicenseMeta('B2')).toMatchObject({
      code: 'B2',
      label: 'Hạng B2',
      color: 'green',
      isLegacy: true,
    });
    expect(getDriverLicenseMeta('FC')).toMatchObject({
      code: 'FC',
      label: 'Hạng FC',
      color: 'magenta',
      isLegacy: true,
    });
  });

  it('cung cấp đủ 2 nhóm lựa chọn mới và cũ trong dropdown chọn hạng bằng', () => {
    const values = DRIVER_LICENSE_SELECT_OPTIONS.flatMap((g) => g.options.map((o) => o.value));
    expect(values).toEqual(['B', 'C1', 'C', 'CE', 'B2', 'FC']);
  });

  it('describes the new classes using gross design mass and preserves inherited classes', () => {
    for (const category of ['B', 'C1', 'C']) {
      expect(getDriverLicenseMeta(category).scopeText).toContain('khối lượng toàn bộ thiết kế');
    }
    expect(getDriverLicenseMeta('C').scopeText).toContain('gồm hạng B và C1');
  });
});
