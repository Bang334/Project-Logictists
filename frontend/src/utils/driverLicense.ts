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
        scopeText: 'Lái xe tải ≤ 3.5T',
        shortScopeText: 'Xe tải ≤ 3.5T',
        isLegacy: false,
      };
    case 'B2':
      return {
        code,
        label: 'Hạng B2',
        color: 'green',
        scopeText: 'Lái xe ≤ 3.5T (Cũ → B)',
        shortScopeText: 'Xe ≤ 3.5T (Cũ → B)',
        isLegacy: true,
      };
    case 'C1':
      return {
        code,
        label: 'Hạng C1',
        color: 'gold',
        scopeText: 'Lái xe tải 3.5T – 7.5T',
        shortScopeText: 'Xe tải ≤ 7.5T',
        isLegacy: false,
      };
    case 'C':
      return {
        code,
        label: 'Hạng C',
        color: 'orange',
        scopeText: 'Lái xe tải > 7.5T & tải đơn',
        shortScopeText: 'Xe tải nặng (> 7.5T)',
        isLegacy: false,
      };
    case 'CE':
      return {
        code,
        label: 'Hạng CE',
        color: 'magenta',
        scopeText: 'Lái mọi xe & Đầu kéo/Cont',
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
      { value: 'B', label: 'Hạng B — Xe tải ≤ 3.5T (thay B2 cũ)' },
      { value: 'C1', label: 'Hạng C1 — Xe tải > 3.5T đến 7.5T' },
      { value: 'C', label: 'Hạng C — Xe tải > 7.5T & xe tải đơn' },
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
