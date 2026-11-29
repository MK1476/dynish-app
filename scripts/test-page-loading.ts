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

const PORT = 3088;
const BASE_URL = `http://localhost:${PORT}`;

function fetchUrl(urlPath: string): Promise<{ status: number; durationMs: number; length: number; contentType: string }> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const req = http.get(`${BASE_URL}${urlPath}`, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode || 0,
          durationMs: Date.now() - start,
          length: Buffer.byteLength(data, 'utf8'),
          contentType: res.headers['content-type'] || '',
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
      await fetchUrl('/robots.txt');
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 800));
    }
  }
  return false;
}

async function runPageLoadingTests() {
  console.log('\n====================================================');
  console.log('       DYNISH 2.0 PAGE & UI LOADING AUDIT           ');
  console.log('====================================================\n');

  // Find a real shop slug or id to test public storefront
  let sampleStorePath = '/store/demo';
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (supabaseUrl && serviceKey) {
      const supabase = createClient(supabaseUrl, serviceKey);
      const { data: shops } = await supabase.from('shops').select('id, slug').limit(1);
      if (shops && shops.length > 0) {
        sampleStorePath = `/store/${shops[0].slug || shops[0].id}`;
      }
    }
  } catch {}

  const routesToTest = [
    { path: '/', name: 'Landing Page' },
    { path: '/owner/login', name: 'Owner Login Screen' },
    { path: '/owner/onboarding', name: 'Store Onboarding Flow' },
    { path: '/owner/billing', name: 'Counter Billing Screen' },
    { path: '/owner/catalog', name: 'Catalog Manager' },
    { path: '/owner/customers', name: 'Customer Directory' },
    { path: '/owner/dashboard', name: 'Analytics Dashboard' },
    { path: '/owner/offers', name: 'Campaigns & Offers' },
    { path: '/owner/settings', name: 'Store Settings' },
    { path: '/owner/standee', name: 'QR Standee Generator' },
    { path: '/owner/subscription', name: 'Subscription & Pricing' },
    { path: '/admin', name: 'Admin Gate / Operations' },
    { path: sampleStorePath, name: 'Live Customer Storefront' },
    { path: '/terms', name: 'Terms of Service' },
    { path: '/privacy', name: 'Privacy Policy' },
    { path: '/robots.txt', name: 'Robots TXT' },
    { path: '/sitemap.xml', name: 'Sitemap XML' },
    { path: '/manifest.json', name: 'PWA Web Manifest' },
    { path: '/dynish-logo.png', name: 'Dynish Official Logo' },
  ];

  console.log(`Starting Next.js production server on port ${PORT}...`);

  // Start next server with port 3088
  const nextBin = path.join(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next');
  const serverProcess: ChildProcess = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT)], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });

  try {
    const isReady = await waitForServer();
    if (!isReady) {
      console.error('Failed to start test server within 25 seconds');
      process.exit(1);
    }
    console.log('Production server listening. Running route load tests...\n');

    let allPassed = true;

    for (const r of routesToTest) {
      try {
        const res = await fetchUrl(r.path);
        // Note: redirects (307/302) are normal for protected routes when unauthenticated
        const isHealthy = res.status >= 200 && res.status < 400;
        const icon = isHealthy ? '✓ PASS' : '✗ FAIL';
        const lengthKb = (res.length / 1024).toFixed(1);

        console.log(`  ${icon} [${res.status}] ${r.name.padEnd(28)} ${r.path.padEnd(25)} (${res.durationMs}ms, ${lengthKb} KB)`);

        if (!isHealthy) {
          allPassed = false;
        }
      } catch (err: any) {
        console.log(`  ✗ FAIL [ERR] ${r.name.padEnd(28)} ${r.path.padEnd(25)}: ${err.message}`);
        allPassed = false;
      }
    }

    console.log('\n====================================================');
    console.log(allPassed ? '  ALL 19 ROUTES LOADED & RESPONDED CLEANLY!' : '  SOME ROUTES ENCOUNTERED ISSUES');
    console.log('====================================================\n');

    if (!allPassed) {
      process.exit(1);
    }
  } finally {
    serverProcess.kill('SIGTERM');
  }
}

runPageLoadingTests().catch((err) => {
  console.error('Page test error:', err);
  process.exit(1);
});
