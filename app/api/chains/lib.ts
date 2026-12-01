import { sql, type SQL } from "drizzle-orm";

import { requireEntityDatabase } from "@/lib/db/entity";


export type ChainRow = {
  id: string;
  code: string;
  name: string;
  iconUrl: string | null;
  updatedAt: string | null;
};

export type ChainExportRow = {
  code: string;
  name: string;
};

export type ChainsQuery = {
  page: number;
  pageSize: number;
  exactId?: string;
  id?: string;
  code?: string;
  name?: string;
};

function buildFilters({ exactId, id, code, name }: ChainsQuery): SQL[] {
  const filters: SQL[] = [];
  if (exactId) filters.push(sql`c.id = ${exactId}`);

  if (id) {
    filters.push(sql`(c.id ILIKE ${`%${id}%`} OR c.code ILIKE ${`%${id}%`} OR c.name ILIKE ${`%${id}%`})`);
  }
  if (code) {
    filters.push(sql`c.code ILIKE ${`%${code}%`}`);
  }
  if (name) {
    filters.push(sql`c.name ILIKE ${`%${name}%`}`);
  }

  return filters;
}

export async function fetchChainsFromDb(query: ChainsQuery) {
  const filters = buildFilters(query);
  const whereClause = filters.length ? sql`WHERE ${sql.join(filters, sql` AND `)}` : sql``;
  const offset = (query.page - 1) * query.pageSize;

  const [{ total }] = (await requireEntityDatabase().execute(sql`
    SELECT COUNT(*)::int AS total
    FROM chains c
    ${whereClause}
  `)) as { total: number }[];

  const rowsFromDb = (await requireEntityDatabase().execute(sql`
    SELECT
      c.id,
      c.code,
      c.name,
      c.icon_url AS "iconUrl",
      c.updated_at AS "updatedAt"
    FROM chains c
    ${whereClause}
    ORDER BY c.code ASC, c.id
    LIMIT ${query.pageSize}
    OFFSET ${offset}
  `)) as (Omit<ChainRow, "updatedAt"> & { updatedAt: string | Date | null })[];

  const rows: ChainRow[] = rowsFromDb.map(row => ({
    ...row,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt
  }));

  return { data: rows, total };
}

export async function fetchChainsForExport() {
  const rows = (await requireEntityDatabase().execute(sql`
    SELECT
      c.code,
      c.name
    FROM chains c
    ORDER BY c.code ASC
  `)) as ChainExportRow[];

  return rows;
}
