-- ECO Paie: one system, one database. Ids are UUIDs so staff can be shared with ECO Appel / EcolePOS later.
-- Months are stored as the first day of the month. Money is NUMERIC, never floating point.

CREATE TABLE school (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),            -- exactly one school per installation
  eco_school_id uuid UNIQUE,                                 -- set when connected to EcolePOS
  name text NOT NULL CHECK (btrim(name) <> ''),
  location text NOT NULL DEFAULT '',
  currency char(3) NOT NULL DEFAULT 'USD',
  staff_prefix text NOT NULL DEFAULT 'EMP',
  signatory text NOT NULL DEFAULT 'Direction',
  report_footer text NOT NULL DEFAULT '',
  year_start_month int NOT NULL DEFAULT 9 CHECK (year_start_month BETWEEN 1 AND 12),
  logo_data_url text
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL,
  display_name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'comptable', 'lecteur')),
  is_active boolean NOT NULL DEFAULT true,
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_key ON users (lower(username));

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users,
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (btrim(name) <> '')
);

CREATE TABLE staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),             -- the future eco_staff_id: never changes, never reused
  staff_no text NOT NULL UNIQUE,
  full_name text NOT NULL CHECK (btrim(full_name) <> ''),
  job_title text NOT NULL DEFAULT '',
  subject text NOT NULL DEFAULT '',
  contract_type text NOT NULL DEFAULT 'Temps plein',
  department_id uuid NOT NULL REFERENCES departments,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- A raise is a new row: earlier months keep the salary that applied then.
CREATE TABLE salaries (
  staff_id uuid NOT NULL REFERENCES staff,
  valid_from date NOT NULL CHECK (valid_from = date_trunc('month', valid_from)),
  base numeric(12,2) NOT NULL CHECK (base >= 0),
  allowance numeric(12,2) NOT NULL DEFAULT 0 CHECK (allowance >= 0),
  school_fee_deduction numeric(12,2) NOT NULL DEFAULT 0 CHECK (school_fee_deduction >= 0),
  PRIMARY KEY (staff_id, valid_from)
);

CREATE TABLE pay_periods (
  month date PRIMARY KEY CHECK (month = date_trunc('month', month)),
  closed_at timestamptz,
  closed_by uuid REFERENCES users
);

CREATE TABLE adjustments (
  month date NOT NULL REFERENCES pay_periods,
  staff_id uuid NOT NULL REFERENCES staff,
  advance numeric(12,2) NOT NULL DEFAULT 0 CHECK (advance >= 0),
  other_deduction numeric(12,2) NOT NULL DEFAULT 0 CHECK (other_deduction >= 0),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  PRIMARY KEY (month, staff_id)
);

-- A payment is a frozen copy of what was paid. Mistakes are reversed, never edited or deleted.
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month date NOT NULL REFERENCES pay_periods,
  staff_id uuid NOT NULL REFERENCES staff,
  full_name text NOT NULL,
  job_title text NOT NULL,
  department text NOT NULL,
  gross numeric(12,2) NOT NULL CHECK (gross >= 0),
  advance numeric(12,2) NOT NULL CHECK (advance >= 0),
  other_deduction numeric(12,2) NOT NULL CHECK (other_deduction >= 0),
  school_fee_deduction numeric(12,2) NOT NULL CHECK (school_fee_deduction >= 0),
  total_deductions numeric(12,2) NOT NULL CHECK (total_deductions >= 0),
  net numeric(12,2) NOT NULL CHECK (net >= 0),
  note text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'import', 'import_paper')),
  paid_at timestamptz NOT NULL DEFAULT now(),
  paid_by uuid REFERENCES users,
  reversed_at timestamptz,
  reversed_by uuid REFERENCES users,
  reversal_reason text,
  CHECK ((reversed_at IS NULL) = (reversal_reason IS NULL)),
  -- Imported history is kept exactly as it was recorded, even when it does not balance.
  CHECK (source <> 'app' OR (net = gross - total_deductions AND total_deductions = advance + other_deduction + school_fee_deduction))
);
CREATE UNIQUE INDEX payments_one_live ON payments (month, staff_id) WHERE reversed_at IS NULL;
CREATE INDEX payments_staff ON payments (staff_id, month);

-- How the employee confirmed this payment. "reused" is never presented as a fresh signature.
CREATE TABLE payment_signatures (
  payment_id uuid PRIMARY KEY REFERENCES payments,
  method text NOT NULL CHECK (method IN ('pad', 'reused', 'imported')),
  signer_name text NOT NULL DEFAULT '',
  image_data_url text,
  signed_at timestamptz NOT NULL DEFAULT now(),
  recorded_by uuid REFERENCES users
);

-- The saved signature an employee agreed to reuse.
CREATE TABLE saved_signatures (
  staff_id uuid PRIMARY KEY REFERENCES staff,
  image_data_url text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  user_id uuid REFERENCES users,
  action text NOT NULL,
  entity_id text,
  details jsonb NOT NULL DEFAULT '{}'
);

-- Written in the same transaction as the change. Nothing reads it yet: a future connector will send these events.
CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ===== Rules enforced by the database, whatever the application does =====
-- SQLSTATE P0001 messages are shown to the user.

CREATE FUNCTION assert_month_open(m date) RETURNS void LANGUAGE plpgsql AS $$
DECLARE closed timestamptz;
BEGIN
  -- FOR SHARE: closing the month waits for running payments, and payments wait for a running close.
  SELECT closed_at INTO closed FROM pay_periods WHERE month = m FOR SHARE;
  IF closed IS NOT NULL THEN RAISE EXCEPTION 'Ce mois est clôturé. Rouvrez-le avant de le modifier.'; END IF;
END $$;

CREATE FUNCTION guard_adjustment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r adjustments := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
BEGIN
  PERFORM assert_month_open(r.month);
  PERFORM pg_advisory_xact_lock(hashtextextended(r.month::text || r.staff_id::text, 0));
  IF EXISTS (SELECT 1 FROM payments p WHERE p.month = r.month AND p.staff_id = r.staff_id AND p.reversed_at IS NULL) THEN
    RAISE EXCEPTION 'Cet employé est déjà payé pour ce mois. Annulez le paiement avant de modifier ses retenues.';
  END IF;
  RETURN r;
END $$;
CREATE TRIGGER adjustments_guard BEFORE INSERT OR UPDATE OR DELETE ON adjustments FOR EACH ROW EXECUTE FUNCTION guard_adjustment();

CREATE FUNCTION guard_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un paiement ne peut pas être supprimé, seulement annulé.'; END IF;
  PERFORM assert_month_open(NEW.month);
  IF TG_OP = 'UPDATE' THEN
    IF OLD.reversed_at IS NOT NULL OR NEW.reversed_at IS NULL
       OR (to_jsonb(NEW) - ARRAY['reversed_at','reversed_by','reversal_reason'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['reversed_at','reversed_by','reversal_reason']) THEN
      RAISE EXCEPTION 'Un paiement enregistré ne peut pas être modifié, seulement annulé.';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payments_guard BEFORE INSERT OR UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION guard_payment();

CREATE FUNCTION guard_signature() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Une signature enregistrée ne peut pas être modifiée.'; END IF;
  PERFORM assert_month_open((SELECT month FROM payments WHERE id = NEW.payment_id));
  IF (SELECT reversed_at FROM payments WHERE id = NEW.payment_id) IS NOT NULL THEN RAISE EXCEPTION 'Ce paiement est annulé.'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER signatures_guard BEFORE INSERT OR UPDATE OR DELETE ON payment_signatures FOR EACH ROW EXECUTE FUNCTION guard_signature();

CREATE FUNCTION append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Le journal ne peut pas être modifié.'; END $$;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER outbox_append_only BEFORE UPDATE OR DELETE ON outbox_events FOR EACH ROW EXECUTE FUNCTION append_only();

-- THE pay formula. Every screen, payment and report uses this function and nothing else.
-- Paid employees: the frozen amounts. Others: the salary in force that month minus that month's deductions.
CREATE FUNCTION payroll_lines(m date) RETURNS TABLE (
  staff_id uuid, staff_no text, full_name text, job_title text, department text,
  gross numeric, advance numeric, other_deduction numeric, school_fee_deduction numeric,
  total_deductions numeric, net numeric, note text,
  payment_id uuid, paid_at timestamptz, signature_method text, has_saved_signature boolean
) LANGUAGE sql STABLE AS $$
  SELECT s.id, s.staff_no, coalesce(p.full_name, s.full_name), coalesce(p.job_title, s.job_title), coalesce(p.department, d.name),
         coalesce(p.gross, sal.base + sal.allowance),
         coalesce(p.advance, a.advance, 0), coalesce(p.other_deduction, a.other_deduction, 0),
         coalesce(p.school_fee_deduction, sal.school_fee_deduction),
         coalesce(p.total_deductions, coalesce(a.advance, 0) + coalesce(a.other_deduction, 0) + sal.school_fee_deduction),
         coalesce(p.net, sal.base + sal.allowance - coalesce(a.advance, 0) - coalesce(a.other_deduction, 0) - sal.school_fee_deduction),
         coalesce(p.note, a.note, ''), p.id, p.paid_at, ps.method, ss.staff_id IS NOT NULL
  FROM staff s
  JOIN departments d ON d.id = s.department_id
  LEFT JOIN payments p ON p.staff_id = s.id AND p.month = m AND p.reversed_at IS NULL
  LEFT JOIN payment_signatures ps ON ps.payment_id = p.id
  LEFT JOIN saved_signatures ss ON ss.staff_id = s.id
  LEFT JOIN adjustments a ON a.staff_id = s.id AND a.month = m
  LEFT JOIN LATERAL (SELECT * FROM salaries x WHERE x.staff_id = s.id AND x.valid_from <= m ORDER BY x.valid_from DESC LIMIT 1) sal ON true
  WHERE p.id IS NOT NULL OR (s.is_active AND sal.staff_id IS NOT NULL)
  ORDER BY 5, 3
$$;

GRANT USAGE ON SCHEMA public TO eco_paie_app;
GRANT SELECT, INSERT, UPDATE ON school, users, departments, staff, salaries, pay_periods, adjustments, payments, saved_signatures TO eco_paie_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO eco_paie_app;
GRANT DELETE ON saved_signatures TO eco_paie_app;
GRANT SELECT, INSERT ON payment_signatures, audit_logs, outbox_events TO eco_paie_app;
