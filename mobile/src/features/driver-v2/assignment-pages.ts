type DriverPage<Row> = { driver: { id: string }; items: readonly Row[]; nextOffset: number | null };

export async function readAssignmentPages<Row extends { trip: { id: string } }>(
  first: DriverPage<Row>,
  fetchPage: (offset: number) => Promise<DriverPage<Row>>,
  isCurrent: () => boolean,
) {
  const rows = new Map<string, Row>();
  let page = first;
  let offset = 0;
  while (isCurrent()) {
    if (page.driver.id !== first.driver.id) throw new Error("WRONG_DRIVER_SCOPE");
    for (const row of page.items) {
      if (rows.has(row.trip.id)) throw new Error("DRIVER_ASSIGNMENT_PAGE_CHANGED");
      rows.set(row.trip.id, row);
    }
    const next = page.nextOffset;
    if (next === null) return [...rows.values()];
    if (next <= offset || next > 100000) throw new Error("INVALID_DRIVER_ASSIGNMENT_PAGE");
    offset = next;
    page = await fetchPage(offset);
  }
  return null;
}
