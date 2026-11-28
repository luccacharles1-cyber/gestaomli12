-- CRM → Meus retornos: ao entrar na etapa "Proposta enviada" (stage = 'proposta', equivalente a
-- "Orçamento enviado" no funil atual), cria uma tarefa de retorno para o próximo dia útil
-- (seg–sex, 09:00 de São Paulo), atribuída ao responsável pela negociação — desde que a negociação
-- ainda não tenha nenhuma tarefa pendente (done_at nulo). Reaproveita crm_tasks; não mexe em
-- estoque, vendas nem financeiro. Negociações ganhas/perdidas saem das listas pela própria tela.

CREATE OR REPLACE FUNCTION public.crm_next_business_day(_from date) RETURNS date
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE d date := _from + 1;
BEGIN
  WHILE extract(isodow FROM d) IN (6, 7) LOOP d := d + 1; END LOOP;
  RETURN d;
END $$;

CREATE OR REPLACE FUNCTION public.crm_followup_on_proposal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d date;
BEGIN
  IF NEW.stage <> 'proposta' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.stage = 'proposta' THEN RETURN NEW; END IF;
  -- A linha da negociação já está travada por este INSERT/UPDATE: duas mudanças simultâneas não duplicam.
  IF EXISTS (SELECT 1 FROM crm_tasks WHERE opportunity_id = NEW.id AND done_at IS NULL) THEN RETURN NEW; END IF;
  d := crm_next_business_day((now() AT TIME ZONE 'America/Sao_Paulo')::date);
  INSERT INTO crm_tasks (store_id, client_id, opportunity_id, assigned_to, title, due_at)
    VALUES (NEW.store_id, NEW.client_id, NEW.id, NEW.owner_id, 'Retorno da proposta enviada',
            (d + time '09:00') AT TIME ZONE 'America/Sao_Paulo');
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.crm_followup_on_proposal() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER crm_followup_on_proposal AFTER INSERT OR UPDATE OF stage ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION public.crm_followup_on_proposal();
