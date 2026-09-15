-- ==============================================================================
-- DYNISH 2.0.0 — CONSOLIDATED MASTER MIGRATION (008)
-- Copy and paste this entire script into your Supabase Dashboard -> SQL Editor and click "RUN"
-- This script is completely idempotent (safe to run multiple times with IF NOT EXISTS)
-- ==============================================================================

-- 1. SHOP SLUG & TEMPLATES & SOCIAL COLUMNS
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS slug TEXT UNIQUE;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS whatsapp_template TEXT;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS instagram_handle TEXT;
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS youtube_url TEXT;

-- 2. COUPON / OFFER EXPIRY DATE
ALTER TABLE public.offers ADD COLUMN IF NOT EXISTS valid_until TIMESTAMPTZ;

-- 3. SHOP VIEWS TRACKING (HITS & STOREFRONT VIEWS)
CREATE TABLE IF NOT EXISTS public.shop_views (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE NOT NULL,
    view_date DATE NOT NULL DEFAULT CURRENT_DATE,
    view_count INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_shop_view_date UNIQUE (shop_id, view_date)
);

CREATE INDEX IF NOT EXISTS idx_shop_views_shop_date ON public.shop_views(shop_id, view_date DESC);
CREATE INDEX IF NOT EXISTS idx_shop_views_date ON public.shop_views(view_date);

ALTER TABLE public.shop_views ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'shop_views' AND policyname = 'Public can select shop views') THEN
        CREATE POLICY "Public can select shop views" ON public.shop_views FOR SELECT USING (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'shop_views' AND policyname = 'Public can insert and update shop views') THEN
        CREATE POLICY "Public can insert and update shop views" ON public.shop_views FOR ALL USING (true) WITH CHECK (true);
    END IF;
END $$;

-- 4. CUSTOMER ASSIGNED & CUSTOM OFFERS
CREATE TABLE IF NOT EXISTS public.customer_offers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE NOT NULL,
    customer_id UUID REFERENCES public.customers(id) ON DELETE CASCADE NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    discount_type TEXT NOT NULL DEFAULT 'percentage',
    discount_value NUMERIC,
    status TEXT NOT NULL DEFAULT 'active', -- 'active', 'redeemed', 'expired'
    expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '30 days'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_offers_customer ON public.customer_offers(customer_id, status);
CREATE INDEX IF NOT EXISTS idx_customer_offers_shop ON public.customer_offers(shop_id, status);

ALTER TABLE public.customer_offers ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'customer_offers' AND policyname = 'Public can select customer offers') THEN
        CREATE POLICY "Public can select customer offers" ON public.customer_offers FOR SELECT USING (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'customer_offers' AND policyname = 'Public can manage customer offers') THEN
        CREATE POLICY "Public can manage customer offers" ON public.customer_offers FOR ALL USING (true) WITH CHECK (true);
    END IF;
END $$;

-- 5. RELOAD POSTGREST SCHEMA CACHE
NOTIFY pgrst, 'reload schema';
