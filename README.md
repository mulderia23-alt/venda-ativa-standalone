# Venda Ativa — app standalone (Vercel + Neon)

Rastreador próprio de vendas, réplica funcional da UTMify, só para **Facebook, TikTok e Kwai**
(sem Google, sem Taboola). Recebe os webhooks da **Wiapy** numa URL pública, grava os pedidos
no banco e, em venda aprovada, envia o evento **Purchase** para a **Meta Conversions API**.

> **Por que este app existe:** o painel original vivia dentro do Muse, sem endereço público —
> a Wiapy não conseguia mandar webhooks para ele (a URL gerada não existia). Aqui o app é
> standalone: o deploy na Vercel dá a ele um domínio público real, e o webhook da Wiapy chega
> em `https://<seu-dominio>/api/webhooks/wiapy`.

## O que o painel tem (16 seções, em pt-BR, R$, GMT-3)

| Seção | O que faz |
|---|---|
| Resumo | Faturamento bruto/líquido, lucro, ROAS, ROI, margem, CPA, funil, vendas por produto/fonte/pagamento, vendas sem UTM, metas diárias |
| Meta / TikTok / Kwai | Contas, campanhas, conjuntos e anúncios; Meta sincroniza com o Gerenciador (token), gasto manual, ações em massa (ativar/pausar/ajustar orçamento), métricas completas |
| UTMs | Gasto e cliques cruzados com vendas, agrupados por utm_campaign/medium/content/source/term/src/sck + exportar CSV |
| Integrações | Contas de anúncio, Meta Ads (conexão + sincronização), webhooks (URL de recebimento + Copiar), pixels (snippet fbq + Copiar), gerador de UTMs + script de passagem, testes |
| Regras | Automação por métrica (ativar/pausar/ajustar orçamento) |
| Taxas | Impostos, taxa por forma de pagamento, custo por produto |
| Despesas | Despesas adicionais (entram no lucro) |
| Relatórios | Por dia (ou por hora, num único dia) + exportar CSV; metas diárias |
| Pedidos | Entrada manual + importar CSV + exportar CSV |
| Eventos | Funil do pixel + contadores ok/erro + eventos de webhook recebidos |
| Notificações | Avisos de venda e horários dos relatórios |
| Assinatura | Uso do deploy (sem mensalidade) |
| Minha conta | Nome e e-mail |
| Avançado | Múltiplos dashboards |

### Fórmulas (iguais às da UTMify)

- **Fat. Bruto** = Venda − taxa gateway − coprodutor/afiliado (+ Frete + Juros se habilitado)
- **Fat. Líq.** = Fat. Bruto − Taxas − Impostos − Custo do produto
- **Lucro** = Fat. Líq. − Gastos − Despesas
- **ROAS** = Fat. Bruto / Gastos · **Margem** = Lucro / Fat. Líq. · **ROI** = Fat. Líq. / Gastos Totais
- **CPA** = Gastos / Vendas aprovadas
- Com gasto zero, ROAS/ROI/CPA mostram **"—"**, nunca número. O funil nunca é invertido
  (cada etapa é no máximo a anterior).

## Stack

- **Frontend:** Vite + React 18 (SPA, tema escuro, marca V$)
- **Backend:** Vercel Serverless Functions em `api/` (Node, sem framework)
- **Banco:** Postgres (Neon free tier) via Drizzle ORM + migrações em `drizzle/`
- **Auth:** conta por e-mail + senha na tabela `users` (senha só como hash scrypt),
  cookie de sessão httpOnly (HMAC). A conta inicial nasce do seed com `ADMIN_EMAIL` +
  `DASHBOARD_PASSWORD`; depois, a senha se troca em "Minha conta" no painel.
- **Webhook:** `POST /api/webhooks/wiapy` (público, sem login)

## 1. Criar o banco (Neon, gratuito)

1. Crie uma conta em https://neon.tech e um projeto (região mais perto: US East).
2. Copie a **connection string** (formato `postgres://usuario:senha@ep-xxx.../neondb?sslmode=require`).
3. Ela vai para a variável `DATABASE_URL` (abaixo).

## 2. Variáveis de ambiente

Copie `.env.example` para `.env.local` (dev) ou cadastre no Vercel
(**Project → Settings → Environment Variables** — marque Production, Preview e Development):

| Variável | Obrigatória | Para quê |
|---|---|---|
| `DATABASE_URL` | sim | Connection string do Neon |
| `ADMIN_EMAIL` | sim | E-mail da conta de acesso ao painel (criada no seed inicial) |
| `DASHBOARD_PASSWORD` | sim | Senha INICIAL da conta — usada uma única vez no seed; depois o acesso é só por e-mail + senha e a troca é feita em "Minha conta" no painel. Trocar a variável NÃO altera a senha de uma conta já criada |
| `SESSION_SECRET` | não | Segredo do cookie de sessão (se vazio, usa a senha) |
| `META_CAPI_TOKEN` | recomendado | Token da Conversions API — gere em Gerenciador de Eventos Meta → pixel → Configurações → Conversions API → Gerar token. Sem ele, o Purchase não é enviado ao Meta |
| `META_TEST_EVENT_CODE` | não | Código de evento de teste da Meta (só para testes) |
| `WIAPY_WEBHOOK_TOKEN` | não | Token do webhook — deve ser o **mesmo** valor do campo "Token para autenticação" na Wiapy. Se vazio, o endpoint aceita sem validar |

> **Nunca** coloque tokens ou senhas no código ou no repositório. O token da Meta e a senha
> do painel vivem só nas variáveis de ambiente (ou no campo mascarado do pixel, guardado no
> seu próprio banco e nunca exibido).

## 3. Deploy na Vercel

1. Suba este diretório para um repositório no GitHub (privado ou público, sem segredos).
2. Na Vercel: **Add New → Project → Import** o repositório.
3. Framework Preset: **Vite** (detectado automaticamente). Build Command: `npm run build`.
   Output Directory: `dist`.
4. Cadastre as variáveis de ambiente (tabela acima).
5. **Deploy**. Na primeira requisição à API, as migrações rodam sozinhas, o pixel do
   galinheiro já nasce cadastrado (ID `1701449081574909`, Purchase só em aprovadas) e a
   conta de acesso é criada a partir de `ADMIN_EMAIL` + `DASHBOARD_PASSWORD` (se a senha
   não estiver configurada, o seed registra o erro nos logs e nenhuma conta é criada).
   Se preferir rodar as migrações à mão: `DATABASE_URL=... npm run db:migrate`.
6. Acesse `https://<seu-dominio>.vercel.app` e entre com o e-mail (`ADMIN_EMAIL`) e a senha
   inicial (`DASHBOARD_PASSWORD`). Depois, troque a senha em **Minha conta** no painel.

## 4. Configurar o webhook na Wiapy

1. Na Wiapy: **Integrações → Webhook** (primeiro cartão da grade) → **Configurar Webhook**.
2. **Nome da integração:** `Venda Ativa - Galinheiro`
3. **Produtos:** marque somente `60 Projetos Prontos para Construir Galinheiro e Viveiro no Quintal`
   (ou os produtos que quiser rastrear).
4. **Url para enviar (post):** `https://<seu-dominio>.vercel.app/api/webhooks/wiapy`
5. **Token para autenticação:** opcional — se preencher, use o **mesmo valor** de
   `WIAPY_WEBHOOK_TOKEN` no Vercel (e/ou cadastre o token no webhook dentro do painel).
6. **Eventos para enviar:** marque Pagamento pendente, Pagamento aprovado, Pagamento Estornado,
   Chargeback e Cartão de Crédito Recusado (Carrinho Abandonado é opcional — o app registra,
   mas não cria pedido).
7. **Salvar**. A Wiapy valida a URL antes de salvar — se der "Não foi possível resolver o
   endereço da URL", confira o domínio do deploy (o domínio `.vercel.app` precisa estar no ar).

### Como o webhook funciona

- A Wiapy envia `POST application/json` com `{ payment, subscription, customer, checkout, products, tracking }`
  (documentação oficial: https://help.wiapy.com/pt-br/article/webhook-jtggmu/).
- `payment.status`: `paid` → aprovada, `unpaid` → pendente, `refunded` → reembolsada,
  `chargedback` → chargeback, `credit_card_declined` → só registra o evento (sem pedido).
- Carrinho abandonado (`payment: null`) → só registra o evento.
- Valores em **centavos**. `payment.id` é a chave de deduplicação (reenvios não duplicam o pedido).
- O token (se configurado) chega no header `Authorization` com o valor cru, sem `Bearer`.
- As UTMs e `fbc`/`fbp` do `tracking` são guardadas no pedido e enviadas à Conversions API
  junto com o Purchase (quando há token da Meta).
- O JSON bruto de cada evento fica guardado para inspeção (aba Eventos / Testes).

> **Atenção:** as UTMs só chegam ao checkout se a página de vendas repassar os parâmetros da
> URL. Use o **script de passagem de UTMs** na aba Integrações → Gerador de UTMs (cole no
> `<head>` da página de vendas) ou gere os links com UTMs pelo gerador.

## 5. Testar o endpoint

Com o servidor local rodando (`npm run build:client && npm run dev`), os fixtures em
`tests/fixtures/` reproduzem o formato oficial da Wiapy:

```bash
npm run test:webhook
```

O teste envia: pagamento aprovado (pix, R$ 27), reenvio do mesmo pagamento (deduplicação),
pagamento pendente, carrinho abandonado e cartão recusado — e confere os pedidos e o resumo
no painel. Com token configurado no servidor, rode com `TOKEN=<mesmo-token> npm run test:webhook`
(verifica também o 401 com token errado).

Teste manual com curl (contra o deploy):

```bash
curl -X POST https://<seu-dominio>.vercel.app/api/webhooks/wiapy \
  -H 'Content-Type: application/json' \
  -H 'Authorization: <token, se configurado>' \
  -d @tests/fixtures/wiapy-paid.json
# esperado: {"ok":true,"received":"Pagamento aprovado","orderId":1,"status":"aprovada"}
```

Depois confira em **Pedidos** (o pedido aparece) e em **Integrações → Testes**
(último evento recebido + último Purchase enviado).

## 6. Desenvolvimento local

```bash
npm install
npm run build:client   # build do frontend (gera dist/)
npm run dev            # http://localhost:3000 — API + painel, banco em memória (pg-mem)
```

- Login local: e-mail `mulder.ia23@gmail.com` / senha `admin123` (só no dev; em produção
  o e-mail é `ADMIN_EMAIL` e a senha inicial é `DASHBOARD_PASSWORD`).
- `npm run typecheck` — checa os tipos do cliente e do servidor.
- `npm run db:generate` — regenera as migrações em `drizzle/` a partir do schema.
- O banco local é em memória e some ao parar o servidor. Para testar com Postgres real,
  rode com `DATABASE_URL=...` e sem `USE_PG_MEM` (o `getDb` usa o Postgres direto).

## Conectar o Meta Ads (Gerenciador de Anúncios)

As campanhas ativadas no gerenciador aparecem na tela **Meta** na mesma estrutura
(contas → campanhas → conjuntos → anúncios), com gasto, impressões e cliques por dia
— como na UTMify. A conexão é em nível de **perfil do Facebook**: você autoriza
com a sua conta ("Adicionar perfil") e escolhe quais contas de anúncio ligar com
um interruptor cada; o sync puxa as campanhas de **todas as contas ligadas**.

### 1. Criar o App da Meta e configurar o login (uma vez só)

O botão "Adicionar perfil" usa o **Login do Facebook para Empresas** — para ele funcionar, o painel
precisa de um App da Meta com as credenciais cadastradas em variáveis de ambiente.

1. Em [developers.facebook.com](https://developers.facebook.com) → **Meus aplicativos
   → Criar aplicativo** (tipo: **Negócios**).
2. No App, adicione o produto **Login do Facebook para Empresas**.
3. Nas configurações do login, cadastre a **URI de redirecionamento OAuth
   válida**: `https://venda-ativa-standalone.vercel.app/api/meta/oauth/callback`
   (para testar local, cadastre também `http://localhost:3000/api/meta/oauth/callback`).
4. Em **Configurações → Básicas**, copie o **ID do aplicativo** e a **Chave secreta
   do aplicativo**.
5. Cadastre as duas como variáveis de ambiente na Vercel (**Project → Settings →
   Environment Variables**, em Production, Preview e Development):
   - `META_APP_ID` = ID do aplicativo
   - `META_APP_SECRET` = chave secreta do aplicativo
6. Faça um novo deploy (ou redeploy) para as variáveis valerem.

> Sem `META_APP_ID`/`META_APP_SECRET`, o botão "Adicionar perfil" mostra um erro
> claro em português — o fluxo manual por token continua funcionando. A chave
> secreta **nunca** vai para o código, para logs ou para respostas da API.

### 2. Conectar o perfil no painel

1. **Integrações → Meta Ads — Gerenciador de Anúncios**.
2. Clique em **Adicionar perfil** — o Facebook pede login (se preciso) e a permissão
   **`ads_read`** e **`ads_management`** (ler e gerenciar anúncios — é o que permite
   pausar/ativar e editar orçamento direto no painel, igual à UTMify). Nada é
   postado na sua conta; alterações só acontecem quando você clica no painel.
   Se o App exigir uma configuração do Login para Empresas, cadastre o ID dela
   em `META_OAUTH_CONFIG_ID` na Vercel.
3. De volta ao painel, aparece o perfil conectado e a seção **Contas de Anúncio
   (Meta)** com **todas** as contas daquele perfil, cada uma com o status vindo da
   Meta (**Ativa** ou **Desabilitada**) e um interruptor.
4. Ligue as contas que você quer sincronizar (ou **Ativar todas**). Se o perfil tem
   uma só conta, ela já nasce ligada.
5. Clique em **Sincronizar agora** (ou em **Atualizar** na tela Meta).

O token gerado pelo login é de **longa duração (~60 dias)**. O painel mostra a
validade e avisa quando estiver para expirar — aí é só clicar em **Reconectar** e
autorizar de novo. Se o token expirar ou for revogado (erro 190), a conexão é
marcada como **desconectada** e a sincronização avisa.

### 3. Conectar com token manual (alternativa)

Se preferir não usar o login, o campo manual continua embaixo do botão, sem mudar:

1. No **Gerenciador de Negócios** (business.facebook.com) → **Configurações do negócio
   → Usuários → Usuários do sistema** → **Adicionar** (tipo: Administrador) e dê
   acesso à conta de anúncios com a permissão **Gerenciar campanhas**.
2. **Gerar novo token** para o usuário do sistema, com as permissões **`ads_read`** e **`ads_management`** (sem a segunda, o painel lê mas não pausa nem edita orçamento).
   O token gerado assim **não expira**.
3. No painel, cole o **token** e o **ID da conta de anúncio** (ex.: `act_6931458613765`)
   e clique em **Conectar** — o painel valida o token na Meta antes de salvar.
4. O token manual conecta **uma só conta**; se havia contas ligadas pelo login, elas
   são desligadas (o token manual só cobre aquela conta).

> O token dá leitura dos anúncios e das métricas. Ele fica guardado **só no seu
> banco** (tabela `meta_connections`) e **nunca é exibido** no painel, em logs ou
> em respostas da API. Não o coloque no código nem no repositório.

### 4. O que a sincronização traz (e o que não traz)

- **Estrutura:** conta, campanhas, conjuntos e anúncios, com status (ativo/pausado)
  e orçamento diário/vitalício — da Graph API v21.0, de **todas as contas ligadas**.
- **Métricas diárias dos últimos 30 dias:** gasto, impressões e cliques, por dia e
  por nível. As vendas continuam vindo do webhook da Wiapy e são cruzadas com o
  gasto pelo nome da campanha (igual à `utm_campaign`).
- **Não é tempo real:** a Meta não empurra mudanças. A sincronização roda sozinha
  **a cada 20 minutos** por um **agendador externo nosso** chamando
  `GET https://venda-ativa-standalone.vercel.app/api/meta/cron-sync`
  (a conta Hobby da Vercel só permite cron diário, por isso não há `crons` no
  `vercel.json`), ao abrir a tela Meta se o último sync tiver mais de 10 min, e no
  botão **Sincronizar agora**. Se `CRON_SECRET` estiver cadastrado na Vercel, a
  chamada externa precisa mandar o header `Authorization: Bearer <CRON_SECRET>`;
  sem o segredo, a chamada é aceita, mas com trava de no máximo 1 sync a cada
  15 minutos, para não abusar da Graph API.
- O gasto manual continua funcionando nas telas TikTok/Kwai. **Na tela Meta não há
  gasto manual** — o gasto vem somente do sync automático do Gerenciador.
- **Controle na tela Meta:** o interruptor de cada campanha/conjunto/anúncio
  pausa/ativa **na Meta de verdade** e o orçamento diário (campanha CBO ou
  conjunto ABO) é editável clicando no valor — sempre com confirmação relendo o
  objeto na Meta e registro no log "Ações feitas na Meta pelo painel".
- A sincronização nunca apaga UTMs já preenchidas nem toca em linhas de demonstração.
  Uma conta com falha não trava as demais — o erro aparece no resultado do sync.
- **Registros manuais** de conta (digitados à mão em Integrações → Contas de anúncio,
  sem conexão real) **nunca entram no sync** e aparecem na tela como
  "manual — sem conexão". Só as contas vindas da conexão com o Gerenciador
  sincronizam. O registro antigo não é apagado — o Marcos decide se remove.

## Limitações conhecidas (honestas)

- **Regras de automação** são cadastradas e avaliadas, mas a **aplicação automática em contas
  reais de anúncio** (pausar/ajustar orçamento na Meta, TikTok ou Kwai) depende da conexão
  com a API de cada plataforma — ainda não implementada. Por enquanto, use a ação em massa
  nas telas de plataforma para aplicar manualmente o que a regra indicar.
- **Notificações** (e-mail/WhatsApp) guardam as preferências, mas o envio depende de um
  serviço de notificação — ainda não implementado.
- O **Purchase da Conversions API** só é enviado quando há token (`META_CAPI_TOKEN` ou o
  token do pixel). Sem token, o Purchase é registrado no funil como erro, com o motivo —
  o funil nunca fica zerado por falta de token. Um mesmo pagamento nunca gera 2 Purchases
  (deduplicação por `external_id`).
- A **importação de gastos** do TikTok e do Kwai continua manual (formulário "Gasto manual").
  A do **Meta** é automática via OAuth (login com o Facebook) ou token manual (veja
  "Conectar o Meta Ads" acima); a sincronização do TikTok/Kwai depende das APIs
  de cada plataforma — fora do escopo desta versão.
