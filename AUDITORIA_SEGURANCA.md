# Auditoria de segurança — Gestão MLI

Data: 29/12/2026 · Escopo: código e migrações deste repositório (branch `apps-mobile`, commit `6fa0351`), um banco
Postgres **local** criado só para os testes (dados fictícios, descartado no fim), leitura de **metadados** do banco de
produção (definições de funções, grants, buckets e contagens; nenhum dado de cliente) e cabeçalhos HTTP públicos do site.
Nada foi alterado em produção por esta auditoria. Este relatório não declara o sistema "seguro": lista o que foi
verificado, o que falhou e o que não pôde ser confirmado.

## Resposta direta

**Existem falhas confirmadas que impedem recomendar o uso em produção?** Não encontrei falha que exponha dados de uma
loja para outra loja ou que permita a um usuário virar administrador da plataforma. Encontrei **uma falha confirmada
de elevação de privilégio dentro da mesma loja** (gerente cria conta com permissões que ele não tem) e pontos menores.
Ela não impede o uso, mas deve ser corrigida antes de lojas darem a gerentes a permissão "gerenciar equipe" sem dar
também custos e financeiro.

**Três prioridades**
1. Convites: limitar as permissões do convite às que quem convida já tem, e fechar a escrita direta em `store_invites`
   (A1).
2. Pôr no repositório o código e as migrações que estão só em produção (`0051`, `0059`, `0070_mdm_bloqueio` e o servidor do
   bloqueio pela NinjaOne) e resolver a numeração duplicada da 0070, para que o que roda possa ser auditado e testado
   (A2).
3. Atualizar o `zod` (validação das server functions) para a versão corrigida e revisar as outras dependências (M1).

**O que não foi possível verificar:** configuração real do Supabase Auth (expiração de sessão, limites de tentativa,
confirmação de e-mail, hCaptcha), variáveis e versão do código publicado no Netlify, o código do bloqueio remoto de
iPhone que roda em produção, backups e restauração, e os aplicativos em aparelho real. Detalhes na seção "Não
verificado".

## Mapa do sistema (o que existe de fato)

| Parte | O que é |
|---|---|
| Frontend | TanStack Start/React (`src/routes`), servido pelo Netlify; apps iPhone/Android (Capacitor) na branch `apps-mobile`, ainda não publicados |
| Backend | 14 arquivos de server functions (`src/lib/*.functions.ts`), todas com `requireSupabaseAuth` (token validado com `getClaims`); 9 rotas públicas em `src/routes/api/public` (webhooks, OAuth, link da NFC-e) |
| Tarefas agendadas | Netlify (`sale-push`, `lead-reply-alert`, `google-contacts-sync`, `mercado-phone-import`, sem URL pública) e Edge Functions do Supabase (`mercado-phone-sync` com `x-cron-token`, `whatsapp-webhook`) |
| Banco | Supabase Postgres; 71 migrações no repositório; 123 tabelas no esquema `public`, todas com RLS; 264 funções SECURITY DEFINER |
| Arquivos | Buckets `store-files`, `whatsapp-media`, `fiscal-docs` (privados, confirmado em produção) e `share-cards` (público por desenho: imagem do card de produto) |
| Perfis | Plataforma: `user_roles` (`admin`, `super_admin`). Loja: `owner`, `manager`, `seller` + flags `can_*` em `store_members` |
| Pagamentos | Asaas (cobrança de parcelas do MDM, por loja); webhooks normalizados de MDM e de mensalidade da plataforma ficam desligados (503) sem provedor configurado |
| Integrações | Meta (WhatsApp/Instagram), Google Contatos, Mercado Phone (uma chave no servidor, presa a uma loja), NinjaOne (uma credencial no servidor), Claude API, Pushcut, Web Push/APNs/FCM |
| MDM | Cadastro de clientes/aparelhos/vínculos; restrições do iPhone (perfil colado manualmente na NinjaOne); bloqueio/desbloqueio por troca de política **apenas em produção** (ver A2) |

## Proteções verificadas (com evidência)

| Proteção | Evidência |
|---|---|
| Isolamento entre lojas nas 105 tabelas com `store_id` | Teste local `scripts/testes/isolamento-lojas.sql`: dono da loja A, vendedor da A, usuário sem loja e anônimo não leram, inseriram, alteraram, apagaram nem moveram linhas da loja B. Controles: o dono de B lê os próprios dados e o dono de A altera os próprios (o teste não passa "por estar tudo vazio"). Confirmado que a RLS barra a inserção antes de checar campos obrigatórios |
| Ligações cruzadas entre lojas | Mesmo teste: oportunidade, tarefa, foto de aparelho e conversa da loja A apontando para cliente/aparelho/conversa da loja B foram recusadas; as mesmas ligações dentro da própria loja funcionaram (controle positivo) |
| RLS em todas as tabelas e nenhuma política para `anon` | Catálogo do banco local: 123/123 tabelas com RLS; nenhuma política com papel `anon`/`public`; nenhuma política `USING (true)` |
| `search_path` fixo nas funções SECURITY DEFINER | Catálogo: nenhuma SECURITY DEFINER sem `search_path`; o mesmo vale para as funções de bloqueio vistas em produção |
| Funções que o usuário logado chama | Das 181 SECURITY DEFINER executáveis por `authenticated`, as que não citavam checagem foram lidas uma a uma: todas checam por função auxiliar (`mdm_require`, `can_redistribute_leads`, `complete_sale`) ou não têm efeito (ver B2) |
| Administração da plataforma | Não há checagem por e-mail no código nem no banco. `is_platform_admin()` exige papel em `user_roles` + e-mail confirmado (teste: papel `admin` com e-mail não confirmado → falso); usuário comum não grava `user_roles` (permissão negada) nem lê/escreve `plans` |
| Metadados do usuário não dão privilégio | Única função que lê `raw_user_meta_data` é `referral_attach`, e só para a prova de indicação assinada (HMAC conferido no banco) |
| Assinatura e cobrança | Dono e gerente não alteram `store_subscriptions` (0 linhas), não inserem `platform_payments` nem `mdm_subscriptions` (permissão negada); `receipt_seq` e `created_by` da loja são imutáveis pela API (recusado) |
| Perfil dentro da loja | Gerente não vira dono nem se dá permissão de custos; vendedor não altera o próprio perfil nem lança no financeiro (RLS) |
| Server functions | Todas usam `requireSupabaseAuth`; todas as que recebem dados validam com zod. O uso da `service_role` acontece depois da checagem de permissão com o cliente do usuário e filtra por `store_id` (Asaas, Google, Instagram, Mercado Phone, MDM) |
| Mercado Phone e NinjaOne | Chaves só no servidor. Mercado Phone recusa loja diferente de `MERCADO_PHONE_STORE_ID`; endereço da NinjaOne só HTTPS de domínio da NinjaOne (testes existentes) |
| Webhooks | Meta (WhatsApp/Instagram) e webhooks normalizados (MDM, plataforma): HMAC-SHA256 com comparação em tempo constante; Asaas: token por loja guardado como hash e comparado com `timingSafeEqual`, e o valor vem da API do Asaas (não do corpo); fiscal: verificação do provedor; Edge Function do Mercado Phone: `x-cron-token` conferido no banco. Sem configuração → 503 |
| Segredos | Nenhum segredo nos arquivos versionados nem no histórico do Git (padrões de chaves privadas, `sb_secret_`, Anthropic, Asaas produção, AWS, tokens Meta). No JS publicado (125 arquivos lidos) só aparece a chave **publicável** do Supabase; as ocorrências parecidas com token da Meta eram dados binários embutidos |
| Variáveis públicas | Só `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_PUBLIC_APP_URL`, `VITE_HCAPTCHA_SITE_KEY` (públicas por natureza) |
| Redirecionamentos | `safeAccountRedirect` só aceita caminho interno (recusa `//`, barra invertida e caracteres de controle) |
| XSS | Sem `dangerouslySetInnerHTML` com dado do usuário (só o script fixo de tema e o CSS do gráfico) |
| Cabeçalhos do site publicado | HSTS com preload, `nosniff`, `X-Frame-Options: DENY`, CSP aplicada para object/base/form/frame-ancestors, CSP completa em modo report-only, Permissions-Policy restritiva |
| Erros | Server functions passam erros do banco por `dbError`/`publicDbMessage` (só mensagens escritas de propósito chegam à tela) |
| Notificações push (0071/0072) | Teste em transação desfeita no banco de produção antes de aplicar: escopo por perfil, fila só para o servidor, troca de conta descarta pendências; o teste achou e foi corrigido um CHECK que aceitava aparelho web sem chaves |

## Falhas confirmadas

### A1 — Gerente com "gerenciar equipe" cria conta com permissões que ele não tem (ALTA dentro da loja)
- **Status:** confirmado em teste local (`scripts/testes/privilegios.sql`). **Corrigido na migração `0073_convites_permissoes.sql`, aplicada em produção em 29/12/2026** (conferido: só política de leitura em `store_invites`, sem INSERT/UPDATE/DELETE para usuários, funções novas ativas): com ela os 30 casos do teste dão o resultado esperado, incluindo os controles positivos (dono convida com custos e o convidado recebe; gerente convida, lê e reenvia dentro das próprias permissões).
- **Onde:** função `create_store_invite` (aceita qualquer `_perms`) e política `team managers manage invites` (FOR ALL) em
  `store_invites` (migrações dos convites; a política vale para INSERT/UPDATE diretos).
- **Comportamento:** um gerente com `can_manage_team`, mas **sem** custos e financeiro, criou um convite com
  `can_view_costs`/`can_view_finance` para um segundo e-mail dele. A conta que aceitou ficou como gerente **com acesso a
  custos** (`has_store_permission(..., 'view_costs')` = verdadeiro). A regra `store_members_client_guard` ("só concede
  permissões que você também tem") não vale para o caminho do convite. O mesmo gerente também grava em `store_invites`
  direto pela API, com token escolhido por ele e validade de 10 anos, contornando a validade de 7 dias e a revogação.
- **Impacto:** quebra a separação que o dono configurou (ex.: gerente que não deveria ver custos, margens ou
  financeiro). Não alcança outra loja nem o perfil de dono.
- **Condições:** ser membro com `can_manage_team` e ter um segundo e-mail confirmado.
- **Correção recomendada:** em `create_store_invite` (e `resend_store_invite`), para quem não é dono, recusar flags que o
  autor não tem (mesma regra do guard); trocar a política FOR ALL de `store_invites` por só SELECT (a escrita fica nas
  RPCs, como o AGENTS.md já documenta); reaplicar a regra no `accept_invite` comparando com as permissões atuais de
  `invited_by`. O teste de regressão já existe e deve passar a mostrar "recusado".

### A2 — Código e migrações de produção fora do repositório; numeração 0070 duplicada (MÉDIA, processo)
- **Status:** confirmado (lista de migrações de produção × arquivos do repositório).
- **Comportamento:** produção tem `0051_central_juridica_lgpd`, `0059_admin_contexto_rls` e `0070_mdm_bloqueio`, que não
  estão nesta branch; o repositório tem `0070_whatsapp_account_status`, não aplicada. As funções de bloqueio
  (`mdm_phone_lock_begin`, `mdm_lock_*`) existem em produção, mas o código do servidor que chama a NinjaOne para trocar a
  política do iPhone não está aqui. O CLAUDE.md ainda diz "Hoje não há comandos remotos".
- **Impacto:** a parte mais sensível do MDM (bloquear o iPhone de um cliente) não pôde ser auditada nem testada aqui;
  aplicar migrações a partir desta branch pode divergir da produção.
- **Correção:** juntar as branches/worktrees (`gestaomli12-lgpd` etc.) e renumerar a 0070 do WhatsApp antes de novas
  migrações; atualizar CLAUDE.md/AGENTS.md; depois auditar o servidor do bloqueio.

## Pontos menores e suspeitos

| Id | Severidade | Status | Achado | Recomendação |
|---|---|---|---|---|
| M1 | Média | Confirmado (dependência) | `zod` 3.25.76 em produção tem aviso GHSA-mrhx-c7xc-m3w5 (memória ao validar coleções grandes com limite). O padrão aparece em 3 validadores (`fiscal`, `mercado-phone`, `whatsapp`). Só usuário logado alcança e o Netlify limita o tamanho da requisição, então a exploração prática não foi comprovada | Atualizar para a versão corrigida (a correção indicada está na linha 4.x: exige migração do zod 3 → 4, com testes) |
| M2 | Baixa | Confirmado (dependências de desenvolvimento) | `bun audit`: 15 avisos (4 altos) em `domutils`, `css-what`, `parse5`, `minimatch`, `esbuild`, `@vitest/mocker`; todos em ferramentas de build, teste ou geração de ícones, não no servidor | Atualizar quando houver versão compatível; não usar o servidor de desenvolvimento exposto na rede |
| B1 | Baixa | Confirmado | `plans`, `product_grants` e `highlights` usam `has_role(auth.uid(),'admin')`, que não exige e-mail confirmado nem conta ativa (diferente de `is_platform_admin`) | Trocar por `is_platform_admin()` nas políticas |
| B2 | Baixa | Confirmado | `credit_contract_of_device(uuid)`, `has_role(uuid, papel)` e `store_access_ok(uuid)` são SECURITY DEFINER sem checagem e chamáveis por qualquer usuário logado: revelam, para quem já sabe um UUID, se um aparelho tem crediário, se um usuário é admin ou se uma loja está ativa | Revogar EXECUTE de `authenticated` onde não for usado pela tela, ou checar membro da loja |
| B3 | Baixa | Suspeito (latente) | NinjaOne: uma credencial serve todas as lojas e `mdm_ninjaone_links` não impede duas lojas na mesma organização; quem tem cortesia lista todas as organizações da conta. Hoje há 1 usuário com cortesia e 1 loja vinculada | Antes de liberar a outra loja: índice único em `organization_id` e listar só organizações ainda livres |
| B4 | Baixa | Suspeito | Download de mídia da Meta envia o token Bearer para a URL que a própria API da Meta devolve, sem conferir o domínio | Aceitar só domínios da Meta (ex.: `lookaside.fbsbx.com`) |
| B5 | Informativo | Confirmado | Na branch `apps-mobile` (não publicada) o servidor passa a aceitar as origens dos apps (`capacitor://localhost`, `https://localhost`) só em `/_serverFn/`, sem cookies; testes em `src/lib/app-origins.test.ts` | Manter assim; revisar se cookies de sessão forem introduzidos |

## Não verificado

- **Supabase Auth em produção:** expiração e revogação de sessão, limites de tentativa de login, confirmação de e-mail
  obrigatória e se o hCaptcha está ligado (a chave `VITE_HCAPTCHA_SITE_KEY` não aparece no `.env` local). Política de
  senha: informada pelo dono (8+ caracteres, maiúscula, minúscula, número); proteção de senha vazada **desligada**.
- **Netlify:** variáveis configuradas, versão do código publicado e logs.
- **Servidor do bloqueio remoto de iPhone** (A2) e o comportamento real da NinjaOne; nenhum comando foi enviado a aparelhos.
- **Políticas do bucket `whatsapp-media`** e as de `storage` criadas fora das migrações (os buckets existem em produção e
  são privados; as políticas não foram lidas).
- **Migrações só de produção** (`0051`, `0059`, `0070_mdm_bloqueio`) não entraram no banco local; os testes refletem o
  esquema do repositório.
- **Backups e restauração:** nenhuma evidência de restauração testada (ausência de evidência, não de proteção).
- **CI/CD:** não há pipeline no repositório (`.github/workflows` não existe); testes rodam só manualmente.
- **Aplicativos:** não testados em iPhone/Android reais; o build Android só foi aberto em emulador.
- **Testes de penetração em produção** não foram feitos (fora do escopo autorizado).

## Plano de correção (ordem)

1. A1 — corrigir convites (RPC + política + aceite) e rodar `scripts/testes/privilegios.sql` até todos os casos baterem.
2. A2 — unificar o repositório com a produção (0051, 0059, 0070_mdm_bloqueio e servidor do bloqueio), renumerar a 0070
   do WhatsApp, atualizar CLAUDE.md/AGENTS.md; então auditar o bloqueio com mocks.
3. M1 — migrar o zod com testes.
4. B1/B2 — ajustes de grants/políticas numa migração nova.
5. B3/B4 — antes de abrir a NinjaOne para outra loja e na próxima mexida no WhatsApp.
6. Criar CI com tipos, lint, testes e os testes SQL de isolamento/privilégios num Postgres descartável.
7. Conferir no painel do Supabase as configurações de Auth listadas acima e testar uma restauração de backup.

## Testes executados e limitações

- Banco Postgres local temporário (embedded-postgres 17) com simulação mínima do Supabase (papéis `anon`,
  `authenticated`, `service_role`, `auth.uid()`, `storage`, `cron`, `net`, `vault`) e as 71 migrações do repositório
  aplicadas sem erro. Usuários e lojas fictícios; cada teste roda numa transação desfeita.
- `scripts/testes/isolamento-lojas.sql` — passou (nenhum vazamento; controles positivos ok).
- `scripts/testes/privilegios.sql` — 21 casos (um só informativo); falharam os 4 do A1 (convite com permissões maiores e escrita direta), os
  demais deram o resultado esperado.
- Varreduras: catálogo do banco local, server functions (autenticação/validação), uso da `service_role`, webhooks,
  segredos no Git/histórico/bundle publicado, XSS/redirecionamento/SSRF, `bun audit`, cabeçalhos do site.
- Limitações: a simulação do Supabase não reproduz o PostgREST nem o Storage reais; resultados de ferramentas automáticas
  (bun audit, buscas por padrão) foram conferidos manualmente só onde indicado.
