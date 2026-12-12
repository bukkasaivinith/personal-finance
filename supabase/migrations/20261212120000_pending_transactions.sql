BEGIN;

CREATE TABLE public.pending_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('receive', 'pay')),
  person text NOT NULL CHECK (char_length(btrim(person)) BETWEEN 1 AND 80),
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 60),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  recorded_on date NOT NULL,
  due_on date CHECK (due_on IS NULL OR due_on >= recorded_on),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pending_transactions_owner_idx ON public.pending_transactions(user_id, recorded_on, id);
CREATE TABLE public.pending_transaction_payments (
  id uuid PRIMARY KEY,
  pending_id uuid NOT NULL REFERENCES public.pending_transactions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  paid_on date NOT NULL,
  transaction_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pending_payments_owner_idx ON public.pending_transaction_payments(user_id, pending_id);
DO $$
DECLARE ledger regclass := COALESCE(to_regclass('personal_finance.transactions'), 'public.transactions'::regclass);
BEGIN
  EXECUTE format('ALTER TABLE public.pending_transaction_payments ADD FOREIGN KEY (transaction_id) REFERENCES %s(id)', ledger);
END;
$$;
ALTER TABLE public.pending_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_transaction_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pending_transactions, public.pending_transaction_payments FROM PUBLIC, anon, authenticated;
CREATE POLICY pending_read ON public.pending_transactions FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND public.is_current_single_device_session());
CREATE POLICY pending_payments_read ON public.pending_transaction_payments FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND public.is_current_single_device_session());
GRANT SELECT ON public.pending_transactions, public.pending_transaction_payments TO authenticated;

CREATE FUNCTION public.save_pending_transaction(p_id uuid, p_direction text, p_person text, p_description text,
  p_amount numeric, p_recorded_on date, p_due_on date DEFAULT NULL, p_request_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE item public.pending_transactions%ROWTYPE;
BEGIN
  PERFORM public.require_current_single_device_session();
  IF p_direction IS NULL OR p_direction NOT IN ('receive','pay') OR p_person IS NULL OR p_description IS NULL
    OR char_length(btrim(p_person)) NOT BETWEEN 1 AND 80 OR char_length(btrim(p_description)) NOT BETWEEN 1 AND 60
    OR p_amount IS NULL OR p_amount <= 0 OR p_amount > 999999999999.99 OR p_amount <> round(p_amount,2)
    OR p_recorded_on IS NULL OR (p_due_on IS NOT NULL AND p_due_on < p_recorded_on) THEN
    RAISE EXCEPTION 'Check the person, amount and dates.';
  END IF;
  IF p_id IS NULL THEN
    IF p_request_id IS NOT NULL THEN
      SELECT * INTO item FROM public.pending_transactions WHERE id=p_request_id AND user_id=auth.uid();
      IF FOUND THEN
        IF item.direction<>p_direction OR item.person<>btrim(p_person) OR item.description<>btrim(p_description)
          OR item.amount<>p_amount OR item.recorded_on<>p_recorded_on OR item.due_on IS DISTINCT FROM p_due_on THEN
          RAISE EXCEPTION 'This pending amount was already saved with different details.';
        END IF;
        RETURN item.id;
      END IF;
    END IF;
    INSERT INTO public.pending_transactions(id,user_id,direction,person,description,amount,recorded_on,due_on)
      VALUES(COALESCE(p_request_id,gen_random_uuid()),auth.uid(),p_direction,btrim(p_person),btrim(p_description),p_amount,p_recorded_on,p_due_on)
      RETURNING * INTO item;
  ELSE
    SELECT * INTO item FROM public.pending_transactions WHERE id=p_id AND user_id=auth.uid() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'This pending amount is unavailable.'; END IF;
    IF EXISTS(SELECT 1 FROM public.pending_transaction_payments WHERE pending_id=item.id) THEN
      RAISE EXCEPTION 'Remove recorded payments before editing this pending amount.';
    END IF;
    UPDATE public.pending_transactions SET direction=p_direction,person=btrim(p_person),description=btrim(p_description),
      amount=p_amount,recorded_on=p_recorded_on,due_on=p_due_on WHERE id=item.id AND user_id=auth.uid();
  END IF;
  RETURN item.id;
END;
$$;

CREATE FUNCTION public.record_pending_payment(p_id uuid,p_pending_id uuid,p_amount numeric,p_paid_on date,
  p_account_id uuid DEFAULT NULL,p_category_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  item public.pending_transactions%ROWTYPE;
  saved public.pending_transaction_payments%ROWTYPE;
  paid numeric;
  type_id uuid;
  linked uuid;
BEGIN
  PERFORM public.require_current_single_device_session();
  SELECT * INTO saved FROM public.pending_transaction_payments WHERE id=p_id AND user_id=auth.uid();
  IF FOUND THEN
    IF saved.pending_id <> p_pending_id OR saved.amount <> p_amount OR saved.paid_on <> p_paid_on
      OR NOT EXISTS(SELECT 1 FROM public.transactions WHERE id=saved.transaction_id AND user_id=auth.uid()
        AND account_id=p_account_id AND category_id=p_category_id) THEN
      RAISE EXCEPTION 'This payment was already saved with different details.';
    END IF;
    RETURN saved.id;
  END IF;
  SELECT * INTO item FROM public.pending_transactions WHERE id=p_pending_id AND user_id=auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This pending amount is unavailable.'; END IF;
  SELECT COALESCE(sum(amount),0) INTO paid FROM public.pending_transaction_payments WHERE pending_id=item.id;
  IF p_id IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount,2)
    OR p_amount > item.amount-paid OR p_paid_on IS NULL OR p_paid_on < item.recorded_on THEN
    RAISE EXCEPTION 'Enter a payment within the outstanding amount and a valid date.';
  END IF;
  IF p_account_id IS NULL OR p_category_id IS NULL THEN RAISE EXCEPTION 'Choose both an account and a category.'; END IF;
  IF p_account_id IS NOT NULL THEN
    IF NOT EXISTS(SELECT 1 FROM public.accounts WHERE id=p_account_id AND user_id=auth.uid()
      AND is_active AND deleted_at IS NULL AND opening_balance_date<=p_paid_on) THEN
      RAISE EXCEPTION 'Choose an active account available on the payment date.';
    END IF;
    SELECT id INTO type_id FROM public.transaction_types WHERE user_id=auth.uid() AND is_standard
      AND kind=CASE WHEN item.direction='receive' THEN 'income' ELSE 'expense' END LIMIT 1;
    IF type_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.categories c JOIN public.category_transaction_types l
      ON l.category_id=c.id AND l.transaction_type_id=type_id WHERE c.id=p_category_id AND c.user_id=auth.uid()
      AND c.is_active AND c.deleted_at IS NULL) THEN RAISE EXCEPTION 'Choose a category matching this payment.'; END IF;
    INSERT INTO public.transactions(user_id,name,transaction_type_id,category_id,amount,transaction_date,account_id)
      VALUES(auth.uid(),item.description,type_id,p_category_id,p_amount,p_paid_on,p_account_id) RETURNING id INTO linked;
  END IF;
  INSERT INTO public.pending_transaction_payments(id,pending_id,user_id,amount,paid_on,transaction_id)
    VALUES(p_id,item.id,auth.uid(),p_amount,p_paid_on,linked);
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.undo_pending_payment(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE payment public.pending_transaction_payments%ROWTYPE;
BEGIN
  PERFORM public.require_current_single_device_session();
  SELECT * INTO payment FROM public.pending_transaction_payments WHERE id=p_id AND user_id=auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'This payment is unavailable.'; END IF;
  PERFORM 1 FROM public.pending_transactions WHERE id=payment.pending_id AND user_id=auth.uid() FOR UPDATE;
  DELETE FROM public.pending_transaction_payments WHERE id=p_id AND user_id=auth.uid() RETURNING * INTO payment;
  IF NOT FOUND THEN RAISE EXCEPTION 'This payment is unavailable.'; END IF;
  PERFORM set_config('app.pending_write','on',true);
  IF payment.transaction_id IS NOT NULL THEN
    DELETE FROM public.transactions WHERE id=payment.transaction_id AND user_id=auth.uid();
  END IF;
END;
$$;

CREATE FUNCTION public.delete_pending_transaction(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM public.require_current_single_device_session();
  PERFORM 1 FROM public.pending_transactions WHERE id=p_id AND user_id=auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This pending amount is unavailable.'; END IF;
  IF EXISTS(SELECT 1 FROM public.pending_transaction_payments WHERE pending_id=p_id) THEN
    RAISE EXCEPTION 'Remove recorded payments before deleting this pending amount.';
  END IF;
  DELETE FROM public.pending_transactions WHERE id=p_id AND user_id=auth.uid();
END;
$$;

CREATE FUNCTION app_security.guard_pending_transaction() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF current_setting('app.pending_write',true)='on' THEN RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END; END IF;
  IF TG_OP='UPDATE' AND (to_jsonb(NEW)-ARRAY['account_name','to_account_name','transaction_type_name','category_name'])=
    (to_jsonb(OLD)-ARRAY['account_name','to_account_name','transaction_type_name','category_name']) THEN RETURN NEW; END IF;
  IF EXISTS(SELECT 1 FROM public.pending_transaction_payments WHERE transaction_id=OLD.id) THEN
    RAISE EXCEPTION 'This entry belongs to a pending payment. Undo the payment on Pending transactions to correct it.';
  END IF;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$$;
DO $$
DECLARE ledger regclass := COALESCE(to_regclass('personal_finance.transactions'),'public.transactions'::regclass);
BEGIN
  EXECUTE format('CREATE TRIGGER guard_pending_transaction BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION app_security.guard_pending_transaction()',ledger);
END;
$$;
REVOKE ALL ON FUNCTION app_security.guard_pending_transaction() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.get_pending_transactions(p_direction text DEFAULT 'all',p_search text DEFAULT '',p_offset integer DEFAULT 0,
  p_include_settled boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE owner_id uuid:=auth.uid(); result jsonb;
BEGIN
  PERFORM public.require_current_single_device_session();
  WITH split_paid AS (
    SELECT bill_id,participant_id,sum(amount) amount FROM public.split_payments WHERE user_id=owner_id GROUP BY bill_id,participant_id
  ), manual_paid AS (
    SELECT pending_id,sum(amount) amount FROM public.pending_transaction_payments WHERE user_id=owner_id GROUP BY pending_id
  ), entries AS (
    SELECT 'manual:'||m.id AS id,m.id AS source_id,'manual'::text AS source,m.direction,m.person,m.description,
      m.amount AS original_amount,m.amount-COALESCE(p.amount,0) AS outstanding,m.recorded_on,m.due_on,
      '[]'::jsonb AS payments
    FROM public.pending_transactions m LEFT JOIN manual_paid p ON p.pending_id=m.id WHERE m.user_id=owner_id
    UNION ALL
    SELECT 'split:'||s.id,b.id,'split','receive',s.name,b.name,s.share,s.share-COALESCE(p.amount,0),b.bill_date,NULL::date,'[]'::jsonb
      FROM public.split_bills b JOIN public.split_participants s ON s.bill_id=b.id AND s.user_id=b.user_id
      LEFT JOIN split_paid p ON p.bill_id=b.id AND p.participant_id=s.id WHERE b.user_id=owner_id AND b.payer='me'
    UNION ALL
    SELECT 'split:'||b.id,b.id,'split','pay',b.payer_name,b.name,b.my_share,b.my_share-COALESCE(p.amount,0),b.bill_date,NULL::date,'[]'::jsonb
      FROM public.split_bills b LEFT JOIN split_paid p ON p.bill_id=b.id AND p.participant_id IS NULL
      WHERE b.user_id=owner_id AND b.payer='friend'
    UNION ALL
    SELECT 'ipo:'||i.application_id,i.application_id,'ipo','receive',i.holder,i.company,i.amount_due,i.amount_due,
      i.result_recorded_on,NULL::date,'[]'::jsonb FROM public.get_pending_ipo_repayments() i
  ), matching AS MATERIALIZED (
    SELECT * FROM entries WHERE (outstanding>0 OR (p_include_settled AND source='manual'))
      AND (p_direction='all' OR direction=p_direction)
      AND (COALESCE(btrim(p_search),'')='' OR strpos(lower(person||' '||description||' '||source),lower(btrim(p_search)))>0)
  ), page AS (SELECT * FROM matching ORDER BY due_on ASC NULLS LAST,recorded_on ASC NULLS LAST,id
    OFFSET greatest(0,p_offset) LIMIT 50)
  SELECT jsonb_build_object('total',count(*),'receive',COALESCE(sum(outstanding) FILTER(WHERE direction='receive'),0),
    'pay',COALESCE(sum(outstanding) FILTER(WHERE direction='pay'),0),
    'rows',COALESCE((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('payments',CASE WHEN p.source='manual' THEN
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'amount',s.amount,'paid_on',s.paid_on,'transaction_id',s.transaction_id)
        ORDER BY s.paid_on,s.created_at) FROM public.pending_transaction_payments s
        WHERE s.pending_id=p.source_id AND s.user_id=owner_id),'[]'::jsonb) ELSE '[]'::jsonb END)
      ORDER BY p.due_on ASC NULLS LAST,p.recorded_on ASC NULLS LAST,p.id) FROM page p),'[]'::jsonb))
    INTO result FROM matching;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.save_pending_transaction(uuid,text,text,text,numeric,date,date,uuid),
  public.record_pending_payment(uuid,uuid,numeric,date,uuid,uuid),public.undo_pending_payment(uuid),
  public.delete_pending_transaction(uuid),public.get_pending_transactions(text,text,integer,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_pending_transaction(uuid,text,text,text,numeric,date,date,uuid),
  public.record_pending_payment(uuid,uuid,numeric,date,uuid,uuid),public.undo_pending_payment(uuid),
  public.delete_pending_transaction(uuid),public.get_pending_transactions(text,text,integer,boolean) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
