import * as fs from 'fs';
import * as path from 'path';
import { createClient } from '@supabase/supabase-js';

// Color formatting
const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const CYAN = '\x1b[36m';
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';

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

interface HealthResult {
  category: string;
  item: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  details: string;
  latencyMs?: number;
}

const results: HealthResult[] = [];

function record(category: string, item: string, status: 'PASS' | 'WARN' | 'FAIL', details: string, latencyMs?: number) {
  results.push({ category, item, status, details, latencyMs });
  const icon = status === 'PASS' ? `${GREEN}✓ PASS${RESET}` : status === 'WARN' ? `${YELLOW}⚠ WARN${RESET}` : `${RED}✗ FAIL${RESET}`;
  const latencyStr = latencyMs !== undefined ? ` (${latencyMs}ms)` : '';
  console.log(`  ${icon} [${category}] ${BOLD}${item}${RESET}: ${details}${latencyStr}`);
}

async function runHealthCheck() {
  console.log(`\n${CYAN}${BOLD}====================================================${RESET}`);
  console.log(`${CYAN}${BOLD}       DYNISH 2.0 COMPREHENSIVE SYSTEM AUDIT        ${RESET}`);
  console.log(`${CYAN}${BOLD}====================================================${RESET}\n`);

  // 1. ENVIRONMENT CONFIGURATION AUDIT
  console.log(`${BOLD}1. Environment Configuration Audit${RESET}`);
  const envVars = [
    { name: 'NEXT_PUBLIC_SUPABASE_URL', required: true, pattern: /^https:\/\/[a-z0-9-]+\.supabase\.co$/ },
    { name: 'NEXT_PUBLIC_SUPABASE_ANON_KEY', required: true, minLen: 50 },
    { name: 'SUPABASE_SERVICE_ROLE_KEY', required: true, minLen: 50 },
    { name: 'NEXT_PUBLIC_RAZORPAY_KEY_ID', required: false, minLen: 10 },
    { name: 'RAZORPAY_KEY_ID', required: false, minLen: 10 },
    { name: 'RAZORPAY_KEY_SECRET', required: false, minLen: 10 },
    { name: 'MSG91_AUTH_KEY', required: false, minLen: 10 },
    { name: 'ADMIN_PIN', required: false, minLen: 4 },
  ];

  for (const env of envVars) {
    const val = process.env[env.name];
    if (!val) {
      if (env.required) {
        record('ENV', env.name, 'FAIL', 'Missing required environment variable');
      } else {
        record('ENV', env.name, 'WARN', 'Optional environment variable is unset');
      }
    } else {
      if (env.pattern && !env.pattern.test(val)) {
        record('ENV', env.name, 'WARN', `Set but does not match expected format (${val.slice(0, 15)}...)`);
      } else if (env.minLen && val.length < env.minLen) {
        record('ENV', env.name, 'WARN', `Set but unexpectedly short (${val.length} chars)`);
      } else {
        const masked = val.length > 12 ? `${val.slice(0, 6)}...${val.slice(-4)}` : '****';
        record('ENV', env.name, 'PASS', `Configured properly (${masked})`);
      }
    }
  }

  // 2. LIVE SUPABASE DB CONNECTIVITY & LATENCY
  console.log(`\n${BOLD}2. Supabase Live Database Connectivity${RESET}`);
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    record('DATABASE', 'Connection', 'FAIL', 'Cannot connect to Supabase: Missing credentials');
    return;
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const pingStart = Date.now();
  try {
    const { data: pingData, error: pingErr } = await supabase.from('shops').select('id').limit(1);
    const pingLatency = Date.now() - pingStart;
    if (pingErr) {
      record('DATABASE', 'Ping Test', 'FAIL', `Query error: ${pingErr.message}`, pingLatency);
    } else {
      record('DATABASE', 'Ping Test', 'PASS', `Connected successfully to Supabase PostgreSQL`, pingLatency);
    }
  } catch (err: any) {
    record('DATABASE', 'Ping Test', 'FAIL', `Exception connecting: ${err.message}`, Date.now() - pingStart);
  }

  // 3. TABLE AUDIT & RECORD COUNTS
  console.log(`\n${BOLD}3. Database Tables & Record Statistics${RESET}`);
  const tables = [
    'shops',
    'categories',
    'items',
    'customers',
    'transactions',
    'offers',
    'subscriptions',
    'shop_views',
    'customer_offers',
  ];

  for (const table of tables) {
    const start = Date.now();
    try {
      const { count, error } = await supabase
        .from(table)
        .select('*', { count: 'exact', head: true });
      const lat = Date.now() - start;

      if (error) {
        // Check if table missing
        if (error.code === '42P01') {
          record('TABLES', table, 'FAIL', `Table does not exist in public schema (run 008 migration)`, lat);
        } else {
          record('TABLES', table, 'WARN', `Access returned error: ${error.message} (${error.code})`, lat);
        }
      } else {
        record('TABLES', table, 'PASS', `Active with ${count ?? 0} record(s)`, lat);
      }
    } catch (err: any) {
      record('TABLES', table, 'FAIL', `Exception: ${err.message}`, Date.now() - start);
    }
  }

  // 4. SCHEMA COLUMNS VERIFICATION (MIGRATIONS 001 - 008)
  console.log(`\n${BOLD}4. Schema Columns Verification (Feature Columns)${RESET}`);

  // Test shops columns: slug, whatsapp_template, instagram_handle, youtube_url
  try {
    const { data: shopSample, error: shopColErr } = await supabase
      .from('shops')
      .select('id, name, owner_phone, slug, whatsapp_template, instagram_handle, youtube_url')
      .limit(1);

    if (shopColErr) {
      record('SCHEMA', 'shops columns (slug, social links, template)', 'WARN', `Column query error: ${shopColErr.message}`);
    } else {
      record('SCHEMA', 'shops columns (slug, social links, template)', 'PASS', 'Columns slug, whatsapp_template, instagram_handle, youtube_url exist and accessible');
    }
  } catch (err: any) {
    record('SCHEMA', 'shops columns', 'FAIL', `Exception checking shops schema: ${err.message}`);
  }

  // Test offers columns: valid_until
  try {
    const { data: offerSample, error: offerColErr } = await supabase
      .from('offers')
      .select('id, title, discount_value, valid_until')
      .limit(1);

    if (offerColErr) {
      record('SCHEMA', 'offers column (valid_until)', 'WARN', `Column valid_until missing or inaccessible: ${offerColErr.message}`);
    } else {
      record('SCHEMA', 'offers column (valid_until)', 'PASS', 'Column valid_until exists and accessible');
    }
  } catch (err: any) {
    record('SCHEMA', 'offers columns', 'FAIL', `Exception checking offers schema: ${err.message}`);
  }

  // Test customer_offers table structure
  try {
    const { data: coSample, error: coErr } = await supabase
      .from('customer_offers' as any)
      .select('id, customer_id, shop_id, title, status, expires_at')
      .limit(1);

    if (coErr) {
      record('SCHEMA', 'customer_offers table structure', 'WARN', `customer_offers query error: ${coErr.message}`);
    } else {
      record('SCHEMA', 'customer_offers table structure', 'PASS', 'Table customer_offers exists with required fields');
    }
  } catch (err: any) {
    record('SCHEMA', 'customer_offers structure', 'FAIL', `Exception: ${err.message}`);
  }

  // Test shop_views table structure
  try {
    const { data: svSample, error: svErr } = await supabase
      .from('shop_views' as any)
      .select('id, shop_id, view_date, view_count')
      .limit(1);

    if (svErr) {
      record('SCHEMA', 'shop_views table structure', 'WARN', `shop_views query error: ${svErr.message}`);
    } else {
      record('SCHEMA', 'shop_views table structure', 'PASS', 'Table shop_views exists with required fields');
    }
  } catch (err: any) {
    record('SCHEMA', 'shop_views structure', 'FAIL', `Exception: ${err.message}`);
  }

  // 5. PUBLIC & SEO ASSETS AUDIT
  console.log(`\n${BOLD}5. Public Assets & SEO Files Audit${RESET}`);
  const assetFiles = [
    { p: 'public/dynish-logo.png', desc: 'Main branding Dynish logo (512x512)' },
    { p: 'public/favicon.png', desc: 'Browser favicon icon' },
    { p: 'public/icon-192.png', desc: 'PWA 192px mobile icon' },
    { p: 'public/icon-512.png', desc: 'PWA 512px icon' },
    { p: 'public/sw.js', desc: 'PWA Service Worker offline caching script' },
    { p: 'public/manifest.json', desc: 'PWA Manifest configuration' },
    { p: 'src/app/robots.ts', desc: 'Next.js App Router robots.txt generator' },
    { p: 'src/app/sitemap.ts', desc: 'Next.js App Router sitemap.xml generator' },
    { p: 'src/app/layout.tsx', desc: 'Root layout with Schema.org Organization JSON-LD' },
  ];

  for (const asset of assetFiles) {
    const fullPath = path.join(process.cwd(), asset.p);
    if (fs.existsSync(fullPath)) {
      const stats = fs.statSync(fullPath);
      record('ASSETS', asset.p, 'PASS', `${asset.desc} (${(stats.size / 1024).toFixed(1)} KB)`);
    } else {
      record('ASSETS', asset.p, 'FAIL', `${asset.desc} is missing!`);
    }
  }

  // 6. SUMMARY STATS
  const total = results.length;
  const passed = results.filter((r) => r.status === 'PASS').length;
  const warned = results.filter((r) => r.status === 'WARN').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;

  console.log(`\n${CYAN}${BOLD}====================================================${RESET}`);
  console.log(`  TOTAL CHECKS: ${total}`);
  console.log(`  ${GREEN}PASSED: ${passed}${RESET}`);
  console.log(`  ${warned > 0 ? YELLOW : GREEN}WARNINGS: ${warned}${RESET}`);
  console.log(`  ${failed > 0 ? RED : GREEN}FAILURES: ${failed}${RESET}`);
  console.log(`${CYAN}${BOLD}====================================================${RESET}\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runHealthCheck().catch((err) => {
  console.error('Fatal health check error:', err);
  process.exit(1);
});
