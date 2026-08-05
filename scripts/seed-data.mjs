import postgres from "postgres";
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (!url) throw new Error("DATABASE_URL is required");
const sql = postgres(url, { prepare: false, max: 4 });
const total = Number(process.env.SKU_TOTAL ?? 20000);
await sql`create table if not exists sku_master (id text primary key, sku_code text not null unique, name text not null default '', spec text not null default '', unit text not null default '', created_at timestamptz not null default now())`;
for (let offset = 0; offset < total; offset += 1000) {
  const values = Array.from({ length: Math.min(1000, total - offset) }, (_, i) => { const n = offset + i + 1; return { id: `seed_${n}`, sku_code: `SKU_${String(n).padStart(5, "0")}`, name: `商品 ${n}`, spec: "标准规格", unit: "件" }; });
  await sql`insert into sku_master ${sql(values, "id", "sku_code", "name", "spec", "unit")} on conflict (sku_code) do update set name=excluded.name,spec=excluded.spec,unit=excluded.unit`;
}
await sql.end(); console.log(`seeded ${total} SKUs`);
