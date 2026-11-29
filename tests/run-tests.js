// @ts-check
import { escapeHtml } from '../src/utils/text.js';
import { createTestSuite } from './test-runner.js';
import { registerMoneyAndDatesTests } from './money-dates.test.js';
import { registerStockTests } from './stock.test.js';
import { registerSalesAndDebtTests } from './sales-debt.test.js';
import { registerBackupTests } from './backup.test.js';
import { registerV2FeaturesTests } from './v2-features.test.js';

/**
 * Executa todas as suítes de testes ES Module contra IndexedDB real no navegador
 * e renderiza o relatório com escape HTML seguro (compatível com CSP `script-src 'self'`).
 */
async function runAllSuites() {
  const summaryEl = document.getElementById('summary');
  const resultsEl = document.getElementById('results');

  const suite = createTestSuite();
  registerMoneyAndDatesTests(suite);
  registerStockTests(suite);
  registerSalesAndDebtTests(suite);
  registerBackupTests(suite);
  registerV2FeaturesTests(suite);

  const report = await suite.runAll();
  /** @type {any} */ (window).__TEST_RESULTS__ = report;

  if (summaryEl) {
    summaryEl.className = `summary ${report.failed === 0 ? 'ok' : 'fail'}`;
    summaryEl.textContent = `${report.passed} de ${report.total} testes passaram (${report.failed} falhas).`;
  }

  if (resultsEl) {
    resultsEl.innerHTML = report.results
      .map(
        (r) => `
        <div class="item ${r.ok ? 'ok' : 'fail'}">
          <div>
            <div class="item-suite">${escapeHtml(r.suite)}</div>
            <div class="item-name">${escapeHtml(r.name)}</div>
            ${r.message ? `<div class="item-msg">${escapeHtml(r.message)}</div>` : ''}
          </div>
          <div class="badge">${r.ok ? `OK (${r.ms}ms)` : 'FALHOU'}</div>
        </div>
      `
      )
      .join('');
  }
}

runAllSuites().catch((err) => {
  const summaryEl = document.getElementById('summary');
  const msg = err instanceof Error ? err.message : String(err);
  if (summaryEl) {
    summaryEl.className = 'summary fail';
    summaryEl.textContent = `Falha crítica ao inicializar a suíte de testes: ${msg}`;
  }
  /** @type {any} */ (window).__TEST_RESULTS__ = {
    total: 0,
    passed: 0,
    failed: 1,
    failures: [{ suite: 'Inicialização', name: 'runAllSuites', message: msg }],
    results: [],
  };
});
