import http from 'http';
import { spawn, ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import { createClient } from '@supabase/supabase-js';

// Load .env.local
const envPath = path.join(process.cwd(), '.env.local');
if (fs.existsSync(envPath)) {
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx !== -1) {
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  }
}

const PORT = 3089;
const BASE_URL = `http://localhost:${PORT}`;

function fetchUrlWithCookies(urlPath: string, cookieHeader?: string): Promise<{ status: number; durationMs: number; length: number }> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const url = new URL(urlPath, BASE_URL);
    const options: http.RequestOptions = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      headers: cookieHeader ? { Cookie: cookieHeader } : {},
    };

    const req = http.get(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          durationMs: Date.now() - start,
          length: Buffer.byteLength(data, 'utf8'),
        });
      });
    });
    req.on('error', (err) => {
      reject(err);
    });
    req.setTimeout(10000, () => {
      req.destroy();
      reject(new Error(`Timeout fetching ${urlPath}`));
    });
  });
}

async function waitForServer(maxAttempts = 30): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      await fetchUrlWithCookies('/robots.txt');
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 800));
    }
  }
  return false;
}

async function runAuthenticatedPageTests() {
  console.log('\n====================================================');
  console.log('    DYNISH 2.0 AUTHENTICATED OWNER PORTAL AUDIT     ');
  console.log('====================================================\n');

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const supabase = createClient(supabaseUrl, serviceKey);

  const { data: shops } = await supabase.from('shops').select('id, name, owner_phone, slug').limit(1);
  if (!shops || shops.length === 0) {
    console.error('No shops found in database to test owner portal');
    process.exit(1);
  }

  const testShop = shops[0];
  console.log(`Using Test Store: "${testShop.name}" (ID: ${testShop.id}, Owner Phone: +91 ${testShop.owner_phone})\n`);

  const cookieHeader = `dynish_phone=${testShop.owner_phone}; dynish_shop_id=${testShop.id}`;

  const nextBin = path.join(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next');
  const serverProcess: ChildProcess = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT)], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });

  try {
    const isReady = await waitForServer();
    if (!isReady) {
      console.error('Server failed to start');
      process.exit(1);
    }

    const authenticatedRoutes = [
      { path: '/owner/billing', name: 'Counter Billing Screen' },
      { path: '/owner/dashboard', name: 'Analytics Dashboard' },
      { path: '/owner/catalog', name: 'Catalog Manager' },
      { path: '/owner/customers', name: 'Customer Directory' },
      { path: '/owner/offers', name: 'Campaigns & Offers' },
      { path: '/owner/settings', name: 'Store Settings' },
      { path: '/owner/standee', name: 'QR Standee Generator' },
      { path: '/owner/subscription', name: 'Subscription & Pricing' },
    ];

    let allPassed = true;

    for (const r of authenticatedRoutes) {
      try {
        const res = await fetchUrlWithCookies(r.path, cookieHeader);
        const isHealthy = res.status === 200;
        const icon = isHealthy ? '✓ PASS' : '✗ FAIL';
        const lengthKb = (res.length / 1024).toFixed(1);

        console.log(`  ${icon} [${res.status}] ${r.name.padEnd(28)} ${r.path.padEnd(25)} (${res.durationMs}ms, ${lengthKb} KB)`);
        if (!isHealthy) allPassed = false;
      } catch (err: any) {
        console.log(`  ✗ FAIL [ERR] ${r.name.padEnd(28)} ${r.path.padEnd(25)}: ${err.message}`);
        allPassed = false;
      }
    }

    console.log('\n====================================================');
    console.log(allPassed ? '  ALL AUTHENTICATED OWNER PAGES RENDERED 200 OK!' : '  SOME PAGES ENCOUNTERED AN ISSUE');
    console.log('====================================================\n');

    if (!allPassed) process.exit(1);
  } finally {
    serverProcess.kill('SIGTERM');
  }
}

runAuthenticatedPageTests().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
