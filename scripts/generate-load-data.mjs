import { writeFile } from "node:fs/promises";
const total = Number(process.env.ORDER_TOTAL ?? 10000);
const rows = Array.from({ length: total }, (_, i) => ({ external_order_no: `ORDER_${String(i + 1).padStart(5, "0")}`, sku_code: i % 997 === 0 ? `INVALID_${i}` : `SKU_${String((i % 20000) + 1).padStart(5, "0")}`, quantity: 1 }));
await writeFile("test-data-10000-orders.json", JSON.stringify({ rows }));
console.log(`generated ${total} rows in test-data-10000-orders.json`);
