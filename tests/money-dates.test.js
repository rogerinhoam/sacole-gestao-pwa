// @ts-check
import {
  calculateChangeCents,
  formatCents,
  formatCentsPlain,
  parseCurrencyToCents,
} from '../src/utils/money.js';
import {
  addDaysToLocalKey,
  daysSince,
  formatDateBR,
  formatShortDayBR,
  getLocalDayKey,
  getNextDayOfMonthKey,
  getNextWeekdayDate,
  getPeriodBounds,
  isDateOverdue,
  isIsoInBounds,
} from '../src/utils/dates.js';
import {
  escapeHtml,
  isSafeEntityId,
  isValidHexColor,
  normalizeText,
  sanitizePhoneForWhatsApp,
  sha256Hex,
  sha256HexAsync,
} from '../src/utils/text.js';

/**
 * Registra testes unitários dos utilitários de moeda, datas locais, validação e texto.
 * @param {ReturnType<import('./test-runner.js').createTestSuite>} t
 */
export function registerMoneyAndDatesTests(t) {
  const S = 'Moeda, Datas Locais e Texto';

  t.test(S, 'Converte entradas de moeda pt-BR/en-US e rejeita formatos ambíguos ou inválidos', () => {
    t.assertEqual(parseCurrencyToCents('3,50'), 350);
    t.assertEqual(parseCurrencyToCents('3.50'), 350);
    t.assertEqual(parseCurrencyToCents('3.5'), 350);
    t.assertEqual(parseCurrencyToCents('3'), 300);
    t.assertEqual(parseCurrencyToCents('R$ 12,5'), 1250);
    t.assertEqual(parseCurrencyToCents('10,50'), 1050);
    t.assertEqual(parseCurrencyToCents('1.000'), 100000);
    t.assertEqual(parseCurrencyToCents('1.250,50'), 125050);
    t.assertEqual(parseCurrencyToCents('1.250,99'), 125099);
    t.assertEqual(parseCurrencyToCents('1.000.000'), 100000000);
    t.assertEqual(parseCurrencyToCents('19,99'), 1999);

    // Entradas numéricas e precisão IEEE-754
    t.assertEqual(parseCurrencyToCents(1.005), 101);
    t.assertEqual(parseCurrencyToCents(0), 0);
    t.assertEqual(parseCurrencyToCents(Number.NaN), null);
    t.assertEqual(parseCurrencyToCents(Number.POSITIVE_INFINITY), null);
    t.assertEqual(parseCurrencyToCents(Number.NEGATIVE_INFINITY), null);
    t.assertEqual(parseCurrencyToCents(-1), null);

    const sum = (parseCurrencyToCents('0,10') || 0) + (parseCurrencyToCents('0,20') || 0);
    t.assertEqual(sum, 30, '0,10 + 0,20 em centavos');

    // Malformados e negativos devem retornar null
    t.assertEqual(parseCurrencyToCents(''), null);
    t.assertEqual(parseCurrencyToCents('-3,00'), null);
    t.assertEqual(parseCurrencyToCents('abc'), null);
    t.assertEqual(parseCurrencyToCents('3,999'), null);
    t.assertEqual(parseCurrencyToCents('10,5.0'), null);
    t.assertEqual(parseCurrencyToCents('1.2,50'), null);
    t.assertEqual(parseCurrencyToCents('1.00.0'), null);
  });

  t.test(S, 'Formata centavos e calcula troco com exatidão', () => {
    t.assertEqual(formatCents(350), 'R$ 3,50');
    t.assertEqual(formatCents(0), 'R$ 0,00');
    t.assertEqual(formatCents(-250), '-R$ 2,50');
    t.assertEqual(formatCentsPlain(1050), '10,50');
    t.assertEqual(calculateChangeCents(750, 2000), 1250);
    t.assertEqual(calculateChangeCents(750, 500), -250);
  });

  t.test(S, 'getLocalDayKey preserva YYYY-MM-DD sem deslocar UTC e rejeita datas inválidas', () => {
    t.assertEqual(getLocalDayKey('2026-05-15'), '2026-05-15');
    t.assertEqual(getLocalDayKey('invalid'), '');
    t.assertEqual(getLocalDayKey('2026-02-31'), '');
    t.assertEqual(getLocalDayKey(''), '');
    t.assertEqual(getLocalDayKey(new Date('invalid')), '');

    const lateNight = new Date(2026, 4, 15, 23, 55, 0, 0);
    t.assertEqual(getLocalDayKey(lateNight), '2026-05-15');
    t.assertEqual(getLocalDayKey(lateNight.toISOString()), '2026-05-15');

    if (lateNight.getTimezoneOffset() === 180) {
      t.assertEqual(getLocalDayKey('2026-05-15T23:55:00-03:00'), '2026-05-15');
    }
  });

  t.test(S, 'getPeriodBounds suporta today, yesterday, 7d e month no fuso horário local', () => {
    const now = new Date(2026, 4, 15, 14, 30, 0, 0);
    const lateNightSameDay = new Date(2026, 4, 15, 23, 55, 0, 0);
    const startOfSameDay = new Date(2026, 4, 15, 0, 1, 0, 0);
    const earlyMorningNextDay = new Date(2026, 4, 16, 0, 5, 0, 0);
    const yesterdayMorning = new Date(2026, 4, 14, 8, 0, 0, 0);
    const yesterdayNight = new Date(2026, 4, 14, 23, 50, 0, 0);
    const twoDaysAgo = new Date(2026, 4, 13, 23, 59, 0, 0);
    const sixDaysAgo = new Date(2026, 4, 9, 0, 1, 0, 0);
    const eightDaysAgo = new Date(2026, 4, 7, 23, 59, 0, 0);
    const monthStart = new Date(2026, 4, 1, 0, 1, 0, 0);
    const prevMonthEnd = new Date(2026, 3, 30, 23, 59, 0, 0);

    const todayBounds = getPeriodBounds('today', now);
    t.assertEqual(todayBounds.label, 'Hoje');
    t.assert(isIsoInBounds(lateNightSameDay.toISOString(), todayBounds), '23:55 deve pertencer ao Hoje local');
    t.assert(isIsoInBounds(startOfSameDay.toISOString(), todayBounds), '00:01 deve pertencer ao Hoje local');
    t.assert(!isIsoInBounds(earlyMorningNextDay.toISOString(), todayBounds), 'Dia seguinte não entra em Hoje');

    const yesterdayBounds = getPeriodBounds('yesterday', now);
    t.assertEqual(yesterdayBounds.label, 'Ontem');
    t.assert(isIsoInBounds(yesterdayMorning.toISOString(), yesterdayBounds));
    t.assert(isIsoInBounds(yesterdayNight.toISOString(), yesterdayBounds));
    t.assert(!isIsoInBounds(startOfSameDay.toISOString(), yesterdayBounds));
    t.assert(!isIsoInBounds(twoDaysAgo.toISOString(), yesterdayBounds));

    const sevenDaysBounds = getPeriodBounds('7d', now);
    t.assertEqual(sevenDaysBounds.label, 'Últimos 7 dias');
    t.assert(isIsoInBounds(sixDaysAgo.toISOString(), sevenDaysBounds));
    t.assert(isIsoInBounds(lateNightSameDay.toISOString(), sevenDaysBounds));
    t.assert(!isIsoInBounds(eightDaysAgo.toISOString(), sevenDaysBounds));

    const monthBounds = getPeriodBounds('month', now);
    t.assertEqual(monthBounds.label, 'Este mês');
    t.assert(isIsoInBounds(monthStart.toISOString(), monthBounds));
    t.assert(!isIsoInBounds(prevMonthEnd.toISOString(), monthBounds));
  });

  t.test(S, 'daysSince, formatShortDayBR, isDateOverdue e atalhos na virada de mês e ano', () => {
    const may2 = new Date(2026, 4, 2, 10, 0, 0);
    t.assertEqual(daysSince('2026-04-30', may2), 2, 'Virada de abril para maio');

    const jan2 = new Date(2026, 0, 2, 8, 0, 0);
    t.assertEqual(daysSince('2025-12-30', jan2), 3, 'Virada de ano');
    t.assertEqual(daysSince(null, jan2), null);
    t.assertEqual(daysSince('invalid', jan2), null);

    const may15 = new Date(2026, 4, 15, 14, 0, 0);
    t.assertEqual(formatShortDayBR('2026-05-15', may15), 'Hoje');
    t.assertEqual(formatShortDayBR('2026-05-14', may15), 'Ontem');
    t.assertEqual(formatShortDayBR('2026-04-30', may15), '30/04');
    t.assertEqual(formatShortDayBR('', may15), '');
    t.assertEqual(formatShortDayBR('invalido', may15), '');

    t.assertEqual(formatDateBR('2026-05-15'), '15/05/2026');
    t.assertEqual(formatDateBR('2026-02-31'), '');

    t.assertEqual(isDateOverdue('2026-05-14', may15), true);
    t.assertEqual(isDateOverdue('2026-05-15', may15), false);
    t.assertEqual(isDateOverdue('2026-05-16', may15), false);
    t.assertEqual(isDateOverdue(null, may15), false);

    t.assertEqual(addDaysToLocalKey(7, may15), '2026-05-22');
    t.assertEqual(getNextWeekdayDate(5, may15), '2026-05-22', 'Sexta após sexta avança 7 dias');
    t.assertEqual(getNextDayOfMonthKey(5, may15), '2026-06-05');
  });

  t.test(S, 'Segurança HTML/ID/Cor, normalização, WhatsApp e SHA-256 síncrono/assíncrono', async () => {
    t.assertEqual(normalizeText('  Maria   José '), 'maria jose');
    t.assertEqual(normalizeText('MÁRIA'), 'maria');

    t.assertEqual(
      escapeHtml('<img src=x onerror="alert(\'xss\')">&'),
      '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;'
    );

    t.assertEqual(isValidHexColor('#2563EB'), true);
    t.assertEqual(isValidHexColor('#abcdef'), true);
    t.assertEqual(isValidHexColor('#FFF'), false);
    t.assertEqual(isValidHexColor('red;background:url(x)'), false);
    t.assertEqual(isValidHexColor('2563EB'), false);

    t.assertEqual(isSafeEntityId('abc_123-XYZ'), true);
    t.assertEqual(isSafeEntityId('legacy_99'), true);
    t.assertEqual(isSafeEntityId('id<script>'), false);
    t.assertEqual(isSafeEntityId(''), false);
    t.assertEqual(isSafeEntityId('a'.repeat(81)), false);

    t.assertEqual(sanitizePhoneForWhatsApp('(011) 99999-8888'), '5511999998888');
    t.assertEqual(sanitizePhoneForWhatsApp('12345'), '');
    t.assertEqual(sanitizePhoneForWhatsApp('5511999998888'), '5511999998888');
    t.assertEqual(sanitizePhoneForWhatsApp('(11) 3333-4444'), '551133334444');

    const h1 = sha256Hex('sacole-teste');
    const h2 = sha256Hex('sacole-teste');
    const h3 = sha256Hex('sacole-testf');
    const hAsync = await sha256HexAsync('sacole-teste');
    t.assertEqual(h1, h2);
    t.assertEqual(hAsync, h1);
    t.assert(h1.length === 64);
    t.assert(h1 !== h3);
    t.assertEqual(
      await sha256HexAsync('abc'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });
}
