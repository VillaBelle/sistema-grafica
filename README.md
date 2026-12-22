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
   `https://clwzcmjozethurqjbujj.supabase.co` e a chave pública
   (**publishable key**) é `sb_publishable_VAgcjDEKY3TtYu6KMgTG7A_1DWMSMf0`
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
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://clwzcmjozethurqjbujj.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = `sb_publishable_VAgcjDEKY3TtYu6KMgTG7A_1DWMSMf0`
   - (`SUPABASE_SERVICE_ROLE_KEY` = chave secreta, só quando a importação
     automática existir; cadastrada pelo Alê direto na Vercel)
3. **Deploy**. O sistema nasce em `https://sistema-grafica.vercel.app`
   (ou nome parecido que a Vercel gerar). Cada push na `main` republica.

## O que ainda falta (próximas etapas)

- Rodar o `supabase/schema.sql` no projeto e criar os usuários (a URL e a
  publishable key já estão no `.env.example`/README; sem o schema e sem
  usuário criado, o login não entra).
- **Migração dos dados** do painel atual do Muse (pedidos, imagens, lotes,
  candidatos em Novos) para as tabelas daqui.
- **Importação automática da Salesforce** de manhã para a aba Novos,
  escrevendo em `import_batches`/`import_items` com a service_role key —
  aprovação continua sendo só do Alê, como hoje.
- Relatórios por e-mail (diário 18h/7h e atenção de segunda) apontando para
  este sistema, quando ele estiver aprovado.
- Ajustes finos do painel atual que ainda não vieram: seleção múltipla/
  envio em lote, números do mês, arquivo automático de enviados há mais de
  60 dias.

O painel atual no Muse continua sendo o oficial até este sistema ser
testado e aprovado.
