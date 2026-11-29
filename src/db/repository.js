// @ts-check
import {
  DB_NAME,
  DB_VERSION,
  DEFAULT_SETTINGS,
  STORES,
  applySchemaMigrations,
  isValidSettingValue,
} from './schema.js';

/**
 * Mensagem amigável quando o armazenamento do aparelho estiver quase cheio.
 * @param {unknown} err
 * @returns {Error}
 */
function mapStorageError(err) {
  if (err && typeof err === 'object' && 'name' in err && err.name === 'QuotaExceededError') {
    return new Error(
      'O espaço de armazenamento do celular está quase cheio. Faça um backup em JSON e libere espaço no aparelho.'
    );
  }
  return err instanceof Error ? err : new Error(String(err ?? 'Erro ao acessar o banco local.'));
}

/**
 * Cria uma instância isolada do repositório IndexedDB.
 * Permite injetar `dbName` diferente nos testes automatizados sem afetar dados reais.
 * @param {string} [dbName]
 */
export function createRepository(dbName = DB_NAME) {
  /** @type {Promise<IDBDatabase> | null} */
  let dbPromise = null;

  /**
   * Abre (ou reaproveita) a conexão com o IndexedDB.
   * @returns {Promise<IDBDatabase>}
   */
  function open() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('Este navegador não oferece suporte ao armazenamento local IndexedDB.'));
        return;
      }

      const request = indexedDB.open(dbName, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = request.result;
        applySchemaMigrations(db, event.oldVersion, request.transaction);
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        reject(mapStorageError(request.error));
      };

      request.onblocked = () => {
        dbPromise = null;
        reject(new Error('O banco local está sendo atualizado em outra aba. Feche e reabra o aplicativo.'));
      };
    });

    return dbPromise;
  }

  /**
   * Fecha a conexão atual (útil em limpeza de testes e migrações).
   */
  async function close() {
    if (!dbPromise) return;
    try {
      const db = await dbPromise;
      db.close();
    } finally {
      dbPromise = null;
    }
  }

  /**
   * Executa trabalho síncrono/encadeado por callbacks IDB dentro de uma única transação atômica.
   * Nunca use `await` externo dentro de `workFn` para evitar `TransactionInactiveError`.
   * Realiza retry automático 1 vez caso a conexão tenha sido fechada em segundo plano (`InvalidStateError`).
   * @template T
   * @param {string[]} storeNames
   * @param {'readonly' | 'readwrite'} mode
   * @param {(stores: Record<string, IDBObjectStore>, setResult: (val: T) => void, abortWithError: (err: Error) => void, tx: IDBTransaction) => void} workFn
   * @param {boolean} [_retried]
   * @returns {Promise<T>}
   */
  async function runTransaction(storeNames, mode, workFn, _retried = false) {
    const db = await open();
    /** @type {IDBTransaction} */
    let tx;
    try {
      tx = db.transaction(storeNames, mode);
    } catch (err) {
      if (!_retried && err && typeof err === 'object' && 'name' in err && err.name === 'InvalidStateError') {
        dbPromise = null;
        return runTransaction(storeNames, mode, workFn, true);
      }
      throw mapStorageError(err);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      /** @type {T} */
      let resultValue;
      /** @type {Error | null} */
      let customError = null;

      /** @type {Record<string, IDBObjectStore>} */
      const stores = {};
      for (const name of storeNames) {
        stores[name] = tx.objectStore(name);
      }

      const setResult = (val) => {
        resultValue = val;
      };

      const abortWithError = (err) => {
        customError = err instanceof Error ? err : new Error(String(err));
        try {
          tx.abort();
        } catch {
          // Transação já encerrada
        }
      };

      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve(resultValue);
      };

      tx.onabort = () => {
        if (settled) return;
        settled = true;
        reject(customError || mapStorageError(tx.error));
      };

      tx.onerror = () => {
        if (settled) return;
        settled = true;
        reject(customError || mapStorageError(tx.error));
      };

      try {
        workFn(stores, setResult, abortWithError, tx);
      } catch (err) {
        abortWithError(mapStorageError(err));
      }
    });
  }

  /**
   * @template T
   * @param {string} storeName
   * @returns {Promise<T[]>}
   */
  function getAll(storeName) {
    return runTransaction([storeName], 'readonly', (stores, setResult) => {
      const req = stores[storeName].getAll();
      req.onsuccess = () => setResult(req.result || []);
    });
  }

  /**
   * @template T
   * @param {string} storeName
   * @param {IDBValidKey} key
   * @returns {Promise<T | undefined>}
   */
  function getByKey(storeName, key) {
    return runTransaction([storeName], 'readonly', (stores, setResult) => {
      const req = stores[storeName].get(key);
      req.onsuccess = () => setResult(req.result);
    });
  }

  /**
   * @template T
   * @param {string} storeName
   * @param {string} indexName
   * @param {IDBValidKey | IDBKeyRange} query
   * @returns {Promise<T[]>}
   */
  function getAllByIndex(storeName, indexName, query) {
    return runTransaction([storeName], 'readonly', (stores, setResult) => {
      const idx = stores[storeName].index(indexName);
      const req = idx.getAll(query);
      req.onsuccess = () => setResult(req.result || []);
    });
  }

  /**
   * Busca registros usando um `IDBKeyRange` (ou chave/nulo) sobre um índice.
   * @template T
   * @param {string} storeName
   * @param {string} indexName
   * @param {IDBKeyRange | IDBValidKey | null} [range]
   * @returns {Promise<T[]>}
   */
  function getAllByIndexRange(storeName, indexName, range = null) {
    return runTransaction([storeName], 'readonly', (stores, setResult) => {
      const idx = stores[storeName].index(indexName);
      const req = range !== null && range !== undefined ? idx.getAll(range) : idx.getAll();
      req.onsuccess = () => setResult(req.result || []);
    });
  }

  /**
   * Percorre um índice do fim para o início (`prev`) em O(1) e retorna o primeiro registro
   * que satisfaça o predicado opcional.
   * @template T
   * @param {string} storeName
   * @param {string} indexName
   * @param {((item: T) => boolean) | null} [predicate]
   * @returns {Promise<T | null>}
   */
  function getLatestByIndex(storeName, indexName, predicate = null) {
    return runTransaction([storeName], 'readonly', (stores, setResult) => {
      const idx = stores[storeName].index(indexName);
      const req = idx.openCursor(null, 'prev');
      let resolved = false;
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          if (!resolved) {
            resolved = true;
            setResult(null);
          }
          return;
        }
        const value = cursor.value;
        if (!predicate || predicate(value)) {
          resolved = true;
          setResult(value);
          return;
        }
        cursor.continue();
      };
    });
  }

  /**
   * Lê todas as configurações mescladas com os padrões.
   * @returns {Promise<typeof DEFAULT_SETTINGS>}
   */
  async function getSettings() {
    const rows = await getAll(STORES.SETTINGS);
    const merged = { ...DEFAULT_SETTINGS };
    for (const row of rows) {
      if (
        row &&
        typeof row.key === 'string' &&
        Object.hasOwn(DEFAULT_SETTINGS, row.key) &&
        isValidSettingValue(row.key, row.value)
      ) {
        // @ts-ignore
        merged[row.key] = row.value;
      }
    }
    return merged;
  }

  /**
   * Atualiza uma ou mais chaves de configuração válidas.
   * @param {Partial<typeof DEFAULT_SETTINGS>} patch
   * @returns {Promise<typeof DEFAULT_SETTINGS>}
   */
  async function updateSettings(patch) {
    if (!patch || typeof patch !== 'object') {
      return getSettings();
    }
    await runTransaction([STORES.SETTINGS], 'readwrite', (stores) => {
      const store = stores[STORES.SETTINGS];
      for (const [key, value] of Object.entries(patch)) {
        if (Object.hasOwn(DEFAULT_SETTINGS, key) && isValidSettingValue(key, value)) {
          store.put({ key, value });
        }
      }
    });
    return getSettings();
  }

  return {
    dbName,
    open,
    close,
    runTransaction,
    getAll,
    getByKey,
    getAllByIndex,
    getAllByIndexRange,
    getLatestByIndex,
    getSettings,
    updateSettings,
  };
}
