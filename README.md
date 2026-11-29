# Sacolé Fácil (V2.0) — PWA de Gestão de Estoque, Vendas e Fiado

Aplicativo web instalável (**PWA Offline-First**) projetado especificamente para a rotina de venda cotidiana de sacolés artesanais em smartphones **Android** — com operação com uma mão, alto contraste **WCAG AAA (>= 7:1)** nos modos claro e escuro e funcionamento integral sem internet.

A **Versão 2.0** mantém intacto o princípio do **Teste dos 3 Segundos** (apenas 4 abas e zero pop-ups bloqueantes na frente do cliente), incorporando recursos opt-in de alto retorno, proteção contra XSS/injeção e escalabilidade no IndexedDB v2.

- **Demo ao vivo (GitHub Pages):** [https://rogerinhoam.github.io/sacole-gestao-pwa/](https://rogerinhoam.github.io/sacole-gestao-pwa/)

## 📸 Prévia

![Prévia da interface](./docs/preview.png)

---

## Principais Funcionalidades (V2.0)

- **Vender (PDV Rápido com Baixa Automática)**:
  - Lista inteligente com atualização DOM *in-place* (sabores disponíveis e mais vendidos no topo), cartão compacto em telas `360px` e toque direto no cartão ou no `+` para somar unidades.
  - Toque no número do contador (`qty > 0`) para atalho rápido (`5`, `10`, `15`, `20` ou digitação livre) e badge **Acima do saldo** quando o pedido ultrapassar o estoque.
  - Barra flutuante do carrinho persistente em `sessionStorage` (com limpeza automática de sabores arquivados via `pruneCart()`) e toast **Desfazer** ao limpar o pedido ou concluir uma venda.
  - **Atalhos opcionais no pagamento**: pagamento padrão configurável (**Dinheiro** ou **Pix**), chave **Pix** com botão **Copiar Pix**, **Combos automáticos** (aplicados em tempo real no carrinho), desconto pontual com **"Fechar em R$"** + chip **"Arredondar"**, cédulas inteligentes de troco e **Pagamento Dividido** (`+ Dividir pagamento` combinando Dinheiro, Pix e Fiado).
  - **Modo Bolsa Térmica / Isopor** (opt-in nas Preferências): alterna a origem da venda entre **Freezer** e **Bolsa** direto no topo da tela Vender.
  - Cartão **"Repetir última"** atualizado em tempo real após cada venda, com atalho discreto para gerar **Comprovante PNG**.

- **Estoque (Controle do Freezer, Encomendas e Cardápio)**:
  - Cadastro de sabores com preço, **custo unitário opcional** (exibindo margem estimada), cor identificadora com rótulos acessíveis em pt-BR, categoria e alerta de estoque mínimo.
  - Reposição individual (**+ Repor**), reposição em lote (**Leva do Dia** atômica) e ajuste manual / contagem real (**Conferir saldo**).
  - **Cardápio do Dia** em 1 toque (com banner ilustrado `assets/banner-cardapio.png`, lista apenas sabores disponíveis + aviso de últimas unidades + chave Pix opcional, pronto para copiar ou enviar no WhatsApp).
  - Velocidade de saída nos últimos 14 dias (`média X/dia · dura ~Y dias`), alerta clicável de **Giro rápido acabando** e aviso leve de sabores parados.
  - Ferramentas secundárias em **Mais**: **Encomendas Agendadas** (festas e reservas com sinal e status `Pendente -> Pronta -> Entregue`), **Combos Promocionais**, **Reajustar Preços em Lote** e **Bolsa Térmica / Isopor**.

- **Fiado (Contas a Receber e Caderninho)**:
  - Consolidação automática por cliente (deduplicação normalizada ignorando acentos/espaços) sem sobrescrever a observação permanente do cliente em compras seguintes.
  - **+ Saldo anterior** para migrar dívidas antigas do caderninho sem alterar o estoque nem inflar o faturamento de vendas do dia.
  - Busca progressiva (exibida com `>= 6` devedores), filtro **Atrasados**, ordenação automática por atraso/antiguidade e exibição de saldo acumulado durante nova venda fiado.
  - Quitação total, por compra específica ou pagamento parcial **FIFO** (em Dinheiro ou Pix), histórico detalhado das parcelas pagas, cobrança educada no **WhatsApp** com chave Pix e **Enviar recibo** (texto no WhatsApp ou **Comprovante PNG**).
  - Acesso rápido às **Encomendas Agendadas** com contador de reservas ativas.

- **Resumo, Gastos, Comprovantes e Backup Seguro**:
  - Seletor compacto **Hoje | Ontem | 7d | Mês** no fuso horário local do aparelho (sem deslocamento UTC na virada da noite).
  - Separação rigorosa entre **Total vendido**, **Caixa que entrou** (à vista + parcelas pagas de fiados) e **Sobra real** (`Entrou − Gastos`).
  - **Gastos e Sobra Real**: lançamento rápido de compras de ingredientes, embalagens e outros gastos, além de **Margem estimada** quando custos unitários são cadastrados.
  - **Fechamento no WhatsApp**, **Conferir caixa físico** (comparação com dinheiro esperado em caixa), ranking com rateio exato de descontos, **Comprovante Visual PNG** (720px via Canvas offline) e estorno rastreável.
  - **Backup JSON v2** atômico das 9 object stores com checksum **SHA-256** obrigatório (via `crypto.subtle` com fallback síncrono), migração automática de backups v1, compartilhamento via **Web Share** (Drive/WhatsApp), alerta de regressão ao restaurar e lembrete discreto com opção **Adiar 1 dia**.
  - **Exportação CSV** com BOM UTF-8, valores numéricos somáveis no Excel e proteção contra *CSV/Formula Injection*.

---

## Segurança, Confiabilidade Offline e Acessibilidade

- **Segurança & CSP**: Política `script-src 'self'` em `netlify.toml` e `vercel.json`, zero scripts inline em `index.html` e `tests/run-tests.html`, escape HTML (`escapeHtml`), validação estrita de cores hexadecimais (`#RRGGBB`), IDs seguros (`isSafeEntityId`), proteção contra *Prototype Pollution* nas configurações e validação completa das 9 tabelas na restauração.
- **PWA & IndexedDB v2**: Service Worker (`sacole-facil-v2.0.0`) com precache `{ cache: 'no-cache' }` de 38 ativos, navegação Cache-First sem split-brain, atualização automática ao virar a meia-noite e ao retomar aba (`visibilitychange`), `db.onclose` com retry automático em `InvalidStateError` e `navigator.storage.persist()`.
- **WCAG AAA & Ergonomia Mobile**: Contraste `>= 7:1` no modo claro e escuro, alvos táteis `>= 48px`, `toast-region` elevada acima da barra do carrinho (`has-cart-bar`), controle de foco/histórico (`popstate` + `inert`) no Bottom Sheet e liberação automática de espaço quando o teclado virtual abre.

---

## Arquitetura do Projeto

Projeto estático **Zero-Build** (ES2022+ Modules com `// @ts-check` e JSDoc em pt-BR), com importação estática da tela inicial (`sellView.js`) e carregamento sob demanda (*lazy import*) das demais abas:

```text
sacole-gestao-pwa/
├── index.html                        # App Shell PWA (4 abas + metas theme-color + modulepreload)
├── manifest.webmanifest              # Standalone portrait + launch_handler + ícones maskable
├── sw.js                             # Service Worker v2.0.0 Cache-First resiliente
├── netlify.toml / vercel.json        # Cabeçalhos CSP, segurança e controle de cache
├── assets/
│   └── banner-cardapio.png           # Ilustração horizontal para Cardápio do Dia
├── icons/                            # Ícones PNG (192/512 normal e maskable, apple-touch 180) + SVG
├── styles/
│   ├── tokens.css                    # Tokens claro/escuro WCAG AAA (>= 7:1)
│   ├── base.css                      # Reset, tipografia tabular, travas de scroll e folha
│   ├── components.css                # Bottom Nav, Sheet, Toast, Toggle Switch, Pix Box, Cards
│   └── views.css                     # Layouts compactos >= 360px sem rolagem horizontal
├── src/
│   ├── main.js                       # Bootstrap, lazy views, ciclo PWA, virada do dia e tema
│   ├── db/
│   │   ├── schema.js                 # Esquema IndexedDB v2 (9 object stores + migração v1 -> v2)
│   │   └── repository.js             # Repositório atômico com retry onclose e consultas indexadas
│   ├── services/
│   │   ├── stockService.js           # Sabores, custo, Leva do Dia, reajuste em lote, bolsa e cardápio
│   │   ├── salesService.js           # Baixa atômica, pagamento dividido, combos, bolsa e estorno
│   │   ├── debtService.js            # Clientes, saldo anterior, FIFO, recibos e WhatsApp
│   │   ├── reportService.js          # Caixa, sobra real, margem, velocidade de giro e fechamento
│   │   ├── backupService.js          # Backup JSON v2 (SHA-256), migração v1->v2, restauração e CSV
│   │   ├── expenseService.js         # Lançamento e listagem de gastos operacionais
│   │   ├── orderService.js           # Encomendas agendadas e reservas de festas
│   │   ├── comboService.js           # Regras e avaliação ótima de combos automáticos
│   │   └── receiptService.js         # Gerador de comprovantes visuais em PNG via Canvas
│   ├── state/store.js                # Estado reativo, rascunho em sessionStorage e pruneCart()
│   ├── ui/
│   │   ├── appShell.js               # Barra superior, navegação inferior e toasts seguros
│   │   ├── bottomSheet.js            # Folha modal ergonômica com popstate, inert e foco
│   │   ├── components/currencyInput.js
│   │   └── views/                    # sellView.js, stockView.js, debtView.js, summaryView.js
│   └── utils/                        # money.js, dates.js, text.js, haptics.js, icons.js (SVG)
├── tests/                            # Suíte de 37 testes automatizados em IndexedDB real
│   ├── run-tests.html                # Página executora compatível com CSP script-src 'self'
│   ├── run-tests.js                  # Registrador de suítes e renderizador seguro (escapeHtml)
│   ├── test-runner.js                # Mini executor ES Module isolado por banco temporário
│   ├── money-dates.test.js           # 6 testes de moeda, datas locais, segurança e SHA-256
│   ├── stock.test.js                 # 8 testes de estoque, lote, reajustes, bolsa e cardápio
│   ├── sales-debt.test.js            # 10 testes de vendas, descontos, fiado, estorno e relatórios
│   ├── backup.test.js                # 6 testes de backup, segurança, migração v1->v2 e CSV
│   └── v2-features.test.js           # 7 testes da V2.0 (IDB v1->v2, SPLIT, combos, gastos, PNG, etc.)
├── scripts/
│   ├── generate-icons.ps1            # Gerador dos ícones PNG oficiais + banner
│   └── serve.ps1                     # Servidor HTTP local em PowerShell
└── docs/
    ├── PUBLICACAO_PWA.md
    ├── GUIA_RAPIDO_USUARIA.md
    └── RELATORIO_APRIMORAMENTOS.md
```

---

## Como Executar Localmente

### Windows (PowerShell / Atalho)
1. Dê um duplo clique em **`Abrir_App_Local.bat`** (ou execute no PowerShell):
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\serve.ps1 -Port 4173
   ```

### Multiplataforma (Linux / macOS / Windows)
Como o projeto é 100% estático com ES Modules, basta servir a pasta raiz por HTTP local (não abra via `file://` devido às restrições de módulos ES e Service Worker):

```bash
# Opção 1: Python 3
python -m http.server 4173
# (Em alguns sistemas Linux/macOS: python3 -m http.server 4173)

# Opção 2: Node.js (npx serve)
npx serve -l 4173 .
```

Em seguida, acesse no navegador:
- Aplicativo: `http://localhost:4173/`
- Suíte de testes automatizados (37 testes): `http://localhost:4173/tests/run-tests.html`

> **Dica de Publicação**: Para instalar no smartphone Android via Chrome, o PWA precisa ser servido em **HTTPS**. Veja o passo a passo gratuito em [docs/PUBLICACAO_PWA.md](./docs/PUBLICACAO_PWA.md).

---

## Aprendizados / Decisões Técnicas

- **Zero-Build com ES2022+ Modules e `// @ts-check`**: eliminação completa de *bundlers* e dependências de compilação, mantendo verificação estática via JSDoc + TypeScript check e carregamento sob demanda (*lazy import*) das abas secundárias.
- **IndexedDB v2 Atômico e Resiliente**: transações isoladas nas 9 *object stores*, migração automática de dados v1 → v2, proteção contra fechamento inesperado de conexão (`db.onclose` / *retry* em `InvalidStateError`) e solicitação de armazenamento persistente (`navigator.storage.persist()`).
- **CSP Estrita e Defesa em Profundidade**: política `script-src 'self'` sem nenhum script *inline* (inclusive na página de testes), sanitização de HTML/cores/IDs, proteção contra *Prototype Pollution* e *CSV/Formula Injection*, além de integridade de backups com checksum SHA-256.
- **Testes Automatizados sem Framework**: mini executor ES Module próprio (`tests/test-runner.js`) que roda os 37 testes diretamente no navegador contra instâncias temporárias e isoladas do IndexedDB real (`withTempRepo`).

---

## Licença

Distribuído sob a licença **MIT**. Consulte o arquivo [LICENSE](./LICENSE) para mais detalhes.
