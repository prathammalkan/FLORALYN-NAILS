-- ================================================================
-- FLORALYN — Supabase Database Schema (Hardened)
-- ================================================================
-- Run this in: Supabase Dashboard → SQL Editor → New Query
-- Also disable public signups in Supabase Auth → Providers → Email.
-- ================================================================

-- Enable UUID generation
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ================================================================
-- APPOINTMENTS
-- ================================================================
CREATE TABLE IF NOT EXISTS appointments (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name            TEXT        NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  phone           TEXT        NOT NULL CHECK (char_length(phone) BETWEEN 7 AND 30),
  instagram       TEXT        CHECK (char_length(instagram) <= 60),
  email           TEXT        CHECK (char_length(email) <= 200),
  preferred_date  DATE        NOT NULL,
  preferred_time  TEXT        NOT NULL CHECK (char_length(preferred_time) BETWEEN 1 AND 30),
  service         TEXT        NOT NULL CHECK (char_length(service) BETWEEN 2 AND 100),
  message         TEXT        CHECK (char_length(message) <= 1000),
  status          TEXT        NOT NULL DEFAULT 'PENDING' CHECK (status IN (
                    'PENDING', 'CONFIRMED', 'DECLINED', 'COMPLETED', 'CANCELLED'
                  )),
  notes           TEXT,       -- Private admin notes, never shown to customer
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Row Level Security: only authenticated admin (app_metadata.role = 'admin' + email)
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin full access on appointments" ON appointments;
CREATE POLICY "Admin full access on appointments"
  ON appointments FOR ALL TO authenticated
  USING (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  )
  WITH CHECK (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

-- ================================================================
-- SERVICES
-- ================================================================
CREATE TABLE IF NOT EXISTS services (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name        TEXT    NOT NULL CHECK (char_length(name) <= 100),
  description TEXT    CHECK (char_length(description) <= 500),
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE services ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read enabled services" ON services;
CREATE POLICY "Public read enabled services"
  ON services FOR SELECT TO anon
  USING (enabled = true);

DROP POLICY IF EXISTS "Admin full access on services" ON services;
CREATE POLICY "Admin full access on services"
  ON services FOR ALL TO authenticated
  USING (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  )
  WITH CHECK (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

-- ================================================================
-- GALLERY
-- ================================================================
CREATE TABLE IF NOT EXISTS gallery (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  storage_path  TEXT    NOT NULL,                    -- Path in Supabase Storage bucket
  public_url    TEXT    NOT NULL,                    -- Full public URL
  alt_text      TEXT    NOT NULL DEFAULT 'Nail art by Floralyn' CHECK (char_length(alt_text) <= 200),
  title         TEXT    CHECK (char_length(title) <= 100),
  visible       BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  file_size     INTEGER,                             -- Bytes
  width         INTEGER,
  height        INTEGER,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE gallery ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read visible gallery" ON gallery;
CREATE POLICY "Public read visible gallery"
  ON gallery FOR SELECT TO anon
  USING (visible = true);

DROP POLICY IF EXISTS "Admin full access on gallery" ON gallery;
CREATE POLICY "Admin full access on gallery"
  ON gallery FOR ALL TO authenticated
  USING (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  )
  WITH CHECK (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

-- ================================================================
-- SETTINGS
-- ================================================================
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT    PRIMARY KEY,
  value       JSONB   NOT NULL DEFAULT '{}',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE settings ENABLE ROW LEVEL SECURITY;

-- Public visitors (via anon key) can read strictly whitelisted non-sensitive CMS keys
DROP POLICY IF EXISTS "Public read safe settings" ON settings;
CREATE POLICY "Public read safe settings"
  ON settings FOR SELECT TO anon
  USING (key IN (
    'banner',
    'services_display',
    'hero',
    'business',
    'booking',
    'timeslots',
    'polish_bar',
    'faq',
    'gallery_meta'
  ));

-- Only admin can read/write all settings
DROP POLICY IF EXISTS "Admin only on settings" ON settings;
CREATE POLICY "Admin only on settings"
  ON settings FOR ALL TO authenticated
  USING (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  )
  WITH CHECK (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

-- ================================================================
-- AUDIT LOG (Append-Only: SELECT + INSERT only, no UPDATE/DELETE)
-- ================================================================
CREATE TABLE IF NOT EXISTS audit_log (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  action      TEXT        NOT NULL CHECK (char_length(action) <= 100),
  entity_type TEXT        CHECK (char_length(entity_type) <= 50),
  entity_id   TEXT        CHECK (char_length(entity_id) <= 100),
  details     JSONB       DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin only on audit_log" ON audit_log;
DROP POLICY IF EXISTS "Admin read audit_log" ON audit_log;
DROP POLICY IF EXISTS "Admin append audit_log" ON audit_log;

CREATE POLICY "Admin read audit_log"
  ON audit_log FOR SELECT TO authenticated
  USING (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

CREATE POLICY "Admin append audit_log"
  ON audit_log FOR INSERT TO authenticated
  WITH CHECK (
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

-- Performance indexes for frequent queries
CREATE INDEX IF NOT EXISTS idx_appointments_created_at ON public.appointments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_appointments_status_date ON public.appointments (status, preferred_date);
CREATE INDEX IF NOT EXISTS idx_services_enabled_order ON public.services (enabled, sort_order);
CREATE INDEX IF NOT EXISTS idx_gallery_visible_order ON public.gallery (visible, sort_order);
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON public.audit_log (created_at DESC);

-- ================================================================
-- TRIGGERS — auto-update updated_at
-- ================================================================
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_appointments_updated_at ON appointments;
CREATE TRIGGER trg_appointments_updated_at
  BEFORE UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS trg_services_updated_at ON services;
CREATE TRIGGER trg_services_updated_at
  BEFORE UPDATE ON services
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS trg_gallery_updated_at ON gallery;
CREATE TRIGGER trg_gallery_updated_at
  BEFORE UPDATE ON gallery
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ================================================================
-- SEED DATA — Default services
-- ================================================================
INSERT INTO services (name, description, enabled, sort_order) VALUES
  ('Simple Manicure',           'Clean and classic nail care with your choice of polish',           true, 1),
  ('Gel Nails',                 'Long-lasting gel polish with a flawless, chip-resistant finish',   true, 2),
  ('Custom Design',             'Bespoke nail art tailored to your vision and inspiration',          true, 3),
  ('Bridal / Special Occasion', 'Stunning, memorable designs for your most important moments',       true, 4)
ON CONFLICT DO NOTHING;

-- ================================================================
-- SEED DATA — Default settings
-- ================================================================
INSERT INTO settings (key, value) VALUES
  ('business', '{
    "name":        "Floralyn",
    "tagline":     "Soft. Romantic. Pastel nails.",
    "email":       "floralyyn7@gmail.com",
    "instagram":   "https://www.instagram.com/floralyn_nails_07",
    "location":    "Jetpur, Gujarat · 360370",
    "hours_text":  "Mon – Sat · 10 AM – 7 PM",
    "closed_note": "Closed Sundays · Appointment Only",
    "show_phone":  false,
    "timezone":    "Asia/Kolkata"
  }'),
  ('booking', '{
    "advance_days_min":       1,
    "advance_days_max":       90,
    "business_hours_start":   "10:00",
    "business_hours_end":     "19:00",
    "closed_days":            [0],
    "booking_notice_hours":   12
  }')
ON CONFLICT (key) DO NOTHING;

-- ================================================================
-- SUPABASE STORAGE — Gallery bucket & idempotent RLS policies
-- ================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'gallery',
  'gallery',
  true,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/avif']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public read gallery objects" ON storage.objects;
DROP POLICY IF EXISTS "Admin read gallery objects" ON storage.objects;
CREATE POLICY "Admin read gallery objects"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'gallery'
    AND (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

DROP POLICY IF EXISTS "Admin upload gallery objects" ON storage.objects;
CREATE POLICY "Admin upload gallery objects"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'gallery'
    AND (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

DROP POLICY IF EXISTS "Admin update gallery objects" ON storage.objects;
CREATE POLICY "Admin update gallery objects"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'gallery'
    AND (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  )
  WITH CHECK (
    bucket_id = 'gallery'
    AND (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

DROP POLICY IF EXISTS "Admin delete gallery objects" ON storage.objects;
CREATE POLICY "Admin delete gallery objects"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'gallery'
    AND (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
    AND (((SELECT auth.jwt()) ->> 'email') = 'floralyn.admin@internal.app')
  );

-- ================================================================
-- Default time slots
-- ================================================================
INSERT INTO settings (key, value) VALUES
  ('timeslots', '[
    {"group":"Morning",   "time":"10:00", "label":"10:00 AM"},
    {"group":"Morning",   "time":"10:30", "label":"10:30 AM"},
    {"group":"Morning",   "time":"11:00", "label":"11:00 AM"},
    {"group":"Morning",   "time":"11:30", "label":"11:30 AM"},
    {"group":"Afternoon", "time":"12:00", "label":"12:00 PM"},
    {"group":"Afternoon", "time":"12:30", "label":"12:30 PM"},
    {"group":"Afternoon", "time":"13:00", "label":"1:00 PM"},
    {"group":"Afternoon", "time":"13:30", "label":"1:30 PM"},
    {"group":"Afternoon", "time":"14:00", "label":"2:00 PM"},
    {"group":"Afternoon", "time":"14:30", "label":"2:30 PM"},
    {"group":"Afternoon", "time":"15:00", "label":"3:00 PM"},
    {"group":"Afternoon", "time":"15:30", "label":"3:30 PM"},
    {"group":"Evening",   "time":"16:00", "label":"4:00 PM"},
    {"group":"Evening",   "time":"16:30", "label":"4:30 PM"},
    {"group":"Evening",   "time":"17:00", "label":"5:00 PM"},
    {"group":"Evening",   "time":"17:30", "label":"5:30 PM"},
    {"group":"Evening",   "time":"18:00", "label":"6:00 PM"},
    {"group":"Evening",   "time":"18:30", "label":"6:30 PM"}
  ]')
ON CONFLICT (key) DO NOTHING;

-- ================================================================
-- SEED: Banner + Services Display settings
-- ================================================================
INSERT INTO settings (key, value) VALUES
  ('banner', '{
    "enabled": false,
    "text": "🌸 Book your next appointment — limited slots available!",
    "bg": "#D4688E",
    "textColor": "#ffffff"
  }'),
  ('services_display', '{
    "Simple Manicure":           {"price": "from ₹300", "duration": "~45 min", "tag": "", "icon": "🌸"},
    "Gel Nails":                 {"price": "from ₹700", "duration": "~60 min", "tag": "", "icon": "✨"},
    "Custom Design":             {"price": "from ₹1,200", "duration": "~90 min", "tag": "Signature Atelier", "icon": "🎨", "featured": true},
    "Bridal / Special Occasion": {"price": "from ₹2,000", "duration": "~2 hrs", "tag": "", "icon": "💍"}
  }'),
  ('hero', '{
    "kicker": "Jetpur · Private 1-on-1 Nail Atelier",
    "line1": "Every nail,",
    "accent": "love letter",
    "line3": "painted by hand.",
    "subtext": "An intimate nail artistry studio in Jetpur where soft sheer jellies, botanical micro-florals, and bridal pearl chromes come to life slowly over your natural nails.",
    "booking_note": "Send your preferred date & mood — I personally review and confirm every slot within 24 hours."
  }'),
  ('polish_bar', '{
    "shades": [
      {"name":"Blush Silk",        "hex":"#F4BFD3", "note":"Sheer Gel"},
      {"name":"Wild Lilac",        "hex":"#B58FE0", "note":"Cat-Eye"},
      {"name":"Bridal Ivory",      "hex":"#F5EAE2", "note":"Pearl Glaze"},
      {"name":"Mocha Foil",        "hex":"#6B4539", "note":"Marble Foil"},
      {"name":"Spiced Terracotta", "hex":"#9C4436", "note":"Festive Gloss"},
      {"name":"Rosewood",          "hex":"#C86688", "note":"Jelly Tint"}
    ]
  }'),
  ('faq', '[
    {"q":"Do you accept walk-ins?","a":"Floralyn works strictly by appointment so every client receives unhurried 1-on-1 chair attention. Please request your slot online at least 24 hours in advance."},
    {"q":"How long does gel nail art last?","a":"With gentle builder reinforcement on natural nails, sets typically wear cleanly for 2–4 weeks depending on nail growth and daily care. Nightly cuticle oil helps keep flexibility high and edges chip-free."},
    {"q":"Can I bring Pinterest inspiration or my wedding outfit palette?","a":"Yes — bring saved references, lehenga embroidery photos, or blend a vibe in our Studio Polish Bar above. Every set is painted freehand and scaled thoughtfully to flatter your nail bed."},
    {"q":"What is the price range at Floralyn?","a":"Simple manicures start from ₹300, gel sets from ₹700, custom freehand nail art from ₹1,200, and bespoke bridal sets from ₹2,000. You receive a clear quote before your brush even touches paint."},
    {"q":"Do you do acrylic extensions?","a":"Floralyn focuses exclusively on soft & builder gel artistry over your natural nails so your natural keratin stays strong, flexible, and healthy."},
    {"q":"How far ahead should brides or festive clients book?","a":"2–3 days ahead is ideal for everyday gel or custom sets, and 2–4 weeks prior for bridal or wedding functions so we can reserve an unhurried two-hour studio slot."}
  ]')
ON CONFLICT (key) DO NOTHING;

-- Optional migration for existing live databases to unlock adding/renaming services beyond the original 4 names:
-- ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_service_check;
-- ALTER TABLE appointments ADD CONSTRAINT appointments_service_len_check CHECK (char_length(service) BETWEEN 2 AND 100);
-- ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_preferred_time_check;
-- ALTER TABLE appointments ADD CONSTRAINT appointments_preferred_time_check CHECK (char_length(preferred_time) BETWEEN 1 AND 30);
