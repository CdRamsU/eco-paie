-- Salaries and payments stay in USD. Congolese francs are an equivalent at the school's own rate (CDF for 1 USD).
ALTER TABLE school
  ADD COLUMN cdf_rate numeric(10,2) CHECK (cdf_rate >= 1),             -- NULL: francs are not shown
  ADD COLUMN cdf_first boolean NOT NULL DEFAULT false,                 -- francs large, dollars below
  ADD CHECK (cdf_rate IS NULL OR currency = 'USD'),
  ADD CHECK (cdf_rate IS NOT NULL OR NOT cdf_first);
-- The rate of the day it was paid. guard_payment() freezes it with the rest. NULL: none was in use.
ALTER TABLE payments ADD COLUMN cdf_rate numeric(10,2) CHECK (cdf_rate >= 1);

-- Same formula as before, plus the rate: the payment's own, otherwise the current one.
DROP FUNCTION payroll_lines(date);
CREATE FUNCTION payroll_lines(m date) RETURNS TABLE (
  staff_id uuid, staff_no text, full_name text, job_title text, department text,
  gross numeric, advance numeric, other_deduction numeric, school_fee_deduction numeric,
  total_deductions numeric, net numeric, note text,
  payment_id uuid, paid_at timestamptz, signature_method text, has_saved_signature boolean, cdf_rate numeric
) LANGUAGE sql STABLE AS $$
  SELECT s.id, s.staff_no, coalesce(p.full_name, s.full_name), coalesce(p.job_title, s.job_title), coalesce(p.department, d.name),
         coalesce(p.gross, sal.base + sal.allowance),
         coalesce(p.advance, a.advance, 0), coalesce(p.other_deduction, a.other_deduction, 0),
         coalesce(p.school_fee_deduction, sal.school_fee_deduction),
         coalesce(p.total_deductions, coalesce(a.advance, 0) + coalesce(a.other_deduction, 0) + sal.school_fee_deduction),
         coalesce(p.net, sal.base + sal.allowance - coalesce(a.advance, 0) - coalesce(a.other_deduction, 0) - sal.school_fee_deduction),
         coalesce(p.note, a.note, ''), p.id, p.paid_at, ps.method, ss.staff_id IS NOT NULL,
         CASE WHEN c.cdf_rate IS NOT NULL THEN coalesce(p.cdf_rate, c.cdf_rate) END
  FROM staff s
  JOIN departments d ON d.id = s.department_id
  LEFT JOIN school c ON true
  LEFT JOIN payments p ON p.staff_id = s.id AND p.month = m AND p.reversed_at IS NULL
  LEFT JOIN payment_signatures ps ON ps.payment_id = p.id
  LEFT JOIN saved_signatures ss ON ss.staff_id = s.id
  LEFT JOIN adjustments a ON a.staff_id = s.id AND a.month = m
  LEFT JOIN LATERAL (SELECT * FROM salaries x WHERE x.staff_id = s.id AND x.valid_from <= m ORDER BY x.valid_from DESC LIMIT 1) sal ON true
  WHERE p.id IS NOT NULL OR sal.active
  ORDER BY 5, 3
$$;
