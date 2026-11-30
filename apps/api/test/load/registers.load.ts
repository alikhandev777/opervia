import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpus, tmpdir, totalmem } from 'node:os';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { PosQuote, PosShift, Product, StockAdjustment, UnitList } from '@erp/contracts';
import { idem, ownerSession, provisionTenant, type ApiResponse } from '../helpers/session.ts';
import { startTestApp, type TestApp } from '../helpers/test-app.ts';

const root = resolve(import.meta.dirname, '../../../..');
const registers = 20,
  products = 200,
  rounds = 6;
let t: TestApp;
let mediaDir: string;
beforeAll(async () => {
  mediaDir = mkdtempSync(join(tmpdir(), 'erp-load-media-'));
  t = await startTestApp({ env: { MEDIA_STORAGE_DIR: mediaDir } });
});
afterAll(async () => {
  try {
    await t?.close();
  } finally {
    if (mediaDir) rmSync(mediaDir, { recursive: true, force: true });
  }
});
function ok<T>(r: ApiResponse<T>): T {
  if (r.status < 200 || r.status >= 300)
    throw Error('Request failed ' + r.status + ' ' + JSON.stringify(r.body));
  return r.body;
}
it('measures the four Phase 8 workloads and restores their posted documents', async () => {
  const year = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Karachi' }).format(
    new Date(),
  );
  const tenant = await provisionTenant(t.app, 'BENCH', year),
    owner = await ownerSession(t.app, tenant);
  const unit = ok(await owner.get<UnitList>('/units')).items[0]!;
  const shifts: PosShift[] = [];
  const sessions: Awaited<ReturnType<typeof ownerSession>>[] = [];
  for (let i = 0; i < registers; i++) {
    const session = await ownerSession(t.app, tenant);
    sessions.push(session);
    await session.refreshCsrf();
    const register =
      i === 0
        ? { id: tenant.registerId }
        : ok(
            await owner.post<{ id: string }>('/registers', {
              code: 'R' + i,
              name: 'Load register ' + i,
              warehouseId: tenant.warehouseId,
              branchId: tenant.branchId,
            }),
          );
    shifts.push(
      ok(await owner.post<PosShift>('/pos/shifts', { registerId: register.id, openingFloat: '0' })),
    );
  }
  const date = shifts[0]!.businessDate,
    variants: string[] = [];
  for (let i = 0; i < products; i++) {
    const product = ok(
      await owner.post<Product>('/products', {
        name: 'Load product ' + i,
        productType: 'STOCK',
        baseUnitId: unit.id,
        defaultVariant: {
          retailPrice: '10',
          priceEffectiveFrom: date,
          barcode: 'BENCH' + String(i).padStart(5, '0'),
        },
      }),
    );
    variants.push(product.variants[0]!.id);
    if (i === 0) {
      const token = await owner.refreshCsrf();
      const image = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+YxZkAAAAASUVORK5CYII=',
        'base64',
      );
      const cookie = `erp_session=${owner.sessionCookie}; erp_csrf=${token}`;
      const upload = await t.app.inject({
        method: 'POST',
        url: `/api/v1/products/${product.id}/images`,
        headers: { cookie, 'x-csrf-token': token, 'content-type': 'image/png' },
        payload: image,
      });
      expect(upload.statusCode).toBe(201);
      const content = await t.app.inject({
        method: 'GET',
        url: `/api/v1/product-images/${upload.json().id}/content`,
        headers: { cookie },
      });
      expect(content.statusCode).toBe(200);
      expect(content.rawPayload.equals(image)).toBe(true);
    }
  }
  const opening = ok(
    await owner.post<StockAdjustment>('/stock-adjustments', {
      kind: 'OPENING',
      warehouseId: tenant.warehouseId,
      businessDate: date,
      reason: 'Synthetic release rehearsal',
      lines: variants
        .slice(0, registers)
        .map((variantId) => ({ variantId, quantity: '100', unitCost: '4' })),
    }),
  );
  ok(
    await owner.post(
      '/stock-adjustments/' + opening.id + '/post',
      { version: opening.version },
      idem(),
    ),
  );
  const samples: Record<string, number[]> = { barcode: [], list: [], checkout: [], report: [] };
  async function timed<T>(key: string, work: () => Promise<ApiResponse<T>>, measure: boolean) {
    const start = performance.now();
    const body = ok(await work());
    if (measure) samples[key]!.push(performance.now() - start);
    return body;
  }
  // A barrier launches one request per active register concurrently for each workload.
  async function batch(work: (i: number) => Promise<unknown>) {
    const results = await Promise.allSettled(shifts.map((_, i) => work(i)));
    for (const r of results) if (r.status === 'rejected') throw r.reason;
  }
  for (let round = 0; round <= rounds; round++) {
    const measure = round > 0;
    await batch((i) =>
      timed(
        'barcode',
        () => sessions[i]!.get('/barcodes/lookup?code=BENCH' + String(i).padStart(5, '0')),
        measure,
      ),
    );
    await batch((i) =>
      timed(
        'list',
        () => sessions[i]!.get('/products?q=Load%20product%20' + i + '&pageSize=25'),
        measure,
      ),
    );
    const commands = await Promise.all(
      shifts.map(async (s, i) => {
        const cart = { shiftId: s.id, lines: [{ variantId: variants[i]!, quantity: '1' }] };
        const quote = ok(await sessions[i]!.post<PosQuote>('/pos/quotes', cart));
        return {
          ...cart,
          quoteVersion: quote.quoteVersion,
          clientCommandId: randomUUID(),
          tenders: [{ method: 'CASH', amount: '10' }],
        };
      }),
    );
    await batch((i) =>
      timed(
        'checkout',
        () =>
          sessions[i]!.post('/pos/checkouts', commands[i], {
            'Idempotency-Key': commands[i]!.clientCommandId,
          }),
        measure,
      ),
    );
    await batch((i) =>
      timed(
        'report',
        () => sessions[i]!.get('/reports/trial-balance?fromDate=' + date + '&toDate=' + date),
        measure,
      ),
    );
  }
  const stats = Object.fromEntries(
    Object.entries(samples).map(([key, values]) => {
      values.sort((a, b) => a - b);
      return [
        key,
        { samples: values.length, p95Ms: Math.ceil(values[Math.ceil(values.length * 0.95) - 1]!) },
      ];
    }),
  );
  const parent = join(root, '.local', 'release-rehearsals');
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, 'run-'));
  const report = {
    date: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    ramGiB: Math.round(totalmem() / 2 ** 30),
    registers,
    products,
    postedSales: registers * (rounds + 1),
    stats,
  };
  writeFileSync(join(dir, 'load.json'), JSON.stringify(report, null, 2));
  console.log('[load]', JSON.stringify(report));
  const env = {
    ...process.env,
    DATABASE_URL: t.database!.url,
    RESTORE_DRILL_ADMIN_URL: process.env.TEST_DATABASE_ADMIN_URL,
    BACKUP_MEDIA_DIR: mediaDir,
    BACKUP_QUIESCED: '1', // no concurrent writers in this disposable test fixture
    OPS_BACKUP_DIR: dir,
    OPS_REQUIRE_MEDIA: '1',
    OPS_BACKUP_MAX_AGE_MINUTES: '60',
    OPS_OUTBOX_MAX_AGE_SECONDS: undefined,
  };
  const cli = (file: string, ...args: string[]) =>
    execFileSync(process.execPath, [join(root, 'scripts', file), ...args], {
      env,
      encoding: 'utf8',
      timeout: 120000,
    });
  cli('db-backup.ts', dir, '--with-media');
  const dump = join(
    dir,
    readdirSync(dir).find((f) => f.endsWith('.dump'))!,
  );
  // An old backup must still validate after the live source changes.
  ok(await owner.post('/vendors', { name: 'Added after backup' }));
  console.log('[drill]', cli('db-restore-drill.ts', dump).trim());
  const manifest = JSON.parse(readFileSync(dump + '.json', 'utf8'));
  expect(manifest.expected.counts.sales_invoices).toBe(report.postedSales);
  expect(JSON.parse(readFileSync(dump + '.restore-drill.json', 'utf8'))).toMatchObject({
    result: 'PASSED',
    mediaVerified: 1,
  });
  expect(JSON.parse(cli('ops-check.ts'))).toMatchObject({ result: 'PASSED' });
  console.log('[evidence]', dir);
  expect.soft(stats.barcode!.p95Ms).toBeLessThan(200);
  expect.soft(stats.list!.p95Ms).toBeLessThan(500);
  expect.soft(stats.checkout!.p95Ms).toBeLessThan(1500);
});
