# KID Leads — v2 (versão real, pronta para o GitHub)

Ferramenta de prospecção de comércios locais **sem site próprio**, com WhatsApp, acesso por Key e painel administrativo.

> Esta v2 corrige a v1: a v1 só filtrava uma lista fixa de 16 exemplos dentro do arquivo e guardava as Keys no `localStorage` do navegador — por isso uma Key criada num celular não valia em outro. A v2 não inventa leads: a busca chama o Google Places no servidor e as Keys ficam no Supabase.

## O que está neste repositório

- `index.html`, `styles.css`, `app.js` — interface em português (pt-BR): tela de Key, painel admin, busca (região, bairro, nicho, quantidade 5/10/20/50, raio), lista organizada de leads, mensagem personalizada para WhatsApp, status (Novo, Mensagem enviada, Respondeu, Interessado, Cliente, Descartado) e exportação CSV.
- `api/lib.js` — regras compartilhadas: detecção de plataformas de pedidos, filtro de celular, validação de Key.
- `api/auth.js` — `POST /api/auth` valida a Key no Supabase.
- `api/search.js` — `POST /api/search` chama o Google Places API (nova, Text Search) e filtra os resultados.
- `api/keys.js` — `GET/POST/PATCH/DELETE /api/keys`, só para admin.
- `api/leads.js` — `GET/POST /api/leads` salva o status de prospecção no Supabase.
- `server.js` — servidor Express para rodar localmente e em hospedagem Node.
- `supabase/schema.sql` — tabelas `keys` e `leads`, com RLS ativado e sem acesso público.
- `vercel.json` — deploy na Vercel com as funções de `api/`.
- `.env.example` — só os nomes das variáveis, sem valores reais.

## Regras de filtro (no servidor, em `api/lib.js`)

Um lead só é marcado como **sem site** se **não** tiver site próprio (`websiteUri`) **e não** tiver página em nenhuma destas plataformas:

iFood, Pedir Delivery, Menudino, WhatsMenu, InstaDelivery, Goomer, Delivery Much, aiqfome.

Quem tiver site ou página de pedidos vai para a lista de excluídos, com o motivo, e só aparece se o usuário marcar “Mostrar também os com site”.

Telefone: só celular brasileiro — DDD + 9 + 8 dígitos. Telefone fixo ou sem telefone é descartado. Nomes/telefones duplicados são removidos.

## Credenciais que ainda faltam (bloqueio atual)

Nada aqui está publicado e nenhuma conta foi criada. Para a v2 funcionar de verdade, o Pedro precisa de:

### 1. Google Places API — chave com faturamento
1. Abrir o Google Cloud Console e criar um projeto (ex.: `KID Leads`).
2. Ativar o faturamento no projeto (o Google exige cartão; há crédito gratuito inicial, e a cobrança é por busca — confira o preço atual da Places API (nova) antes de ligar).
3. Ativar a **Places API (New)**.
4. Em Credenciais, criar uma **chave de API** e restringir o uso dela só à Places API.
5. Colocar a chave em `GOOGLE_PLACES_API_KEY` nas variáveis de ambiente do servidor — **nunca no código e nunca no GitHub**.

Sem essa chave, `POST /api/search` devolve erro explícito. Ele não mostra leads de exemplo.

### 2. Supabase — projeto e tabelas
1. Criar um projeto gratuito em https://supabase.com.
2. No SQL Editor, rodar `supabase/schema.sql`.
3. Copiar a **Project URL** (`SUPABASE_URL`) e a **service_role key** (`SUPABASE_SERVICE_ROLE_KEY`) para as variáveis de ambiente do servidor.
4. O frontend **não** fala direto com o Supabase. Só o servidor usa a chave de serviço, e o RLS fica ativado sem políticas públicas.

### 3. Key de admin inicial
Definir `ADMIN_SEED_KEY` nas variáveis de ambiente antes da primeira subida. O servidor (`server.js`) cria essa Key no banco **só se ainda não existir nenhuma Key de admin**. Depois disso, crie e gerencie Keys pelo painel administrativo. Guarde esse valor fora do código — ele **não** está em nenhum arquivo deste repositório.

## Como rodar localmente

```bash
npm install
cp .env.example .env
# preencha o .env com as chaves reais
npm run dev
# abra http://localhost:3000
```

Confira a saúde do servidor em `GET /api/health` — ele diz se o Google Places e o Supabase estão configurados, sem mostrar os valores das chaves.

## Como publicar no GitHub e com domínio próprio

1. Crie um repositório público vazio no GitHub (ex.: `kid-leads`) e suba estes arquivos. Não suba o `.env`.
2. **Vercel (recomendado):** importe o repositório em https://vercel.com, configure as variáveis de ambiente (`GOOGLE_PLACES_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_SEED_KEY`) e faça o deploy. As funções de `api/` viram endpoints serverless.
3. **Netlify:** funciona de forma parecida; as funções de `api/` precisam ser adaptadas para o formato de Netlify Functions se for usar o Netlify em vez da Vercel.
4. **Domínio próprio:** compre o domínio num registrador (ex.: Registro.br) e, na Vercel/Netlify, adicione o domínio em Settings → Domains e siga as instruções de DNS (registro A/CNAME) que a hospedagem mostrar. O GitHub sozinho não vende domínio.
5. Depois do primeiro deploy com `ADMIN_SEED_KEY`, entre com essa Key, crie Keys de cliente no painel admin e, se quiser, crie outra Key de admin e desative a seed.

## Limites honestos desta v2

- A autenticação por Key é simples (Key enviada ao servidor a cada chamada). É suficiente para um MVP, mas não é um sistema de login com senha criptografada, expiração e auditoria.
- O Google Places devolve no máximo 50 resultados por busca e cobra por chamada; buscas grandes devem ser feitas em lotes pequenos.
- A detecção de plataforma de pedidos depende do campo `websiteUri` do Places. Se um comércio tiver página de pedidos sem site cadastrado no Google, ele pode passar — a checagem por nome na web é um próximo passo, não está nesta v2.
