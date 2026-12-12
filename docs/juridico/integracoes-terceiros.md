# Política de Integrações com Terceiros

[PENDENTE: minuta elaborada a partir do funcionamento atual do sistema. Exige revisão e aprovação por advogado antes da publicação. Remova este aviso somente depois da revisão.]

Versão vigente a partir de {{data_vigencia}}.

## 1. Regras gerais

1. Integrações são opcionais. Cada loja decide se ativa, e a ativação é feita pelo proprietário, com a conta e a autorização da própria loja no serviço de terceiro.
2. Ao ativar uma integração, a loja autoriza o envio e o recebimento dos dados descritos abaixo e se obriga a cumprir os termos do serviço de terceiro.
3. Tokens e chaves de acesso ficam guardados somente no servidor, em áreas do banco sem acesso pelo navegador, e nunca são exibidos na tela.
4. A {{nome_comercial}} não se responsabiliza por indisponibilidade, mudanças de regras ou cobranças dos serviços de terceiros.
5. A loja pode desconectar a integração. Os dados já recebidos continuam na Plataforma até serem eliminados conforme a Política de Privacidade.

## 2. Integrações disponíveis

### WhatsApp (Meta – WhatsApp Cloud API)

- **O que faz:** recebe e envia mensagens do número de WhatsApp Business da loja e grava as conversas no Atendimento e no CRM.
- **Dados trocados:** número e nome de perfil do contato, conteúdo das mensagens, fotos e arquivos, situação de entrega e leitura.
- **Observação:** mensagens enviadas pelo aplicativo WhatsApp Business do celular da loja também são registradas. Novos contatos podem gerar automaticamente um cliente e uma oportunidade no CRM.

### Instagram Direct (Meta – API do Instagram)

- **O que faz:** recebe e responde mensagens diretas da conta profissional do Instagram da loja.
- **Dados trocados:** identificador e nome de usuário do contato, conteúdo das mensagens e situação de envio.

### Login com Google e Google Contatos

- **Login com Google:** permite entrar na Plataforma com a conta Google. Recebemos o e-mail e o identificador da conta.
- **Google Contatos (quando ativado pela loja):** salva na agenda Google da loja o nome e o telefone de contatos que escreveram no WhatsApp, para que a loja os reconheça. [PENDENTE: confirmar a disponibilização desta integração em produção.]

### Mercado Phone

- **O que faz:** importa vendas, estoque e clientes do sistema Mercado Phone da loja e, quando configurado, envia vendas registradas no MLI Gestão.
- **Dados trocados:** vendas, itens, aparelhos (IMEI), clientes (nome, documento, telefone) e formas de pagamento.

### MLI AI Admin (Anthropic – Claude)

- **O que faz:** assistente que responde perguntas sobre a loja e propõe alterações que só são executadas após aprovação humana.
- **Dados trocados:** as perguntas do usuário e os dados da loja que o assistente consulta para respondê-las, limitados às permissões do usuário. As conversas ficam registradas na Plataforma.
- [PENDENTE: confirmar a política de retenção e de uso de dados da Anthropic aplicável à conta contratada e a localização do processamento.]

### Alertas de lead (Pushcut)

- **O que faz:** envia ao celular do responsável um alerta quando uma conversa de WhatsApp fica sem resposta.
- **Dados trocados:** nome do cliente cadastrado ou o número de WhatsApp do contato e o tempo de espera.

## 3. Ferramentas locais

A leitura de PDFs e o reconhecimento de texto em imagens (OCR) usados nas importações e no ocultamento de IMEI em fotos acontecem no próprio navegador. Os arquivos não são enviados a terceiros para esse processamento.
