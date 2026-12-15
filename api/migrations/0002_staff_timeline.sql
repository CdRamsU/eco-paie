-- Arrivals, raises, departures and returns share one dated timeline: salaries.
-- active = false means "not on the payroll from this month". Earlier unpaid months stay due.
ALTER TABLE salaries ADD COLUMN active boolean NOT NULL DEFAULT true;
UPDATE salaries SET active = false FROM staff s WHERE s.id = staff_id AND NOT s.is_active;

CREATE OR REPLACE FUNCTION payroll_lines(m date) RETURNS TABLE (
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
  WHERE p.id IS NOT NULL OR sal.active
  ORDER BY 5, 3
$$;

ALTER TABLE staff DROP COLUMN is_active;

-- A change applies from its month until the next change. It may not reach into a closed month.
CREATE FUNCTION guard_salary() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r salaries := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  until date;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.staff_id, NEW.valid_from) IS DISTINCT FROM (OLD.staff_id, OLD.valid_from) THEN
    RAISE EXCEPTION 'La date d’un changement ne peut pas être modifiée.';
  END IF;
  SELECT min(valid_from) INTO until FROM salaries WHERE staff_id = r.staff_id AND valid_from > r.valid_from;
  PERFORM 1 FROM pay_periods WHERE month >= r.valid_from AND (until IS NULL OR month < until) FOR SHARE; -- waits for a running close
  IF EXISTS (SELECT 1 FROM pay_periods WHERE month >= r.valid_from AND (until IS NULL OR month < until) AND closed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Ce changement toucherait un mois clôturé. Choisissez un mois plus récent, ou rouvrez le mois clôturé.';
  END IF;
  RETURN r;
END $$;
CREATE TRIGGER salaries_guard BEFORE INSERT OR UPDATE OR DELETE ON salaries FOR EACH ROW EXECUTE FUNCTION guard_salary();
GRANT DELETE ON salaries TO eco_paie_app;
