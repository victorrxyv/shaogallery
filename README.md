# Shaogallery

Página no estilo do Instagram, com Firebase (Auth + Firestore).

Dá para criar conta, entrar e sair, publicar fotos com legenda, postar vídeos de até 60 segundos no Reels, postar stories (somem depois de 24 horas), curtir (no coração ou com dois toques na foto), comentar, apagar as próprias publicações e comentários, pesquisar perfis, seguir pessoas e editar o perfil com foto.

Usa o projeto do Firebase `shaogalerry-ced4b`, com as coleções `ig_usuarios`, `ig_usernames` (nomes já usados), `ig_posts`, `ig_comentarios`, `ig_stories` e `ig_reels`.

As fotos ficam dentro do próprio documento, em JPEG reduzido (o Firebase Storage exige o plano pago Blaze). Pelo mesmo motivo, o vídeo é reduzido no navegador de quem posta e guardado em partes de até 900 KB em `ig_reels/<id>/partes`. O plano grátis do Firestore tem 1 GB de espaço e 10 GB de tráfego por mês, então vídeos gastam bem mais que fotos.

## Chave do Firebase

A chave do Firebase não fica no código. O `scripts/app.js` lê a chave de `scripts/config.js`, que está no `.gitignore` e é criado na publicação pelo `ferramentas/gerar-config.mjs`, a partir da variável `FIREBASE_API_KEY`:

- **GitHub Pages:** segredo do repositório em Settings → Secrets and variables → Actions → `FIREBASE_API_KEY`. O site é publicado pelo fluxo `.github/workflows/pages.yml` a cada envio para a `main`.
- **Vercel:** variável de ambiente `FIREBASE_API_KEY` em Settings → Environment Variables do projeto (configuração em `vercel.json`).

Para rodar no seu computador, copie `scripts/config.example.js` para `scripts/config.js` e coloque a chave (com os emuladores, qualquer texto serve).

Quem visita o site ainda consegue ver a chave no navegador: todo site que usa o Firebase direto no navegador funciona assim. Por isso a chave fica restrita aos endereços do site no Google Cloud (APIs e serviços → Credenciais).

## Regras do Firestore

As regras ficam em `firestore.rules`. Sempre que esse arquivo mudar, publique de novo:
Firebase Console → Firestore Database → Regras → cole o conteúdo → **Publicar**.

## Testar localmente (sem mexer no banco de verdade)

Precisa do Node e do Java 25 ou mais novo.

```
npx firebase-tools emulators:start --project shaogalerry-ced4b
```

Depois abra http://localhost:15000. Nessa porta o site usa o Auth e o Firestore locais.
