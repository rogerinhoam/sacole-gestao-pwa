// @ts-check
import { createRepository } from '../src/db/repository.js';
import { generateId } from '../src/utils/text.js';

/**
 * Mini executor de testes ES Module para rodar direto no navegador contra IndexedDB real.
 */
export function createTestSuite() {
  /** @type {Array<{ suite: string, name: string, fn: () => Promise<void> | void }>} */
  const cases = [];

  /**
   * @param {string} suite
   * @param {string} name
   * @param {() => Promise<void> | void} fn
   */
  function test(suite, name, fn) {
    cases.push({ suite, name, fn });
  }

  function assert(condition, message) {
    if (!condition) {
      throw new Error(message || 'Asserção falhou.');
    }
  }

  function assertEqual(actual, expected, label = '') {
    if (actual !== expected) {
      throw new Error(
        `${label ? `${label}: ` : ''}esperado ${JSON.stringify(expected)}, recebido ${JSON.stringify(actual)}`
      );
    }
  }

  async function assertRejects(fn, expectedSubstring) {
    let threw = false;
    try {
      await fn();
    } catch (err) {
      threw = true;
      if (expectedSubstring) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes(expectedSubstring)) {
          throw new Error(`Erro esperado contendo "${expectedSubstring}", mas recebeu "${msg}"`);
        }
      }
    }
    if (!threw) {
      throw new Error('Era esperado lançar erro, mas a operação concluiu.');
    }
  }

  /**
   * Cria um banco IndexedDB temporário e isolado para cada caso de teste e o remove ao terminar.
   * @param {(repo: ReturnType<typeof createRepository>) => Promise<void>} fn
   */
  async function withTempRepo(fn) {
    const tempName = `sacole_test_${generateId()}`;
    const repo = createRepository(tempName);
    await repo.open();
    try {
      await fn(repo);
    } finally {
      await repo.close();
      await new Promise((resolve) => {
        const del = indexedDB.deleteDatabase(tempName);
        del.onsuccess = () => resolve(undefined);
        del.onerror = () => resolve(undefined);
        del.onblocked = () => resolve(undefined);
      });
    }
  }

  async function runAll() {
    const results = [];
    let passed = 0;
    let failed = 0;
    const failures = [];

    for (const tc of cases) {
      const start = performance.now();
      try {
        await tc.fn();
        passed += 1;
        results.push({
          suite: tc.suite,
          name: tc.name,
          ok: true,
          ms: Math.round(performance.now() - start),
        });
      } catch (err) {
        failed += 1;
        const message = err instanceof Error ? err.message : String(err);
        failures.push({ suite: tc.suite, name: tc.name, message });
        results.push({
          suite: tc.suite,
          name: tc.name,
          ok: false,
          message,
          ms: Math.round(performance.now() - start),
        });
      }
    }

    return {
      total: cases.length,
      passed,
      failed,
      failures,
      results,
    };
  }

  return {
    test,
    assert,
    assertEqual,
    assertRejects,
    withTempRepo,
    runAll,
  };
}
