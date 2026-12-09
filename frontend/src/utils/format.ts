/**
 * Utility functions for formatting numbers, currency, and quantities across UI components.
 */

export const formatCurrency = (val: number): string =>
  new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val);

const wholeMoney = new Intl.NumberFormat('vi-VN');
export function formatCurrencyAmount(amount: string | null, currency = 'VND') {
  if (amount === null) return 'Chưa ghi nhận';
  const [integer, fraction] = amount.replace(/^-/, '').split('.');
  const decimals = fraction?.replace(/0+$/, '') || '';
  return `${amount.startsWith('-') ? '−' : ''}${wholeMoney.format(BigInt(integer))}${decimals ? ',' + decimals : ''} ${currency === 'VND' ? 'đ' : currency}`;
}

export const formatDecimal = (val: number | null | undefined, digits: number = 2): string => {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '0';
  return Number(val).toFixed(digits);
};
