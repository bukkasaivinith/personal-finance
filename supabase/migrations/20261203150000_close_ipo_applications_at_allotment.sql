BEGIN;

-- IPO tables are in investment on deployments with separate schemas.
DO $migration$
DECLARE
  ipo_schema text := CASE WHEN to_regclass('investment.ipo_companies') IS NOT NULL
    THEN 'investment' ELSE 'public' END;
BEGIN
  EXECUTE replace($definition$
CREATE OR REPLACE FUNCTION public.get_ipo_portfolio()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
  applications jsonb;
  demat_accounts jsonb;
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'The IPO portfolio is available only to the workspace owner.';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', a.id, 'company_id', c.id, 'company', c.name, 'demat_account_id', d.id,
    'application_date', a.application_date, 'classification', c.classification,
    'company_issue_price', c.issue_price, 'company_lot_size', c.lot_size,
    'funding_account_id', a.funding_account_id, 'funding_account_name', bank.name, 'adjustment', a.adjustment,
    'allotment_date', COALESCE(NULLIF(c.dates->>'actual_allotment', ''), NULLIF(c.dates->>'expected_allotment', '')),
    'listing_date', COALESCE(NULLIF(c.dates->>'actual_listing', ''), NULLIF(c.dates->>'expected_listing', '')),
    'not_allotted', a.not_allotted OR COALESCE(allotment.result = 'none', false),
    'realized_profit_loss', CASE WHEN NOT a.not_allotted AND allotment.result IS DISTINCT FROM 'none' THEN COALESCE(sales.profit, a.realized_profit_loss) END,
    'invested_amount', CASE WHEN NOT a.not_allotted AND allotment.result IS DISTINCT FROM 'none' THEN COALESCE(allotment.cost, a.invested_amount) END,
    'present_total_value', CASE WHEN allotment.result IS DISTINCT FROM 'none' THEN a.present_total_value END,
    'holder', p.name, 'demat', d.nickname, 'broker', d.broker, 'amount', a.amount, 'issue_price', a.issue_price,
    'lot_size', a.lot_size, 'lots', a.lots, 'can_change', public.ipo_application_can_change(a)
  ) ORDER BY a.application_date DESC, a.created_at DESC, a.id), '[]'::jsonb)
  INTO applications
  FROM ipo_data.ipo_applications a
  JOIN ipo_data.ipo_companies c ON c.id = a.company_id
  JOIN ipo_data.ipo_applicant_accounts d ON d.id = a.applicant_account_id
  JOIN ipo_data.ipo_applicants p ON p.id = d.applicant_id
  JOIN public.accounts bank ON bank.id = a.funding_account_id AND bank.user_id = a.user_id
  LEFT JOIN ipo_data.ipo_allotments allotment
    ON allotment.application_id = a.id AND allotment.user_id = a.user_id AND NOT allotment.voided
  LEFT JOIN LATERAL (
    SELECT sum(s.profit) AS profit FROM ipo_data.ipo_sales s
    WHERE s.application_id = a.id AND s.user_id = a.user_id AND NOT s.voided
  ) sales ON true
  WHERE a.user_id = owner_id AND NOT c.archived
    AND NOT EXISTS (
      SELECT 1 FROM ipo_data.ipo_events e
      WHERE e.user_id = owner_id AND e.application_id = a.id AND e.command = 'delete_application'
    );

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', d.id, 'holder', p.name, 'demat', d.nickname, 'designation', p.designation, 'broker', d.broker
  ) ORDER BY p.name, d.nickname, d.broker, d.id), '[]'::jsonb)
  INTO demat_accounts
  FROM ipo_data.ipo_applicant_accounts d
  JOIN ipo_data.ipo_applicants p ON p.id = d.applicant_id
  WHERE d.user_id = owner_id AND NOT d.archived AND NOT p.archived;

  RETURN jsonb_build_object('applications', applications, 'demat_accounts', demat_accounts, 'allotment_date_supported', true,
    'add_application_supported', true);
END;
$$;
$definition$, 'ipo_data.', ipo_schema || '.');

  EXECUTE replace($definition$
CREATE OR REPLACE FUNCTION public.save_ipo_portfolio_application(p_request_id uuid, p_draft jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  owner_id uuid := public.ipo_require_owner();
  selected_company_id uuid := NULLIF(p_draft->>'company_id', '')::uuid;
  company_name text := btrim(p_draft->>'company_name');
  classification text := p_draft->>'classification';
  holder_name text := btrim(p_draft->>'holder_name');
  holder_kind text := p_draft->>'designation';
  bank_id uuid := NULLIF(p_draft->>'account_id', '')::uuid;
  demat_id uuid := NULLIF(p_draft->>'demat_id', '')::uuid;
  application_date date := NULLIF(p_draft->>'application_date', '')::date;
  allotment_date date := NULLIF(p_draft->>'allotment_date', '')::date;
  saved_allotment date;
  listing_date date := NULLIF(p_draft->>'listing_date', '')::date;
  issue_price numeric;
  amount numeric;
  lot_size integer;
  lot_count numeric;
  previous ipo_data.ipo_events%ROWTYPE;
  company ipo_data.ipo_companies%ROWTYPE;
  holder_id uuid;
  company_id uuid;
BEGIN
  IF NOT public.is_finance_workspace_owner() THEN
    RAISE EXCEPTION 'The IPO portfolio is available only to the workspace owner.';
  END IF;
  IF p_request_id IS NULL OR jsonb_typeof(p_draft) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Provide the IPO application details.';
  END IF;
  IF COALESCE(length(company_name), 0) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Enter the company name.';
  END IF;
  IF COALESCE(classification, '') NOT IN ('Mainboard', 'SME') THEN
    RAISE EXCEPTION 'Choose an IPO classification.';
  END IF;
  IF application_date IS NULL OR application_date > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'Choose an application date on or before today.';
  END IF;
  IF listing_date < application_date THEN
    RAISE EXCEPTION 'The listing date must be on or after the application date.';
  END IF;
  IF bank_id IS NULL THEN
    RAISE EXCEPTION 'Choose a funding account.';
  END IF;
  IF COALESCE(p_draft->>'issue_price', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
     OR COALESCE(p_draft->>'amount', '') !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
     OR COALESCE(p_draft->>'lot_size', '') !~ '^[0-9]{1,10}$' THEN
    RAISE EXCEPTION 'Enter a valid price, number of shares and amount applied.';
  END IF;
  issue_price := (p_draft->>'issue_price')::numeric;
  amount := (p_draft->>'amount')::numeric;
  IF issue_price <= 0 OR amount <= 0 OR (p_draft->>'lot_size')::numeric NOT BETWEEN 1 AND 2147483647 THEN
    RAISE EXCEPTION 'Price, shares per lot and amount applied must be positive.';
  END IF;
  lot_size := (p_draft->>'lot_size')::integer;
  lot_count := amount / (issue_price * lot_size);
  IF lot_count < 1 OR lot_count * lot_size > 2147483647 OR mod(amount, issue_price * lot_size) <> 0 THEN
    RAISE EXCEPTION 'The amount applied must match a whole number of lots at the entered price.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('ipo:' || owner_id::text, 0));
  SELECT * INTO previous FROM ipo_data.ipo_events WHERE user_id = owner_id AND request_id = p_request_id;
  IF FOUND THEN
    IF previous.command <> 'application' OR (previous.payload->'portfolio_draft') IS DISTINCT FROM p_draft THEN
      RAISE EXCEPTION 'This request was already used for different details.';
    END IF;
    RETURN previous.application_id;
  END IF;

  IF demat_id IS NULL THEN
    IF COALESCE(length(holder_name), 0) NOT BETWEEN 1 AND 80 OR COALESCE(holder_kind, '') NOT IN ('self', 'friend') THEN
      RAISE EXCEPTION 'Choose or enter the demat account holder.';
    END IF;
    SELECT d.id INTO demat_id
    FROM ipo_data.ipo_applicant_accounts d
    JOIN ipo_data.ipo_applicants p ON p.id = d.applicant_id
    WHERE d.user_id = owner_id AND NOT d.archived AND NOT p.archived
      AND p.designation = holder_kind AND lower(p.name) = lower(holder_name)
      AND d.nickname = 'Demat'
    ORDER BY d.id LIMIT 1;
    IF demat_id IS NULL THEN
      holder_id := (public.ipo_command(gen_random_uuid(), 'applicant', jsonb_build_object(
        'name', holder_name, 'designation', holder_kind
      ))->>'id')::uuid;
      demat_id := (public.ipo_command(gen_random_uuid(), 'demat', jsonb_build_object(
        'applicant_id', holder_id, 'nickname', 'Demat'
      ))->>'id')::uuid;
    END IF;
  END IF;

  SELECT p.designation INTO holder_kind
  FROM ipo_data.ipo_applicant_accounts d
  JOIN ipo_data.ipo_applicants p ON p.id = d.applicant_id
  WHERE d.id = demat_id AND d.user_id = owner_id AND NOT d.archived AND NOT p.archived;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose an active demat account.';
  END IF;

  -- Multiple demat applications to the same listing share the company record.
  SELECT * INTO company FROM ipo_data.ipo_companies c
  WHERE c.user_id = owner_id AND NOT c.archived
    AND CASE WHEN selected_company_id IS NOT NULL THEN c.id = selected_company_id
      ELSE lower(c.name) = lower(company_name)
        AND COALESCE(NULLIF(c.dates->>'actual_listing', ''), NULLIF(c.dates->>'expected_listing', ''))
          IS NOT DISTINCT FROM listing_date::text
    END
  ORDER BY c.created_at, c.id LIMIT 1;
  IF FOUND THEN
    IF selected_company_id IS NOT NULL AND (
      company.name <> company_name OR
      COALESCE(NULLIF(company.dates->>'actual_listing', ''), NULLIF(company.dates->>'expected_listing', ''))
        IS DISTINCT FROM listing_date::text
    ) THEN
      RAISE EXCEPTION 'This IPO''s details changed. Reload the portfolio and try again.';
    END IF;
    IF company.issue_price <> issue_price OR company.lot_size <> lot_size OR company.classification <> classification THEN
      RAISE EXCEPTION 'This listing already has a different classification, issue price or lot size.';
    END IF;
    company_id := company.id;
    saved_allotment := COALESCE(NULLIF(company.dates->>'actual_allotment', ''), NULLIF(company.dates->>'expected_allotment', ''))::date;
    IF allotment_date IS NOT NULL AND saved_allotment IS NOT NULL AND allotment_date <> saved_allotment THEN
      RAISE EXCEPTION 'This IPO already has a different allotment date. Edit an existing application to change it.';
    END IF;
    IF selected_company_id IS NOT NULL AND saved_allotment IS NULL THEN
      RAISE EXCEPTION 'Set this IPO''s allotment date before adding another application.';
    END IF;
    allotment_date := COALESCE(saved_allotment, allotment_date);
  ELSIF selected_company_id IS NOT NULL THEN
    RAISE EXCEPTION 'This IPO is unavailable.';
  END IF;

  IF allotment_date IS NULL OR NOT isfinite(allotment_date) THEN
    RAISE EXCEPTION 'Choose an allotment date.';
  END IF;
  IF (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date >= allotment_date THEN
    RAISE EXCEPTION 'This IPO is closed. Applications can only be added before the allotment date.';
  END IF;
  IF application_date >= allotment_date THEN
    RAISE EXCEPTION 'The application date must be before the allotment date.';
  END IF;
  IF allotment_date > listing_date THEN
    RAISE EXCEPTION 'The allotment date must be on or before the listing date.';
  END IF;
  IF allotment_date IS DISTINCT FROM saved_allotment AND EXISTS (
    SELECT 1 FROM ipo_data.ipo_applications a
    WHERE a.user_id = owner_id AND a.company_id = company.id AND a.application_date >= allotment_date
      AND NOT EXISTS (
        SELECT 1 FROM ipo_data.ipo_events e WHERE e.user_id = owner_id AND e.application_id = a.id AND e.command = 'delete_application'
      )
  ) THEN
    RAISE EXCEPTION 'The allotment date must be after every application for this IPO.';
  END IF;

  IF company_id IS NULL THEN
    company_id := (public.ipo_command(gen_random_uuid(), 'company', jsonb_build_object(
      'name', company_name, 'classification', classification,
      'issue_price', issue_price, 'lot_size', lot_size, 'minimum_lots', 1,
      'dates', jsonb_strip_nulls(jsonb_build_object('expected_listing', listing_date, 'expected_allotment', allotment_date))
    ))->>'id')::uuid;
  ELSIF allotment_date IS DISTINCT FROM saved_allotment THEN
    PERFORM public.ipo_command(gen_random_uuid(), 'company', to_jsonb(company) || jsonb_build_object(
      'dates', jsonb_build_object('expected_allotment', allotment_date)
    ));
  END IF;

  -- The application command records a memo. It creates no debit or investment position.
  RETURN (public.ipo_command(p_request_id, 'application', jsonb_build_object(
    'company_id', company_id, 'applicant_account_id', demat_id, 'date', application_date,
    'lots', lot_count::integer, 'lot_size', lot_size, 'issue_price', issue_price,
    'funding_method', CASE holder_kind WHEN 'self' THEN 'direct' ELSE 'friend' END,
    'account_id', bank_id, 'portfolio_draft', p_draft
  ))->>'id')::uuid;
END;
$$;
$definition$, 'ipo_data.', ipo_schema || '.');
END
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
