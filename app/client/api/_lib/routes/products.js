import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { dayFirstDates } from '../export/excelDates.js';
import db from '../db/index.js';
import { parseProductWorkbook, validateProductRows, MissingColumnError, TooManyRowsError } from '../db/productImporter.js';
import apiCache from '../cache/apiCache.js';
import { sendRouteError } from '../http/errors.js';
import { requireQuotationModule, cleanFeatures } from '../quotations/module.js';
import { CUSTOMER_SALE_LINES } from '../customers/orders.js';
import { getProductStockActivity } from '../inventory/productActivity.js';
import { partNumbersReady, setNewPartNo, linkedProducts, useLinkedStock } from '../products/partNumbers.js';

const router = Router();

// A plain 3-column catalogue file needs far less headroom than the 25MB sales-record import cap.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

function handleUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'The file is too large (max 5MB).' });
      return res.status(400).json({ error: 'Could not read the uploaded file. Please try again.' });
    }
    if (err) return res.status(400).json({ error: 'Could not read the uploaded file. Please try again.' });
    next();
  });
}

router.get('/', async (req, res) => {
  try {
    const q = String(req.query.q ?? '').trim();
    const make = String(req.query.make ?? '').trim();
    const where = [];
    const params = [];
    if (q) {
      if (await partNumbersReady()) {
        where.push(`(description ILIKE ? OR part_no ILIKE ? OR new_part_no ILIKE ?)`);
        params.push(`%${q}%`, `%${q}%`, `%${q}%`);
      } else {
        where.push(`(description ILIKE ? OR part_no ILIKE ?)`);
        params.push(`%${q}%`, `%${q}%`);
      }
    }
    if (make) {
      where.push(`make ILIKE ?`);
      params.push(make);
    }
    const rows = await db
      .prepare(`SELECT * FROM product ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY description`)
      .all(...params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

router.get('/makes', requireQuotationModule, async (req, res) => {
  try {
    const rows = await db
      .prepare(`SELECT DISTINCT make FROM product WHERE make IS NOT NULL AND TRIM(make) <> '' ORDER BY make`)
      .all();
    res.json(rows.map((r) => r.make));
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Catalogue fields for the quotation module. Throws { status, message } on invalid input.
function readCatalogueProduct(body) {
  const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
  const partNo = String(body.part_no ?? body.partNo ?? '').trim();
  const name = String(body.description ?? body.name ?? '').trim();
  if (!partNo) fail('Part number is required.');
  if (!name) fail('Product name is required.');
  const rawPrice = body.default_price ?? body.list_price;
  const price = rawPrice === undefined || rawPrice === null || rawPrice === '' ? 0 : Number(rawPrice);
  if (!Number.isFinite(price) || price < 0) fail('List price must be 0 or more.');
  const features = cleanFeatures(body.key_features); // optional: a product may have none
  return {
    partNo,
    name,
    make: String(body.make ?? '').trim() || null,
    price,
    features,
    hsn: String(body.hsn_sac ?? body.hsnSac ?? '').trim() || null,
    unit: String(body.unit ?? '').trim() || 'Nos',
  };
}

const adminOnly = (action) => (req, res, next) =>
  req.user?.role === 'admin' ? next() : res.status(403).json({ error: `Only an admin can ${action} products.` });

// Registered before /:id so the literal path "intelligence-summary" can never be swallowed by the
// dynamic :id segment (Express matches routes in registration order).
router.get('/intelligence-summary', async (req, res) => {
  try {
    const products = await getAllProductIntelligence();
    const withSales = products.filter((p) => p.orderCount > 0);
    let topRevenueProduct = null;
    let topUnitsProduct = null;
    for (const p of withSales) {
      if (!topRevenueProduct || p.revenue > topRevenueProduct.revenue) {
        topRevenueProduct = { part_no: p.part_no, description: p.description, revenue: p.revenue };
      }
      if (!topUnitsProduct || p.unitsSold > topUnitsProduct.unitsSold) {
        topUnitsProduct = { part_no: p.part_no, description: p.description, unitsSold: p.unitsSold };
      }
    }
    res.json({
      products,
      summary: {
        totalProducts: products.length,
        productsWithSales: withSales.length,
        topRevenueProduct,
        topUnitsProduct,
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// The catalogue as an Excel file, with the same search and company (make) filter as the Products page, so "all the parts of the
// company I picked" is what you get. Same columns as the import template (plus Make), so the file can be edited and imported back.
// Registered before /:id, same reason as /intelligence-summary above.
router.get('/export.xlsx', async (req, res) => {
  try {
    const q = String(req.query.q ?? '').trim();
    const make = String(req.query.make ?? '').trim();
    const where = [];
    const params = [];
    if (q) {
      where.push(`(description ILIKE ? OR part_no ILIKE ?)`);
      params.push(`%${q}%`, `%${q}%`);
    }
    if (make) {
      where.push(`make ILIKE ?`);
      params.push(make);
    }
    const rows = await db
      .prepare(`SELECT part_no, description, hsn_sac, unit, default_price, make FROM product ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY part_no`)
      .all(...params);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Product Catalogue');
    sheet.columns = [
      { header: 'Part Code', key: 'partNo', width: 20 },
      { header: 'Description', key: 'productName', width: 48 },
      { header: 'HSN/SAC', key: 'hsnSac', width: 16 },
      { header: 'Unit', key: 'unit', width: 12 },
      { header: 'Price', key: 'price', width: 16 },
      { header: 'Make', key: 'make', width: 26 },
    ];
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF141B34' } };
    headerRow.alignment = { vertical: 'middle' };
    for (const r of rows) {
      sheet.addRow({ partNo: r.part_no, productName: r.description, hsnSac: r.hsn_sac || '', unit: r.unit || 'Nos', price: Number(r.default_price || 0), make: r.make || '' });
    }
    sheet.getColumn('partNo').numFmt = '@'; // part numbers like 00572561 keep their leading zeros
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    const label = (make || 'all').replace(/[^A-Za-z0-9 _-]/g, '').trim().replace(/\s+/g, '-') || 'all';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="products-${label}.xlsx"`);
    dayFirstDates(workbook); // dates as DD-MM-YYYY
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Registered before /:id, same reason as /intelligence-summary above.
router.get('/import/template', async (req, res) => {
  try {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Product Catalogue');
    
    sheet.columns = [
      { header: 'Part Code', key: 'partNo', width: 20 },
      { header: 'Description', key: 'productName', width: 42 },
      { header: 'HSN/SAC', key: 'hsnSac', width: 16 },
      { header: 'Unit', key: 'unit', width: 14 },
      { header: 'Price', key: 'price', width: 16 },
    ];

    // Style Header Row
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF141B34' },
    };
    headerRow.alignment = { vertical: 'middle' };

    // Sample Rows
    sheet.addRow({ partNo: 'TECH-P001', productName: 'Industrial Pressure Sensor 0-10 Bar', hsnSac: '9026', unit: 'Nos', price: 4500 });
    sheet.addRow({ partNo: 'TECH-P002', productName: 'Digital Temperature Controller 220V', hsnSac: '9032', unit: 'Nos', price: 2850 });
    sheet.addRow({ partNo: 'TECH-P003', productName: 'Stainless Steel Flanged Flow Meter', hsnSac: '9026', unit: 'Nos', price: 12400 });
    sheet.addRow({ partNo: 'TECH-P004', productName: '24V DC Solenoid Valve Normally Closed', hsnSac: '8481', unit: 'Nos', price: 1950 });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="product-catalogue-template.xlsx"');
    dayFirstDates(workbook); // dates as DD-MM-YYYY
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Parses + validates + classifies (new vs. update) but writes nothing to the database.
router.post('/import/preview', adminOnly('import'), handleUpload, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  let rawRows;
  try {
    rawRows = await parseProductWorkbook(req.file.buffer);
  } catch (err) {
    if (err instanceof MissingColumnError || err instanceof TooManyRowsError) {
      return res.status(400).json({ error: err.message });
    }
    return res.status(400).json({ error: 'Could not read the file. Please make sure it is a valid Excel workbook (.xlsx).' });
  }

  const { validRows, errorRows } = validateProductRows(rawRows);

  try {
    const partNos = validRows.map((r) => r.partNo);
    const existing = partNos.length
      ? await db.prepare(`SELECT part_no, description, default_price, hsn_sac, unit FROM product WHERE UPPER(part_no) = ANY(?)`).all(partNos.map(p => p.toUpperCase()))
      : [];
    const existingByPartNo = new Map(existing.map((r) => [r.part_no.toUpperCase(), r]));

    const newRows = [];
    const updateRows = [];
    for (const r of validRows) {
      const current = existingByPartNo.get(r.partNo.toUpperCase());
      if (current) {
        updateRows.push({
          rowNumber: r.rowNumber,
          productName: r.productName,
          partNo: r.partNo,
          hsnSac: r.hsnSac || current.hsn_sac || '',
          unit: r.unit || current.unit || 'Nos',
          currentPrice: Number(current.default_price || 0),
          newPrice: r.price,
        });
      } else {
        newRows.push({
          rowNumber: r.rowNumber,
          productName: r.productName,
          partNo: r.partNo,
          hsnSac: r.hsnSac || '',
          unit: r.unit || 'Nos',
          price: r.price,
        });
      }
    }

    res.json({
      summary: {
        totalRows: rawRows.length,
        newCount: newRows.length,
        updateCount: updateRows.length,
        errorCount: errorRows.length,
      },
      newRows,
      updateRows,
      errorRows,
      validRows,
    });
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// Commit: takes the validRows echoed back from the preview response as JSON (the file itself is
// never persisted or re-uploaded) and fully re-validates from scratch — the preview snapshot is
// never trusted, since the database could have changed in between.
router.post('/import', adminOnly('import'), async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!rows || rows.length === 0) return res.status(400).json({ error: 'No rows to import.' });
  if (rows.length > 2000) return res.status(400).json({ error: 'Too many rows to import at once (max 2,000).' });

  const rawRows = rows.map((r, i) => ({
    rowNumber: r.rowNumber ?? i + 1,
    productName: r.productName,
    partNo: r.partNo,
    price: r.price,
    hsnSac: r.hsnSac,
    unit: r.unit,
  }));
  const { validRows, errorRows } = validateProductRows(rawRows);
  if (errorRows.length > 0) {
    return res.status(400).json({ error: 'Some rows are invalid. No changes were made.', errorRows });
  }

  try {
    const partNoArr = validRows.map((r) => r.partNo);
    const nameArr = validRows.map((r) => r.productName);
    const priceArr = validRows.map((r) => r.price);
    const hsnArr = validRows.map((r) => r.hsnSac || null);
    const unitArr = validRows.map((r) => r.unit || 'Nos');

    const result = await db.transaction(async () => {
      return db
        .prepare(
          `INSERT INTO product (part_no, description, default_price, hsn_sac, unit)
           SELECT * FROM UNNEST(?::text[], ?::text[], ?::float8[], ?::text[], ?::text[])
           ON CONFLICT (part_no) DO UPDATE SET
             description = excluded.description,
             default_price = excluded.default_price,
             hsn_sac = COALESCE(NULLIF(excluded.hsn_sac, ''), product.hsn_sac),
             unit = COALESCE(NULLIF(excluded.unit, ''), product.unit)
           RETURNING part_no, (xmax = 0) AS inserted`
        )
        .all(partNoArr, nameArr, priceArr, hsnArr, unitArr);
    });

    const created = result.filter((r) => r.inserted).length;
    const updated = result.length - created;
    res.status(200).json({ created, updated, errors: 0 });
  } catch (err) {
    console.error('Failed to import products:', err);
    res.status(500).json({ error: 'Unable to import products. No changes were made. Please try again.' });
  }
});

// The original quotation form's "Save part to catalogue" (and its save step) posts a part number
// and description without key features. That request keeps its original behaviour: any signed-in
// user, and an existing part number returns the existing product. Requests carrying key_features
// come from the Products page and go through the admin-only catalogue route below.
async function createFromQuotationForm(req, res) {
  try {
    const { part_no, partNo, description, default_price, price, hsn_sac, hsnSac, unit } = req.body;
    const finalPartNo = (part_no || partNo || description || '').trim();
    const finalDesc = (description || part_no || partNo || '').trim();
    if (!finalPartNo) return res.status(400).json({ error: 'Part number or description is required' });

    // Check if product with this part_no already exists
    const existing = await db.prepare(`SELECT * FROM product WHERE UPPER(part_no) = UPPER(?)`).get(finalPartNo);
    if (existing) {
      return res.status(200).json(existing);
    }

    const info = await db
      .prepare(
        `INSERT INTO product (part_no, description, default_price, hsn_sac, unit)
         VALUES (?, ?, ?, ?, ?) RETURNING id`
      )
      .run(finalPartNo, finalDesc, Number(default_price ?? price ?? 0), hsn_sac || hsnSac || null, unit || 'Nos');

    const row = await db.prepare(`SELECT * FROM product WHERE id = ?`).get(info.lastInsertRowid);
    apiCache.invalidateTags(['dashboard', 'products']);
    res.status(201).json(row);
  } catch (err) {
    if (err.code === '23505') {
      const existing = await db.prepare(`SELECT * FROM product WHERE UPPER(part_no) = UPPER(?)`).get(req.body.part_no?.trim() || req.body.partNo?.trim());
      if (existing) return res.status(200).json(existing);
      return res.status(409).json({ error: 'A product with this part number already exists' });
    }
    console.error('Failed to create product:', err);
    res.status(500).json({ error: 'Failed to create product. Please try again.' });
  }
}

router.post('/', (req, res, next) => (Array.isArray(req.body?.key_features) ? next() : createFromQuotationForm(req, res)), adminOnly('add'), requireQuotationModule, async (req, res) => {
  try {
    const p = readCatalogueProduct(req.body);
    const existing = await db.prepare(`SELECT id FROM product WHERE UPPER(part_no) = UPPER(?)`).get(p.partNo);
    if (existing) return res.status(409).json({ error: `A product with part number ${p.partNo} already exists.` });

    const info = await db
      .prepare(
        `INSERT INTO product (part_no, description, make, default_price, key_features, hsn_sac, unit)
         VALUES (?, ?, ?, ?, ?::jsonb, ?, ?) RETURNING id`
      )
      .run(p.partNo, p.name, p.make, p.price, JSON.stringify(p.features), p.hsn, p.unit);

    const row = await db.prepare(`SELECT * FROM product WHERE id = ?`).get(info.lastInsertRowid);
    apiCache.invalidateTags(['dashboard', 'products']);
    res.status(201).json(row);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A product with this part number already exists.' });
    sendRouteError(res, err, 500, 'Failed to create product. Please try again.');
  }
});

router.put('/:id', adminOnly('edit'), requireQuotationModule, async (req, res) => {
  try {
    const existing = await db.prepare(`SELECT * FROM product WHERE id = ?`).get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Product not found' });
    const p = readCatalogueProduct({ hsn_sac: existing.hsn_sac, unit: existing.unit, ...req.body });
    const clash = await db.prepare(`SELECT id FROM product WHERE UPPER(part_no) = UPPER(?) AND id <> ?`).get(p.partNo, req.params.id);
    if (clash) return res.status(409).json({ error: `A product with part number ${p.partNo} already exists.` });
    await db
      .prepare(
        `UPDATE product SET part_no = ?, description = ?, make = ?, default_price = ?, key_features = ?::jsonb, hsn_sac = ?, unit = ? WHERE id = ?`
      )
      .run(p.partNo, p.name, p.make, p.price, JSON.stringify(p.features), p.hsn, p.unit, req.params.id);
    const row = await db.prepare(`SELECT * FROM product WHERE id = ?`).get(req.params.id);
    apiCache.invalidateTags(['dashboard', 'products']);
    res.json(row);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A product with this part number already exists.' });
    sendRouteError(res, err, 500, 'Failed to update product. Please try again.');
  }
});

// GET /api/products/linked?ids=1,2 : products linked by an old/new number (one carries the other's number), with their stock.
router.get('/linked', async (req, res) => {
  try {
    const ids = String(req.query.ids || '').split(',').filter((x) => /^\d+$/.test(x)).slice(0, 200).map(Number);
    res.json(await linkedProducts(ids, /^\d+$/.test(String(req.query.warehouse_id || '')) ? Number(req.query.warehouse_id) : null));
  } catch (err) {
    sendRouteError(res, err, 500, 'Something went wrong. Please try again.');
  }
});

// PUT /api/products/:id/new-part-no { new_part_no } : any signed-in user can add a new number; changing or clearing one is admin only.
router.put('/:id/new-part-no', async (req, res) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid product' });
    const row = await setNewPartNo(Number(req.params.id), req.body?.new_part_no, { admin: req.user?.role === 'admin' });
    apiCache.invalidateTags(['dashboard', 'products']);
    res.json(row);
  } catch (err) {
    sendRouteError(res, err, 500, 'Could not save the new part number. Please try again.');
  }
});

// POST /api/products/:id/use-linked-stock { warehouse_id, quantity } : supplies this number from the linked number's stock.
router.post('/:id/use-linked-stock', async (req, res) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid product' });
    res.json(await useLinkedStock({ productId: Number(req.params.id), warehouseId: Number(req.body?.warehouse_id), quantity: req.body?.quantity, user: req.user }));
  } catch (err) {
    sendRouteError(res, err, 500, 'Could not move the stock. Please try again.');
  }
});

router.get('/:id', async (req, res) => {
  try {
    const row = await db.prepare(`SELECT * FROM product WHERE id = ?`).get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Product not found' });
    res.json(row);
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// A trend is only reported as "growing"/"declining" beyond this relative change — smaller swings
// are reported as "stable" rather than implying a signal the data doesn't clearly support. Same
// calendar 6-month-vs-prior-6-month convention as Growth Opportunities (Step 6.3), so the two
// features can never disagree about what "recent" means.
const TREND_STABLE_THRESHOLD = 0.1;

// Bulk version of the /:id/intelligence calculation below, for the Product Intelligence report
// (Updating Step 5) — a few aggregated queries (GROUP BY part_no) instead of one request per
// product, avoiding N+1. Same formulas, same thresholds, same part_no join convention — hoisted
// function declaration, called by the route above (registered earlier in this file).
export async function getAllProductIntelligence() {
  const allProducts = await db.prepare(`SELECT id, part_no, description FROM product ORDER BY description`).all();

  const salesRows = await db
    .prepare(
      `SELECT LOWER(TRIM(part_no)) AS part_key,
              COUNT(*) AS order_count,
              COALESCE(SUM(total_amount), 0) AS revenue,
              COALESCE(SUM(qty), 0) AS units_sold,
              COUNT(DISTINCT company_name) AS customers,
              MIN(sale_date) AS first_sale_date,
              MAX(sale_date) AS last_sale_date
       FROM ${CUSTOMER_SALE_LINES} s
       WHERE needs_review = 0 AND part_no IS NOT NULL
       GROUP BY 1`
    )
    .all();
  const salesByPart = new Map(salesRows.map((r) => [r.part_key, r]));

  const trendRows = await db
    .prepare(
      `SELECT LOWER(TRIM(part_no)) AS part_key,
              SUM(CASE WHEN sale_date >= CURRENT_DATE - INTERVAL '6 months' THEN total_amount ELSE 0 END) AS recent_revenue,
              SUM(CASE WHEN sale_date >= CURRENT_DATE - INTERVAL '12 months' AND sale_date < CURRENT_DATE - INTERVAL '6 months' THEN total_amount ELSE 0 END) AS prior_revenue
       FROM ${CUSTOMER_SALE_LINES} s
       WHERE needs_review = 0 AND part_no IS NOT NULL
       GROUP BY 1`
    )
    .all();
  const trendByPart = new Map(trendRows.map((r) => [r.part_key, r]));
  const keyOf = (partNo) => String(partNo || '').trim().toLowerCase();

  // Same OR(product_id, part_no) matching as the single-product endpoint, done once for every
  // product via a LEFT JOIN instead of one query per product.
  const quotedRows = await db
    .prepare(
      `SELECT p.id AS product_id,
              COUNT(qi.id) AS quoted_line_count,
              COALESCE(SUM(qi.qty), 0) AS quoted_qty,
              COUNT(DISTINCT qi.quotation_id) AS quotation_count
       FROM product p
       LEFT JOIN quotation_item qi ON qi.product_id = p.id OR qi.part_no = p.part_no
       GROUP BY p.id`
    )
    .all();
  const quotedByProductId = new Map(quotedRows.map((r) => [r.product_id, r]));

  return allProducts.map((product) => {
    const sales = salesByPart.get(keyOf(product.part_no));
    const orderCount = sales ? Number(sales.order_count) : 0;
    const revenue = sales ? Number(sales.revenue) : 0;
    const unitsSold = sales ? Number(sales.units_sold) : 0;

    const trend = trendByPart.get(keyOf(product.part_no));
    const recentRevenue = trend ? Number(trend.recent_revenue) || 0 : 0;
    const priorRevenue = trend ? Number(trend.prior_revenue) || 0 : 0;
    let trendDirection = 'no_data';
    let pctChange = null;
    if (priorRevenue > 0) {
      pctChange = (recentRevenue - priorRevenue) / priorRevenue;
      trendDirection = Math.abs(pctChange) < TREND_STABLE_THRESHOLD ? 'stable' : pctChange > 0 ? 'growing' : 'declining';
    }

    const quoted = quotedByProductId.get(product.id);

    return {
      id: product.id,
      part_no: product.part_no,
      description: product.description,
      revenue,
      unitsSold,
      customers: sales ? Number(sales.customers) : 0,
      avgSellingPrice: unitsSold > 0 ? revenue / unitsSold : 0,
      orderCount,
      firstSaleDate: sales ? sales.first_sale_date : null,
      lastSaleDate: sales ? sales.last_sale_date : null,
      trendDirection,
      pctChange,
      quotedLineCount: quoted ? Number(quoted.quoted_line_count) : 0,
      quotedQty: quoted ? Number(quoted.quoted_qty) : 0,
      quotationCount: quoted ? Number(quoted.quotation_count) : 0,
    };
  });
}

router.get('/:id/intelligence', async (req, res) => {
  try {
    const product = await db.prepare(`SELECT id, part_no, description FROM product WHERE id = ?`).get(req.params.id);
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const [salesRow, quotedRow, purchasedRow] = await Promise.all([
      db
        .prepare(
          `SELECT
             COUNT(*) AS order_count,
             COALESCE(SUM(total_amount), 0) AS revenue,
             COALESCE(SUM(qty), 0) AS units_sold,
             COUNT(DISTINCT company_name) AS customers,
             MIN(sale_date) AS first_sale_date,
             MAX(sale_date) AS last_sale_date,
             COALESCE(SUM(CASE WHEN sale_date >= CURRENT_DATE - INTERVAL '6 months' THEN total_amount ELSE 0 END), 0) AS recent_revenue,
             COALESCE(SUM(CASE WHEN sale_date >= CURRENT_DATE - INTERVAL '12 months' AND sale_date < CURRENT_DATE - INTERVAL '6 months' THEN total_amount ELSE 0 END), 0) AS prior_revenue
           FROM ${CUSTOMER_SALE_LINES} s
           WHERE needs_review = 0 AND LOWER(TRIM(part_no)) = LOWER(TRIM(?))`
        )
        .get(product.part_no),
      db
        .prepare(
          `SELECT COUNT(*) AS quoted_line_count, COALESCE(SUM(qty), 0) AS quoted_qty, COUNT(DISTINCT quotation_id) AS quotation_count
           FROM quotation_item
           WHERE product_id = ? OR part_no = ?`
        )
        .get(product.id, product.part_no),
      db
        .prepare(
          `SELECT COUNT(DISTINCT po.id) AS times_purchased, COALESCE(SUM(qi.qty), 0) AS purchased_qty
           FROM purchase_order po
           JOIN quotation_item qi ON qi.quotation_id = po.quotation_id
           WHERE qi.product_id = ? OR qi.part_no = ?`
        )
        .get(product.id, product.part_no),
    ]);

    const sales = salesRow || {};
    const orderCount = Number(sales.order_count || 0);
    const revenue = Number(sales.revenue || 0);
    const unitsSold = Number(sales.units_sold || 0);

    const recentRevenue = Number(sales.recent_revenue || 0);
    const priorRevenue = Number(sales.prior_revenue || 0);
    // Stock in / out of the last 12 months (same numbers as the Stock In / Out report). A failure here must not hide the rest.
    const stock = await getProductStockActivity(product.id).catch((err) => {
      console.error('Product intelligence: stock activity failed:', err);
      return null;
    });

    let trendDirection = 'no_data';
    let pctChange = null;
    let trendBasis = 'revenue';
    let recentOut = 0;
    let priorOut = 0;
    if (priorRevenue > 0) {
      pctChange = (recentRevenue - priorRevenue) / priorRevenue;
      trendDirection = Math.abs(pctChange) < TREND_STABLE_THRESHOLD ? 'stable' : pctChange > 0 ? 'growing' : 'declining';
    } else if (stock && revenue === 0) {
      // No sales with a price: follow the units that went out of stock instead (last 6 months vs the 6 before).
      priorOut = stock.months.slice(0, 6).reduce((s, m) => s + m.out, 0);
      recentOut = stock.months.slice(6).reduce((s, m) => s + m.out, 0);
      if (priorOut > 0) {
        trendBasis = 'stock_out';
        pctChange = (recentOut - priorOut) / priorOut;
        trendDirection = Math.abs(pctChange) < TREND_STABLE_THRESHOLD ? 'stable' : pctChange > 0 ? 'growing' : 'declining';
      }
    }

    const quoted = quotedRow || {};
    const purchased = purchasedRow || {};

    res.json({
      product,
      sales: {
        revenue,
        unitsSold,
        customers: Number(sales.customers || 0),
        avgSellingPrice: unitsSold > 0 ? revenue / unitsSold : 0,
        orderCount,
        firstSaleDate: sales.first_sale_date || null,
        lastSaleDate: sales.last_sale_date || null,
      },
      trend: {
        direction: trendDirection,
        pctChange,
        recentRevenue,
        priorRevenue,
        basis: trendBasis,
        recentOut,
        priorOut,
      },
      stock,
      quotationActivity: {
        quotedLineCount: Number(quoted.quoted_line_count || 0),
        quotedQty: Number(quoted.quoted_qty || 0),
        quotationCount: Number(quoted.quotation_count || 0),
      },
      purchaseActivity: {
        timesPurchased: Number(purchased.times_purchased || 0),
        purchasedQty: Number(purchased.purchased_qty || 0),
      },
    });
  } catch (err) {
    console.error('Error fetching product intelligence:', err);
    res.status(500).json({ error: 'Failed to load product intelligence' });
  }
});

export default router;
