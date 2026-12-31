-- Vendas → Aniversários: dia em que a loja marcou os parabéns do cliente (a data de nascimento é clients.birth_date, 0055).
-- Só acrescenta uma coluna opcional; as políticas e permissões de clients continuam as mesmas.
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS birthday_greeted_on date;
