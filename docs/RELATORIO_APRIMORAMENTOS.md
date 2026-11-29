# Relatório Técnico de Evolução e Aprimoramentos — Sacolé Fácil V2.0

Todas as correções de segurança, escalabilidade e funcionalidades implementadas na **Versão 2.0** do **Sacolé Fácil** respeitaram o critério do **Teste dos 3 Segundos**: manter 4 abas principais, tela inicial limpa na frente do cliente e recursos avançados organizados de forma progressiva (*opt-in* ou recolhidos).

---

## 1. Correções Críticas (P0 — Segurança, Domínio, UX e Confiabilidade PWA)

1. **Segurança XSS, CSS Injection, CSP e Blindagem de Backup**:
   - Escape HTML consistente (`escapeHtml()`) em todas as views (`sellView`, `stockView`, `debtView`, `summaryView`), no `main.js` e no executor `tests/run-tests.js`.
   - Extração do `<script type="module">` inline de `tests/run-tests.html` para `tests/run-tests.js`, permitindo `Content-Security-Policy` estrita (`script-src 'self'`) em `netlify.toml` e `vercel.json`.
   - Validação de `colorTag` (`isValidHexColor`), identificadores (`isSafeEntityId`), proteção contra *Prototype Pollution* (`Object.hasOwn(DEFAULT_SETTINGS, key)` + `isValidSettingValue`), exigência de checksum **SHA-256** de 64 caracteres hexadecimais no backup e limite de 15 MB antes de leitura em memória.
   - Snapshot atômico em transação única `readonly` no `exportBackupPayload({ markBackupDone: false })`, marcando `lastBackupAt` somente após confirmação da entrega/compartilhamento do arquivo (`markBackupCompleted()`).
   - Neutralização de *CSV/Formula Injection* (`=`, `+`, `-`, `@`, `\t`, `\r`) e exportação numérica somável no `exportSalesCsv()`.

2. **Integridade Financeira, Estoque e Fiado**:
   - Validação rigorosa de milhar/decimal pt-BR e en-US em `parseCurrencyToCents()` (aceitando `"1.000"`, `"1.250,50"`, `"1.000.000"`, `1.005` com `Number.EPSILON` e rejeitando `"10,5.0"`, `"1.2,50"`, `"1.00.0"`, `NaN`, `Infinity` e negativos).
   - Correção de fuso horário em `getLocalDayKey('YYYY-MM-DD')` (sem deslocamento UTC-3) e diferença de dias via `Date.UTC` em `daysSince()`.
   - Remoção do clamp silencioso de descontos em `sellView` / `salesService`: bloqueio explícito de desconto maior que o subtotal, fiado com total `R$ 0,00`, dinheiro entregue menor que o total e venda/reposição/ajuste de sabores arquivados.
   - Preservação do `customer.note` permanente em novas compras fiado; cálculo separado de `remainingCustomerBalanceCents` (global) vs `remainingDebtBalanceCents` (compra específica) em `registerCustomerPayment()`; agrupamento por `flavorId` em `cancelSale()` eliminando *lost update*; e bloqueios anti-duplo-toque nos serviços e botões assíncronos.

3. **UX Mobile Android, Contraste WCAG AAA e Ciclo de Vida PWA**:
   - Contraste `>= 7:1` no Modo Claro e Modo Escuro com tokens dedicados (`--primary-fg`, `--nav-badge-bg/text`, `--toast-bg/border` e bordas de alertas/KPIs).
   - Elevação da região de toast (`body.has-cart-bar .toast-region`) acima da barra do carrinho, eliminando sobreposição acidental do botão **Desfazer** sobre **Finalizar Venda**.
   - Atualização incremental de `"Repetir última venda"` com estado vivo e sem leitura desnecessária de vendas enquanto o carrinho tem itens; correção do fast-path de filtros/alertas em `stockView`.
   - Service Worker `sacole-facil-v2.0.0` sem reload na primeira visita (`hadController`), sem sobrescrita em segundo plano do `index.html` no cache antigo, compatível com `request.redirect === 'manual'` e `cache.put` resiliente.
   - Tratamento de `db.onclose` com *retry* automático em `InvalidStateError` no `repository.js`, captura síncrona de `beforeinstallprompt`, detecção de virada da meia-noite e troca de tema do sistema em tempo real.

---

## 2. Escalabilidade e Ergonomia (P1 + P2)

1. **Banco IndexedDB v2 (`DB_VERSION = 2`)**:
   - Migração estruturada `applySchemaMigrations(db, oldVersion, tx)` preservando dados v1, removendo o índice booleano `by_active`, criando índices compostos (`by_flavor_createdAt` em `stockMovements`, `by_updatedAt` em `debtEntries`) e adicionando as stores `expenses`, `orders` e `combos`.
   - Consultas escaláveis com `IDBKeyRange.lowerBound()` (`getAllByIndexRange`), cursor reverso `O(1)` (`getLatestByIndex` em `getLastCompletedSale`), contagem leve de devedores via índice `by_status` e carregamento *lazy* das abas secundárias (`stockView`, `debtView`, `summaryView`).
   - Checksum assíncrono via `crypto.subtle.digest` (`sha256HexAsync`) com fallback síncrono offline e migração automática de backups `schemaVersion: 1 -> 2`.

2. **Ergonomia Mobile `360x800`**:
   - Patch DOM *in-place* na lista de vendas, modo compacto `.qty-stepper--zero` liberando largura para nomes de sabores, atalho rápido de quantidade (`5`, `10`, `15`, `20`), alvos táteis `>= 48px`, `popstate` preservando `location.hash`, trava de fundo (`inert` + `sheet-open`) e adaptação ao teclado virtual (`max-height: 520px`).
   - Ilustrações vetoriais SVG leves (`ILLUSTRATIONS` em `src/utils/icons.js`) compatíveis com claro e escuro, além de `assets/banner-cardapio.png` e ícones maskable renovados.

---

## 3. Recursos da Versão 2.0 (P3 — Opt-in e Organizados)

| Recurso V2.0 | Onde Fica na Interface | Camada Técnica / Serviço |
| :--- | :--- | :--- |
| **Chave Pix & Pagamento Padrão** | Resumo → Preferências; etapa Pix, Fiado e Cardápio | `schema.js` (`pixKey`, `defaultPaymentMethod`) + `debtService.js` |
| **Cardápio do Dia em 1 Toque** | Estoque → **Cardápio** | `stockService.buildDailyMenuText()` + `assets/banner-cardapio.png` |
| **Desconto "Fechar em R$" e Arredondar** | Vender → Pagamento → `+ Dar desconto` | `sellView.js` |
| **Saldo Anterior (Caderninho)** | Fiado → **+ Saldo anterior** | `debtService.createLegacyDebt()` (`saleId: legacy_*`) |
| **Pagamento Dividido (`SPLIT`)** | Vender → Pagamento → `+ Dividir pagamento` | `salesService.js` + `reportService.js` + `backupService.js` |
| **Combos Promocionais Automáticos** | Resumo → **Combos / Promoções** (ou Estoque → Mais) | `comboService.js` (`evaluateCartCombos`) + store `combos` |
| **Gastos, Custo Unitário e Sobra Real** | Resumo → **Gastos e Sobra Real**; Estoque → Sabor | `expenseService.js` + `reportService.js` + store `expenses` |
| **Encomendas Agendadas (Festas)** | Fiado → **Encomendas** ou Estoque → Mais | `orderService.js` + store `orders` |
| **Modo Bolsa Térmica / Isopor** | Opt-in nas Preferências → Vender & Estoque | `stockService` (`loadCooler`, `returnCoolerToFreezer`) + `salesService` |
| **Leva do Dia & Reajuste em Lote** | Estoque → **Leva do Dia** / **Mais** | `stockService` (`replenishBatch`, `bulkAdjustPrices`) |
| **Conferência de Caixa Físico & Filtro Ontem** | Resumo → `Hoje \| Ontem \| 7d \| Mês` / **Conferir caixa físico** | `dates.js` + `reportService.js` + `summaryView.js` |
| **Comprovante Visual PNG (720px)** | Vender (`Repetir última`), Fiado (`Enviar recibo`) e Resumo | `receiptService.js` (Canvas 2D offline com fallback vetorial) |

---

## 4. Garantia de Qualidade Automatizada (`tests/`)

A suíte executável diretamente no navegador em [tests/run-tests.html](../tests/run-tests.html) foi expandida de **16** para **37 casos de teste automatizados** contra IndexedDB real temporário:

- `tests/money-dates.test.js` (**6 testes**): parser monetário estrito, fuso local em `getLocalDayKey`, períodos (`today`/`yesterday`/`7d`/`month`), `daysSince`, `escapeHtml`, `isValidHexColor`, `isSafeEntityId`, `sanitizePhoneForWhatsApp` e `sha256Hex`/`sha256HexAsync`.
- `tests/stock.test.js` (**8 testes**): cadastro com custo, atualização/colisão/cor, movimentações e entradas inválidas, arquivamento/reativação, `replenishBatch`, `bulkAdjustPrices`, `loadCooler`/`returnCoolerToFreezer` e `buildDailyMenuText`.
- `tests/sales-debt.test.js` (**10 testes**): vendas multi-sabor, descontos e bloqueios P0, snapshot histórico, clique duplo, preservação de `customer.note`, pagamento por `debtId` com saldo global, `createLegacyDebt`, WhatsApp cobrança/recibo, `getLastCompletedSale` `O(1)`, estornos (inclusive fiado `PAID` e itens repetidos) e relatórios por período.
- `tests/backup.test.js` (**6 testes**): ciclo completo nas 9 stores, controle de `markBackupCompleted`, rejeição de checksum ausente/adulterado, validação contra XSS/cores inválidas/duplicidades/prototype pollution, migração de backup `v1 -> v2` e CSV seguro contra formula injection.
- `tests/v2-features.test.js` (**7 testes**): migração real IndexedDB `v1 -> v2` (remoção de `by_active`, preservação de dados, novos índices e stores), `expenseService` + `reportService`, pagamento dividido (`SPLIT`), `comboService`, `orderService`, geração PNG em `receiptService` e `store.pruneCart()`.
