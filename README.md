# KID Leads — deploy (servidor + Supabase)

Ferramenta de prospecção: acha comércios sem site próprio, com WhatsApp, de graça (OpenStreetMap). Acesso por chave com prazo. Nada aqui é pago.

## Passo 1: criar o banco grátis no Supabase

1. Abra https://supabase.com e crie uma conta grátis.
2. Clique em **New project** e crie o projeto (plano gratuito).
3. Copie o **Project URL** e a chave **service_role** (em Settings → API).
4. Abra o **SQL Editor**, cole o conteúdo de `supabase/schema.sql` e clique em **Run**.

## Passo 2: subir para o GitHub e importar na Vercel

1. Suba esta pasta para o GitHub, no repositório **byterx2026-lgtm/KID-leads**, branch **main**.
2. Abra https://vercel.com (conta grátis), clique em **New Project** e importe o repositório **KID-leads**.

## Passo 3: configurar as chaves na Vercel e publicar

1. Na Vercel, vá em **Settings → Environment Variables**.
2. Crie estas 3 variáveis:
   - `SUPABASE_URL` — o Project URL do Passo 1.
   - `SUPABASE_SERVICE_ROLE_KEY` — a chave service_role do Passo 1.
   - `ADMIN_SEED_KEY` — escolha um valor só seu para a chave de admin (ex.: uma chave de admin só sua). Guarde fora do código.
3. Clique em **Deploy** (ou **Redeploy**).

## Depois

1. Abra o link da Vercel.
2. Entre com a chave de admin (a do `ADMIN_SEED_KEY`).
3. No painel **Admin**, crie as keys dos clientes com prazo (7, 30, 90 ou 365 dias, ou personalizado).
4. Mande a key para cada cliente.

Sem o Passo 1, o login mostra **"Servidor de Keys não configurado"**.

## O que está nesta pasta

- `index.html`, `styles.css`, `app.js` — o site (login por chave, busca, painel Admin).
- `api/` — o servidor: `auth.js` (login), `keys.js` (criar/listar/renovar/excluir chaves), `leads.js` (status dos leads), `search.js` (busca), `lib.js` (validação de chave e busca OpenStreetMap).
- `server.js` — servidor local (Express) e criação da chave de admin inicial.
- `supabase/schema.sql` — tabelas `keys` (com prazo `expires_at`) e `leads`.
- `vercel.json`, `package.json`, `.env.example`, `.gitignore` — configuração do deploy.

## Limites honestos

- A busca é grátis com OpenStreetMap: as listas costumam ser menores que as do Google, e nem todo comércio tem telefone cadastrado.
- As keys valem em qualquer aparelho **só depois** do deploy com o Supabase configurado (Passos 1 a 3). Antes disso, o login não funciona.
- Rodar local: `npm install && npm run dev` (precisa do arquivo `.env` com as 3 variáveis).
