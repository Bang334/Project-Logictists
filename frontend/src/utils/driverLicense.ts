export interface DriverLicenseMeta {
  code: string;
  label: string;
  color: string;
  scopeText: string;
  shortScopeText: string;
  isLegacy: boolean;
}

/**
 * Phân hạng GPLX theo Luật Trật tự, an toàn giao thông đường bộ 2024
 * (hiệu lực từ 01/01/2025) kèm tương thích các bằng cấp cũ còn hạn (B2, FC).
 */
export function getDriverLicenseMeta(licenseClass?: string | null): DriverLicenseMeta {
  const code = (licenseClass || 'C').trim().toUpperCase();
  switch (code) {
    case 'B':
      return {
        code,
        label: 'Hạng B',
        color: 'green',
        scopeText: 'Xe tải có khối lượng toàn bộ thiết kế ≤ 3,5 tấn',
        shortScopeText: 'KL toàn bộ thiết kế ≤ 3,5 tấn',
        isLegacy: false,
      };
    case 'B2':
      return {
        code,
        label: 'Hạng B2',
        color: 'green',
        scopeText: 'Bằng cũ còn hạn · Xe tải có trọng tải thiết kế dưới 3,5 tấn',
        shortScopeText: 'Bằng cũ · Trọng tải < 3,5 tấn',
        isLegacy: true,
      };
    case 'C1':
      return {
        code,
        label: 'Hạng C1',
        color: 'gold',
        scopeText: 'Xe tải có khối lượng toàn bộ thiết kế > 3,5 đến 7,5 tấn; gồm hạng B',
        shortScopeText: 'KL toàn bộ thiết kế ≤ 7,5 tấn',
        isLegacy: false,
      };
    case 'C':
      return {
        code,
        label: 'Hạng C',
        color: 'orange',
        scopeText: 'Xe tải có khối lượng toàn bộ thiết kế > 7,5 tấn; gồm hạng B và C1',
        shortScopeText: 'Xe tải đơn · Gồm B, C1',
        isLegacy: false,
      };
    case 'CE':
      return {
        code,
        label: 'Hạng CE',
        color: 'magenta',
        scopeText: 'Xe hạng C kéo rơ moóc trên 750 kg và đầu kéo kéo sơ mi rơ moóc',
        shortScopeText: 'Đầu kéo, Container',
        isLegacy: false,
      };
    case 'FC':
      return {
        code,
        label: 'Hạng FC',
        color: 'magenta',
        scopeText: 'Đầu kéo & Cont (Cũ → CE)',
        shortScopeText: 'Đầu kéo, Cont (Cũ → CE)',
        isLegacy: true,
      };
    default:
      return {
        code,
        label: `Hạng ${code}`,
        color: 'blue',
        scopeText: `GPLX hạng ${code}`,
        shortScopeText: `Hạng ${code}`,
        isLegacy: false,
      };
  }
}

export const DRIVER_LICENSE_SELECT_OPTIONS = [
  {
    label: 'Phân hạng mới (từ 01/01/2025)',
    options: [
      { value: 'B', label: 'Hạng B — KL toàn bộ thiết kế ≤ 3,5 tấn' },
      { value: 'C1', label: 'Hạng C1 — KL toàn bộ thiết kế > 3,5 đến 7,5 tấn' },
      { value: 'C', label: 'Hạng C — KL toàn bộ thiết kế > 7,5 tấn; gồm B, C1' },
      { value: 'CE', label: 'Hạng CE — Đầu kéo, Container (thay FC cũ)' },
    ],
  },
  {
    label: 'Bằng cấp cũ (còn giá trị đến hết hạn)',
    options: [
      { value: 'B2', label: 'Hạng B2 (cũ → B) — Xe tải ≤ 3.5T' },
      { value: 'FC', label: 'Hạng FC (cũ → CE) — Đầu kéo, Container' },
    ],
  },
];
