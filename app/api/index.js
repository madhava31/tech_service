import express from 'express';
import cors from 'cors';
import { resolveCorsOrigin } from '../client/api/_lib/http/cors.js';
import cookieParser from 'cookie-parser';

import db, { releaseConnectionsAfterResponse } from '../client/api/_lib/db/index.js';
import { requireAuth } from '../client/api/_lib/auth/middleware.js';

import authRouter from '../client/api/_lib/routes/auth.js';
import adminRouter from '../client/api/_lib/routes/admin.js';
import companiesRouter from '../client/api/_lib/routes/companies.js';
import productsRouter from '../client/api/_lib/routes/products.js';
import quotationsRouter from '../client/api/_lib/routes/quotations.js';
import purchaseOrdersRouter from '../client/api/_lib/routes/purchaseOrders.js';
import sentPosRouter from '../client/api/_lib/routes/sentPos.js';
import performaInvoicesRouter from '../client/api/_lib/routes/performaInvoices.js';
import dashboardRouter from '../client/api/_lib/routes/dashboard.js';
import reportsRouter from '../client/api/_lib/routes/reports.js';
import settingsRouter from '../client/api/_lib/routes/settings.js';
import bulkEmailRouter from '../client/api/_lib/routes/bulkEmail.js';
import importsRouter from '../client/api/_lib/routes/imports.js';
import aiRouter from '../client/api/_lib/routes/ai.js';
import opportunitiesRouter from '../client/api/_lib/routes/opportunities.js';
import engineersRouter from '../client/api/_lib/routes/engineers.js';
import saleReportsRouter from '../client/api/_lib/routes/saleReports.js';
import inventoryRouter from '../client/api/_lib/routes/inventory.js';
import analysisRouter from '../client/api/_lib/routes/analysis.js';
import exportRouter from '../client/api/_lib/routes/export.js';
import integrationRouter from '../client/api/_lib/routes/integration.js';
import salesRequestsRouter from '../client/api/_lib/routes/salesRequests.js';
import { liveFeedRouter, keysRouter } from '../client/api/_lib/export/liveExport.js';
import firmsRouter from '../client/api/_lib/routes/firms.js';
import branchesRouter from '../client/api/_lib/routes/branches.js';
import deliveryChallansRouter from '../client/api/_lib/routes/deliveryChallans.js';
import { getSalesOverview } from '../client/api/_lib/sales/overview.js';
import salesRouter from '../client/api/_lib/routes/sales.js';
import procurementRouter from '../client/api/_lib/routes/procurement.js';
import searchRouter from '../client/api/_lib/routes/search.js';

import compression from 'compression';
import { apiCache } from '../client/api/_lib/cache/apiCache.js';
import {
  initPgNotificationListener,
  broadcastEvent,
  handleSseConnection,
  ALLOWED_TAGS,
} from '../client/api/_lib/db/events.js';

export function getMutationTags(path, customTags) {
  if (Array.isArray(customTags) && customTags.length > 0) {
    return customTags.filter((t) => ALLOWED_TAGS.has(t));
  }
  const tags = new Set();
  const p = (path || '').toLowerCase();

  if (p.includes('/quotation')) {
    tags.add('quotations');
    tags.add('dashboard');
    tags.add('opportunities');
  }
  if (p.includes('/sale')) {
    tags.add('sales');
    tags.add('dashboard');
    tags.add('opportunities');
    tags.add('engineers');
    tags.add('reports');
  }
  if (p.includes('/compan')) {
    tags.add('companies');
    tags.add('dashboard');
    tags.add('opportunities');
  }
  if (p.includes('/product')) {
    tags.add('products');
    tags.add('dashboard');
    tags.add('inventory');
  }
  if (p.includes('/inventory') || p.includes('/stock') || p.includes('/warehouse')) {
    tags.add('inventory');
    tags.add('products');
    tags.add('dashboard');
  }
  if (p.includes('/engineer')) {
    tags.add('engineers');
    tags.add('dashboard');
    tags.add('sales');
  }
  if (p.includes('/purchase-order')) {
    tags.add('purchase_orders');
    tags.add('dashboard');
    tags.add('quotations');
  }
  if (p.includes('/performa-invoice')) {
    tags.add('performa_invoices');
    tags.add('dashboard');
    tags.add('quotations');
  }
  if (p.includes('/firm')) {
    tags.add('firms');
    tags.add('dashboard');
    tags.add('settings');
  }
  if (p.includes('/branch')) {
    tags.add('branches');
    tags.add('firms');
    tags.add('dashboard');
    tags.add('settings');
  }
  if (p.includes('/settings')) {
    tags.add('settings');
    tags.add('dashboard');
    tags.add('quotations');
  }
  if (p.includes('/admin')) {
    tags.add('admin');
    tags.add('engineers');
    tags.add('dashboard');
  }
  if (p.includes('/report')) {
    tags.add('reports');
    tags.add('sales');
    tags.add('companies');
    tags.add('products');
    tags.add('dashboard');
  }
  if (p.includes('/opportunit')) {
    tags.add('opportunities');
    tags.add('dashboard');
  }

  return Array.from(tags).filter((t) => ALLOWED_TAGS.has(t));
}

const app = express();

if (process.env.DATABASE_URL && process.env.NODE_ENV !== 'test') {
  initPgNotificationListener(process.env.DATABASE_URL);
}

app.set('trust proxy', 1);
// On Vercel, give the pool time to close idle connections after each response (see db/index.js).
app.use(releaseConnectionsAfterResponse);
// API responses are never cached (Cache-Control: no-store below), so ETags only produce 304 replies.
// Turn them off so every successful API call answers 200.
app.set('etag', false);

const allowedOrigin = resolveCorsOrigin();

app.use(
  cors({
    origin: allowedOrigin,
    credentials: true,
  })
);

// High-performance gzip/deflate response compression
app.use(
  compression({
    level: 6,
    threshold: 512,
    filter: (req, res) => {
      if (req.headers['x-no-compression']) return false;
      return compression.filter(req, res);
    },
  })
);

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Normalize URL from Vercel edge rewrite (req.originalUrl, x-matched-path, x-invoke-path)
app.use((req, res, next) => {
  const orig =
    (req.originalUrl && !req.originalUrl.endsWith('/index.js') && !req.originalUrl.endsWith('/index') && req.originalUrl) ||
    (req.headers['x-matched-path'] && !req.headers['x-matched-path'].endsWith('/index.js') && req.headers['x-matched-path']) ||
    (req.headers['x-invoke-path'] && !req.headers['x-invoke-path'].endsWith('/index.js') && req.headers['x-invoke-path']);

  if (orig) {
    req.url = orig;
  }
  if (!req.url.startsWith('/api')) {
    req.url = '/api' + (req.url.startsWith('/') ? req.url : '/' + req.url);
  }
  next();
});

// Security and caching headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }

  if (req.path.startsWith('/api')) {
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
    res.setHeader('Vary', 'Accept-Encoding, Cookie');
  }

  // Defer cache invalidation and notification until AFTER route handler runs and response finishes
  // Never broadcast when validation, authorization, or database operations failed
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300 && !res.locals.mutationFailed) {
        const tags = getMutationTags(req.path, res.locals.mutationTags);
        if (tags.length > 0) {
          apiCache.invalidateTags(tags);
          broadcastEvent(db.pool, {
            entity: req.path,
            action: req.method,
            tags,
          }).catch(() => {});
        }
      }
    });
  }
  next();
});

// Health check
app.get('/api/health', async (req, res) => {
  // /api/health?db=1 also checks the database link. On failure only a short error code is returned
  // (e.g. 28P01 wrong password, ECONNRESET, XX000 pooler), never the message or any connection detail.
  if (req.query.db !== '1') return res.json({ ok: true });
  try {
    await db.prepare('SELECT 1 AS ok').get();
    res.json({ ok: true, db: 'ok' });
  } catch (err) {
    res.status(503).json({ ok: false, db: 'error', code: String(err?.code || err?.name || 'unknown').slice(0, 40) });
  }
});

// Real-time Server-Sent Events stream for cache invalidation
app.get('/api/events', requireAuth, handleSseConnection);

// Core PostgreSQL API routes
// Read-only data for the Technicon Sales app, opened by a key (ERP_INTEGRATION_KEY), not a login. 404 while the key is unset.
app.use('/api/integration/v1', integrationRouter);
app.use('/api/auth', authRouter);
app.use('/api/sales-requests', requireAuth, salesRequestsRouter);
app.use('/api/companies', requireAuth, companiesRouter);
app.use('/api/products', requireAuth, productsRouter);
app.use('/api/quotations', requireAuth, quotationsRouter);
app.use('/api/purchase-orders', requireAuth, purchaseOrdersRouter);
// POs Technicon sends to its suppliers (migration 016).
app.use('/api/sent-pos', requireAuth, sentPosRouter);
app.use('/api/performa-invoices', requireAuth, performaInvoicesRouter);
app.use('/api/dashboard', requireAuth, dashboardRouter);
app.use('/api/reports', requireAuth, reportsRouter);
app.use('/api/settings', requireAuth, settingsRouter);
app.use('/api/imports', requireAuth, importsRouter);
app.use('/api/ai', requireAuth, aiRouter);
app.use('/api/opportunities', requireAuth, opportunitiesRouter);
app.use('/api/engineers', requireAuth, engineersRouter);
app.use('/api/sale-reports', requireAuth, saleReportsRouter);
app.use('/api/inventory', requireAuth, inventoryRouter);
app.use('/api/analysis', requireAuth, analysisRouter);
// Live Excel link: the feed is read with a private key (no login cookie), the key routes need the login.
app.use('/api/export/live', liveFeedRouter);
app.use('/api/export/keys', requireAuth, keysRouter);
app.use('/api/export', requireAuth, exportRouter);
app.get('/api/sales/pipeline/export', requireAuth, (req, res, next) => {
  req.url = '/pipeline';
  exportRouter(req, res, next);
});
app.get('/api/sales/follow-ups/export', requireAuth, (req, res, next) => {
  req.url = '/follow-ups';
  exportRouter(req, res, next);
});
app.use('/api/admin', adminRouter);

// PostgreSQL Sales Overview endpoint ({ kpis, pipeline }, as the Sales Overview page expects)
app.get('/api/sales/overview', requireAuth, async (req, res) => {
  try {
    res.json(await getSalesOverview());
  } catch (err) {
    console.error('Failed to load sales overview:', err);
    res.status(500).json({ error: 'Failed to load sales overview' });
  }
});

// Remaining /api/sales routes (pipeline, follow-ups, orders, pending, activity, reports, ...)
app.use('/api/sales', requireAuth, salesRouter);
app.use('/api/procurement', requireAuth, procurementRouter);
app.use('/api/search', requireAuth, searchRouter);

app.use('/api/firms', requireAuth, firmsRouter);
app.use('/api/branches', requireAuth, branchesRouter);
app.use('/api/delivery-challans', requireAuth, deliveryChallansRouter);
app.use('/api/bulk-email', requireAuth, bulkEmailRouter);

app.use((err, req, res, next) => {
  console.error('Unhandled API error:', err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

export default app;
