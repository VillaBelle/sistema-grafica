# Sistema Gráfica

Painel da gráfica fora do Muse, com login por pessoa, para a equipe
(Alê, Leo, Tati, Alexandra, Luciana e vendedoras) usar de qualquer computador.

**Stack:** Next.js (App Router, TypeScript) + Supabase (Auth e-mail/senha,
Postgres com RLS, Storage para imagens das artes) + Vercel (domínio free
`.vercel.app`) + GitHub (repositório privado `VillaBelle/sistema-grafica`).

## O que o painel faz

- **Abas Novos / A enviar / Enviados**, igual ao painel atual.
  - *Novos*: candidatos importados aguardando conferência — só o **admin**
    aprova (vai para A enviar) ou rejeita; descartados aparecem com o motivo.
  - *A enviar*: fila com imagem da arte, gráfica, tipo de impressão
    (Folha A3 com lote do dia / Rolo sem lote), conferência antes de enviar
    (avisa se faltar imagem, gráfica, impressão ou lote) e **Marcar enviado**.
  - *Enviados*: histórico, com desfazer envio e arquivar (admin).
- **Lotes do dia** por produto + ml, com esconder/reativar; pedido A3 pega o
  lote do dia automaticamente e o lote usado fica gravado no envio.
- **Regras de produção** (confirmadas em 2026-12-15): +25 unidades em pedidos
  de até 400; A3 arredonda para folhas cheias (capacidade 30 ml = 25,
  60 ml = 16, 150 ml = 10, 500 ml = 4); rolo +10% abaixo de 1.000 e +15% a
  partir de 1.000. Ordem: primeiro o +25, depois a regra de impressão.
- **Atraso**: vermelho após 2 dias úteis da data do relatório
  (ajustável em `lib/regras.ts`, `DIAS_UTEIS_ATRASO`).
- **Busca e filtros** por produto, gráfica e vendedora; **PDF** pelo botão
  "Gerar PDF (filtro atual)" (imprime só o que está filtrado na tela).
- **Upload da imagem da arte** para o bucket privado `artes` do Supabase.
- **Cadastro manual** de pedido (admin e vendas).
- Sem as variáveis do Supabase, o app abre com mensagem clara de
  "ainda não configurado" em vez de quebrar.

## Papéis

| Papel | Quem | Pode |
|---|---|---|
| `admin` | Alê | Tudo: aprovar/rejeitar em Novos, marcar enviado, lotes, gráficas, arquivar, excluir |
| `vendas` | vendedoras, Tati, Alexandra, Luciana (a definir) | Ver tudo, cadastrar/editar pedidos a enviar, subir imagem da arte |
| `visualizacao` | Leo (a definir) | Só leitura |

O RLS no banco garante isso mesmo fora da tela. Usuário novo entra como
`visualizacao`; promova em **Supabase → Table Editor → profiles**.

## Passo a passo para colocar no ar

### 1. Supabase (banco, login e imagens)

1. Abra o projeto já criado no [supabase.com](https://supabase.com).
2. **SQL Editor → New query**, cole todo o conteúdo de
   [`supabase/schema.sql`](supabase/schema.sql) e clique em **Run**.
   (Pode rodar de novo depois: não apaga dados.)
3. **Authentication → Users → Add user**: crie um usuário para cada pessoa
   (e-mail + senha provisória; a pessoa troca depois). Desmarque o envio de
   e-mail de confirmação se quiser que já entre direto ("Auto Confirm User").
4. **Table Editor → profiles**: ajuste o `role` de cada um
   (`admin` para o Alê; `vendas`/`visualizacao` para o resto).
5. **Project Settings → API**: a **Project URL** deste projeto é
   `https://bgstqidaeygdgikvxsow.supabase.co` e a chave pública
   (**publishable key**) é `sb_publishable_JK1xv5mfd43AnCxBeY72aw_kjC3o_ww`
   — ela é pública por design; quem protege os dados é o RLS do schema
   (sem login, nenhuma tabela responde). Já a chave secreta
   (**service_role / sb_secret**) nunca vai para o chat nem para o código:
   só nas variáveis da Vercel, cadastrada pelo Alê, quando a importação
   automática da Salesforce existir.

### 2. Rodar local (opcional, para testar)

```bash
cp .env.example .env.local   # preencha URL e anon key
npm install
npm run dev                  # http://localhost:3000
```

### 3. GitHub (código)

```bash
git init
git add .
git commit -m "Base do Sistema Gráfica: login, painel, lotes e regras"
git branch -M main
git remote add origin https://github.com/VillaBelle/sistema-grafica.git
git push -u origin main
```

### 4. Vercel (publicar no domínio free)

1. Em [vercel.com](https://vercel.com), **Add New → Project** e importe o
   repositório `VillaBelle/sistema-grafica`.
2. Em **Environment Variables**, cadastre:
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://bgstqidaeygdgikvxsow.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = `sb_publishable_JK1xv5mfd43AnCxBeY72aw_kjC3o_ww`
   - (`SUPABASE_SERVICE_ROLE_KEY` = chave secreta, só quando a importação
     automática existir; cadastrada pelo Alê direto na Vercel)
3. **Deploy**. O sistema nasce em `https://sistema-grafica.vercel.app`
   (ou nome parecido que a Vercel gerar). Cada push na `main` republica.

## API para a Belle alimentar o sistema (importação, pedidos e artes)

Rotas de servidor para a Belle fazer de fora o que hoje faz no painel do
Muse. Todas exigem o header `x-import-token` e usam a service_role key
(ignora RLS) só no servidor.

**Variáveis novas na Vercel** (Settings → Environment Variables; depois
redeploy). Os valores nunca vão para o GitHub nem para o chat:

- `SUPABASE_SERVICE_ROLE_KEY` = chave secreta do Supabase
  (**Project Settings → API Keys**, a `sb_secret_...`/`service_role`).
  Sem `NEXT_PUBLIC_` no nome: ela não pode chegar ao navegador.
- `IMPORT_TOKEN` = um token forte inventado pelo Alê (ex.: 40+ caracteres
  aleatórios de um gerador de senhas). É a "senha" que a Belle apresenta
  em cada chamada; trocar o valor na Vercel revoga o acesso antigo.

Sem essas variáveis as rotas respondem 500 dizendo o que falta; com token
errado/ausente, 401.

| Rota | O que faz |
|---|---|
| `POST /api/importar` | Relatório Salesforce → aba **Novos**: `{ reportDate, source?, candidates: [...], discarded: [{..., motivo}] }`. Deduplica e é idempotente (reenviar não duplica); aprovação continua só do Alê. |
| `POST /api/pedidos` | Cadastra pedido completo (cliente, produto, quantidade, marca, vendedora, ml, gráfica pelo nome, tipo_impressao `a3`/`rolo`, lote, report_date, observacao, urgente, prazo, status). Se já existir igual (cliente+produto+quantidade+report_date), devolve o existente com `duplicado: true`. |
| `PATCH /api/pedidos` | Atualiza detalhes de um pedido por `pedidoId` ou cliente+produto+quantidade+report_date (gráfica, impressão, lote, status, sent_at, observação...). |
| `POST /api/pedidos/imagem` | Sobe a arte em base64 para o bucket `artes` e grava `imagem_path`: `{ pedidoId ou chave, fileName, contentType, dataBase64 }` (png/jpeg/webp/gif/avif, até 10 MB). |

Exemplos (troque o domínio e use o token real só na hora da chamada):

```bash
curl -X POST https://sistema-grafica-tau.vercel.app/api/importar \
  -H "Content-Type: application/json" \
  -H "x-import-token: SEU_TOKEN" \
  -d '{"reportDate":"2026-12-22",
       "candidates":[{"cliente":"Ótica Exemplo","marca":"EXEMPLO",
                      "vendedora":"Keila Lima",
                      "produto":"LIMPA LENTES PERSONALIZADO 30ML",
                      "quantidade":200}],
       "discarded":[{"cliente":"Loja X","produto":"Lenço","quantidade":100,
                     "motivo":"Produto lenço"}]}'

curl -X PATCH https://sistema-grafica-tau.vercel.app/api/pedidos \
  -H "Content-Type: application/json" \
  -H "x-import-token: SEU_TOKEN" \
  -d '{"cliente":"Ótica Exemplo","produto":"LIMPA LENTES PERSONALIZADO 30ML",
       "quantidade":200,"report_date":"2026-12-22",
       "grafica":"Flycoop","tipo_impressao":"a3","lote":"L: LL135-30-26"}'
```

## O que ainda falta (próximas etapas)

- Rodar o `supabase/schema.sql` no projeto e criar os usuários (a URL e a
  publishable key já estão no `.env.example`/README; sem o schema e sem
  usuário criado, o login não entra).
- **Migração dos dados** do painel atual do Muse (pedidos, imagens, lotes,
  candidatos em Novos) para as tabelas daqui.
- **Importação automática da Salesforce** de manhã para a aba Novos: a API
  (`POST /api/importar`, acima) já existe; falta cadastrar
  `SUPABASE_SERVICE_ROLE_KEY` + `IMPORT_TOKEN` na Vercel e apontar a rotina
  da Belle para ela — aprovação continua sendo só do Alê, como hoje.
- Relatórios por e-mail (diário 18h/7h e atenção de segunda) apontando para
  este sistema, quando ele estiver aprovado.
- Ajustes finos do painel atual que ainda não vieram: seleção múltipla/
  envio em lote, números do mês, arquivo automático de enviados há mais de
  60 dias.

O painel atual no Muse continua sendo o oficial até este sistema ser
testado e aprovado.
