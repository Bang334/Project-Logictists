import { configuredAutomaticDemoOrders } from './hub-demo-cohort';

describe('configuredAutomaticDemoOrders', () => {
  afterEach(() => jest.restoreAllMocks());

  it('includes future orders from selected demo customers and keeps the existing order allowlist', () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      TMS_HUB_AUTO_DEMO_ORDER_IDS: 'old-order',
      TMS_HUB_AUTO_DEMO_CUSTOMER_IDS: ' demo-shop-a, ,demo-shop-b ',
    });

    expect(configuredAutomaticDemoOrders()).toEqual({
      OR: [{ id: { in: ['old-order'] } }, { customerId: { in: ['demo-shop-a', 'demo-shop-b'] } }],
    });
  });

  it('keeps the order-only filter when no demo customers are configured', () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      TMS_HUB_AUTO_DEMO_ORDER_IDS: 'old-order',
      TMS_HUB_AUTO_DEMO_CUSTOMER_IDS: '',
    });

    expect(configuredAutomaticDemoOrders()).toEqual({ id: { in: ['old-order'] } });
  });
});
