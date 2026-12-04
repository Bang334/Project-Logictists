import { expect, it } from 'vitest';
import { buildRouteStopLabels } from '../utils/routeStopLabels';

it('uses package identities when a route has separate pickups and one combined delivery', () => {
  expect(buildRouteStopLabels([
    { stop_type: 'PICKUP', order_id: 'order', allocation_id: 'left', items_loaded: ['a'], items_unloaded: [] },
    { stop_type: 'PICKUP', order_id: 'order', allocation_id: 'right', items_loaded: ['b1', 'b2'], items_unloaded: [] },
    { stop_type: 'DELIVERY', order_id: 'order', items_loaded: [], items_unloaded: ['b1'] },
    { stop_type: 'DELIVERY', order_id: 'order', items_loaded: [], items_unloaded: ['b2', 'a'] },
  ])).toEqual(['1', '2', '2', '1/2']);
});

it('uses the only known allocation for old data and leaves unknown returns unpaired', () => {
  expect(buildRouteStopLabels([
    { stop_type: 'DELIVERY', order_id: 'old', items_loaded: [], items_unloaded: [] },
    { stop_type: 'PICKUP', order_id: 'old', allocation_id: 'part-1', items_loaded: [], items_unloaded: [] },
    { stop_type: 'PICKUP', order_id: 'old', allocation_id: 'part-2', items_loaded: ['package-2'], items_unloaded: [] },
    { stop_type: 'DELIVERY', order_id: 'old', items_loaded: [], items_unloaded: [] },
    { stop_type: 'DELIVERY', order_id: 'old', allocation_id: 'part-1', items_loaded: [], items_unloaded: ['legacy'] },
    { stop_type: 'DELIVERY', order_id: 'old', allocation_id: 'part-2', items_loaded: [], items_unloaded: ['unknown'] },
  ])).toEqual(['—', '1', '2', '—', '1', '—']);
});
