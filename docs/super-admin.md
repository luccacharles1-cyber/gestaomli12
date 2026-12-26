# Administrador principal (super_admin)

O papel fica em `public.user_roles`, ligado ao ID permanente do usuário no Supabase Auth.
Nenhum e-mail fica no código. A primeira concessão é feita por SQL no banco, com o
e-mail confirmado da conta, depois de aplicar a migração `0058_super_admin.sql`:

```sql
-- Troque <EMAIL> pelo e-mail da conta. Só concede se a conta existir e o e-mail estiver confirmado.
INSERT INTO public.user_roles (user_id, role)
SELECT u.id, r.role::public.app_role
FROM auth.users u CROSS JOIN (VALUES ('admin'), ('super_admin')) r(role)
WHERE lower(u.email) = lower('<EMAIL>') AND u.email_confirmed_at IS NOT NULL AND u.deleted_at IS NULL
ON CONFLICT (user_id, role) DO NOTHING
RETURNING user_id, role;
```

Se nada voltar, a conta não existe ou o e-mail não está confirmado: nada é concedido.
Depois disso, novos administradores são concedidos pelo próprio painel `/admin` (aba Usuários),
com motivo registrado em `admin_audit`.

O acesso gratuito ao MDM é separado (`mdm_complimentary_users`, migração 0057) e continua
valendo só nas lojas em que a conta é proprietária.
