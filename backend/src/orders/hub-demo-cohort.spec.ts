import { configuredAutomaticDemoOrders } from './hub-demo-cohort';

describe('configuredAutomaticDemoOrders', () => {
  afterEach(() => jest.restoreAllMocks());

  it('includes future orders from selected demo customers and keeps the existing order allowlist', () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      TMS_HUB_AUTO_DEMO_ORDER_IDS: 'old-order',
      TMS_HUB_AUTO_DEMO_CUSTOMER_IDS: ' demo-shop-a, ,demo-shop-b ',
      TMS_HUB_AUTO_INCLUDE_CREATED_FROM: '',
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
      TMS_HUB_AUTO_INCLUDE_CREATED_FROM: '',
    });

    expect(configuredAutomaticDemoOrders()).toEqual({ id: { in: ['old-order'] } });
  });

  it('includes new orders across customers while preserving the original selection', () => {
    const since = '2026-12-21T01:00:00.000Z';
    jest.replaceProperty(process, 'env', {
      ...process.env, TMS_HUB_AUTO_DEMO_ORDER_IDS: 'original',
      TMS_HUB_AUTO_DEMO_CUSTOMER_IDS: '', TMS_HUB_AUTO_INCLUDE_CREATED_FROM: since,
    });
    expect(configuredAutomaticDemoOrders()).toEqual({
      OR: [{ id: { in: ['original'] } }, { createdAt: { gte: new Date(since) } }],
    });
    process.env.TMS_HUB_AUTO_INCLUDE_CREATED_FROM = 'invalid';
    expect(() => configuredAutomaticDemoOrders()).toThrow('TMS_HUB_AUTO_INCLUDE_CREATED_FROM');
  });
});
