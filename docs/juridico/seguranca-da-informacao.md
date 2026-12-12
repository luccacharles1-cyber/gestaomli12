# Política de Segurança da Informação

[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado e pelo responsável técnico antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

Esta Política descreve as medidas técnicas e administrativas adotadas no MLI Gestão (art. 46 da LGPD). Ela descreve apenas medidas efetivamente implementadas. Os itens ainda não definidos estão indicados como pendentes.

## 1. Isolamento entre lojas

1. Cada registro de dados operacionais é vinculado a uma loja.
2. O acesso é controlado por políticas de segurança no próprio banco de dados (Row Level Security). Um usuário só lê e altera dados das lojas de que participa, independentemente da tela usada.
3. Operações críticas, como vendas, recebimentos, convites, mudanças de perfil e exclusões, passam por funções do servidor que conferem a permissão do usuário antes de gravar.

## 2. Controle de acesso por perfil

1. Perfis: proprietário, gerente e vendedor, com permissões individuais (custos, financeiro, estoque, vendas, equipe, atendimento, entre outras).
2. O perfil vendedor acessa apenas o atendimento e a sua parte do CRM.
3. Membros desligados podem ser desativados, perdendo o acesso sem apagar o histórico.
4. O painel administrativo da plataforma é restrito a administradores autorizados e não exibe estoque, clientes ou financeiro das lojas.

## 3. Autenticação

1. A autenticação é feita pelo provedor Supabase Auth, por senha (a tela de cadastro exige no mínimo 8 caracteres), link de acesso por e-mail ou conta Google. [PENDENTE: configurar o mesmo mínimo de 8 caracteres no provedor de autenticação, que hoje só é verificado na tela.]
2. Senhas não são armazenadas em texto legível.
3. [PENDENTE: a autenticação em dois fatores (MFA) e a verificação de senhas vazadas ainda não estão ativadas. Avaliar a ativação.]

## 4. Credenciais de integrações

1. Tokens e chaves de integrações ficam somente no servidor: em variáveis de ambiente ou em tabelas sem acesso pelo navegador.
2. As notificações recebidas da Meta (webhooks) têm a assinatura verificada antes de serem processadas.
3. As autorizações por OAuth (Instagram e Google) usam um parâmetro de estado assinado e com validade curta.

## 5. Arquivos

Fotos de aparelhos, documentos das vendas e mídias de conversas ficam em áreas privadas de armazenamento e são exibidos apenas por links temporários, depois da verificação de permissão. As imagens dos cartões de produto compartilhados por link público ficam em área pública e não contêm custo, IMEI ou dados do cliente.

## 6. Registros e auditoria

1. Ações sensíveis ficam registradas em trilhas de auditoria: exclusão e arquivamento de itens de estoque, desativação de membros, mudanças de perfil, ações do administrador da plataforma e operações de importação.
2. Os aceites dos documentos jurídicos ficam registrados com cópia imutável do texto aceito.
3. [PENDENTE: definir o prazo de guarda dos registros e confirmar a guarda dos registros de acesso por 6 meses (art. 15 do Marco Civil da Internet) junto ao provedor de infraestrutura.]

## 7. Transmissão e armazenamento

1. O acesso à Plataforma e às APIs é feito por conexão criptografada (HTTPS).
2. [PENDENTE: confirmar com o Supabase a criptografia em repouso, a frequência e a retenção de backups e a região dos servidores do plano contratado.]

## 8. Desenvolvimento

Alterações no banco de dados são feitas por migrações versionadas e revisadas. Funções privilegiadas do banco têm o caminho de busca (search_path) fixado. [PENDENTE: definir a política de revisão de código e de atualização de dependências.]

## 9. Incidentes de segurança

1. Suspeitas de incidente devem ser comunicadas para {{email_privacidade}}.
2. Incidentes que possam acarretar risco ou dano relevante aos titulares serão comunicados à ANPD e aos titulares (art. 48 da LGPD), e às lojas afetadas, conforme o Acordo de Tratamento de Dados.
3. [PENDENTE: definir o plano de resposta a incidentes, com responsáveis e prazos internos.]

## 10. Responsável

Responsável pela segurança da informação: [PENDENTE: nome e cargo]. Encarregado de dados: {{encarregado_nome}}.
