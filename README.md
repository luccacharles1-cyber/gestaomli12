# MLI Gestão

Sistema de gestão para lojas Apple: estoque por IMEI, PDV, financeiro, CRM, avaliações,
equipe com permissões e atendimento por WhatsApp. Cada loja enxerga apenas os próprios dados
(RLS no Postgres).

Stack: TanStack Start (React 19, SSR) · Vite · Tailwind 4 · shadcn/Radix · Supabase · Nitro.

## Rodar localmente

Requisitos: [Bun](https://bun.sh) 1.x e um projeto Supabase.

```sh
cp .env.example .env   # preencha as variáveis
bun install
bun run db:migrate     # aplica drizzle/migrations no banco de DATABASE_URL
bun run dev            # http://localhost:8080
```

Outros comandos: `bun run test`, `bun run build`, `bun run preview`.

## Preparar um projeto Supabase

1. Aplique as migrações (`bun run db:migrate`), sempre em ordem e num banco vazio.
2. **Storage**: crie os buckets privados `store-files` e `whatsapp-media`.
3. **Authentication → URL Configuration**: Site URL = endereço do app; Redirect URLs:
   `https://SEU-DOMINIO/auth`, `https://SEU-DOMINIO/reset-password`, `https://SEU-DOMINIO/convite/*`.
4. **Authentication → Providers → Google** (opcional): Client ID/Secret do Google Cloud;
   URL de retorno `https://<ref>.supabase.co/auth/v1/callback`.
5. **Authentication → SMTP**: configure um SMTP próprio (o padrão tem limite baixo de envios).
6. Administrador da plataforma: `insert into public.user_roles (user_id, role) values ('<uuid>', 'admin');`

## Deploy

O destino é escolhido por `NITRO_PRESET` no build (padrão `cloudflare-module`):

```sh
bun run build                          # Cloudflare Workers -> .output/ (wrangler.json gerado)
NITRO_PRESET=node-server bun run build # Node: node .output/server/index.mjs
```

Variáveis `VITE_*` precisam existir no momento do build; as demais, no runtime do servidor.

## WhatsApp (Cloud API da Meta)

- Webhook: `https://SEU-DOMINIO/api/public/whatsapp/webhook`, com o Verify Token de
  `WHATSAPP_VERIFY_TOKEN`. Assine os campos `messages` e, se o número também usa o app
  WhatsApp Business no celular (coexistência), `smb_message_echoes`.
- As requisições são validadas por `X-Hub-Signature-256` com `WHATSAPP_APP_SECRET`.
- Mensagens enviadas pelo celular aparecem na conversa marcadas como "pelo celular".
