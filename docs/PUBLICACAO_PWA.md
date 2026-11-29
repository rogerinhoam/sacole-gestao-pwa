# Guia de Publicação Gratuita do PWA (HTTPS para Android)

Para o Google Chrome do Android permitir a instalação na tela inicial (**Adicionar à tela inicial** / **Instalar aplicativo**) e ativar o modo offline completo via Service Worker, o aplicativo precisa estar hospedado em um endereço **HTTPS**.

Como o **Sacolé Fácil** é 100% estático (sem necessidade de build nem servidor pago), você pode publicá-lo gratuitamente em menos de 3 minutos usando qualquer uma das opções abaixo.

---

## Opção 1 — Netlify Drop (Mais Rápida, Sem Comandos)

1. Acesse [https://app.netlify.com/drop](https://app.netlify.com/drop) no computador e faça login gratuito.
2. Arraste a pasta completa `sacole-gestao-pwa` (não inclua arquivos desnecessários; pode remover `scripts/` ou manter, o `netlify.toml` já configura tudo).
3. Em poucos segundos, o Netlify gera um link HTTPS pronto (ex.: `https://meu-sacole.netlify.app`).
4. Abra esse link no **Google Chrome do celular Android** e toque em **Instalar aplicativo**.

> O arquivo `netlify.toml` já incluso garante que o `sw.js` nunca fique preso em cache antigo e que o `manifest.webmanifest` seja servido com o `Content-Type` oficial.

---

## Opção 2 — GitHub Pages (Gratuito e Permanente)

1. Crie um repositório no GitHub (por exemplo, `sacole-facil`).
2. Envie todos os arquivos da pasta `sacole-gestao-pwa` para a raiz do branch `main`.
   - O arquivo `.nojekyll` já está incluído para que nenhum arquivo ou pasta seja ignorado.
   - Todos os caminhos do app (`./icons/...`, `./sw.js`, `./manifest.webmanifest`) são relativos, funcionando mesmo em subcaminhos como `https://usuario.github.io/sacole-facil/`.
3. No repositório do GitHub, acesse **Settings → Pages**.
4. Em **Build and deployment → Source**, selecione **Deploy from a branch**, escolha o branch `main` e a pasta `/ (root)` e clique em **Save**.
5. Aguarde cerca de 1 minuto e acesse a URL HTTPS exibida no topo da página pelo Chrome do Android.

---

## Opção 3 — Vercel

1. Instale a CLI da Vercel ou conecte o repositório GitHub em [https://vercel.com/new](https://vercel.com/new).
2. Deixe **Framework Preset** como `Other` e **Output Directory** como `.` (raiz).
3. Clique em **Deploy**. O arquivo `vercel.json` já aplica os cabeçalhos adequados para `sw.js` e `manifest.webmanifest`.

---

## Checklist Rápido Pós-Publicação no Android

1. Abra a URL HTTPS no **Google Chrome** do smartphone Android.
2. Toque em **Instalar aplicativo no celular** (na aba **Resumo**) ou no menu **`⋮` → Adicionar à tela inicial**.
3. Abra o app pelo ícone da tela inicial e confirme que abre em tela cheia (sem barra de endereço).
4. Ative o **Modo Avião** do celular, feche e abra o aplicativo novamente pelo ícone — ele deve carregar na hora e permitir vender, repor e quitar fiados normalmente.
