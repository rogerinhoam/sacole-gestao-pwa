// @ts-check
/**
 * Ícones SVG e ilustrações vetoriais embutidas para funcionamento 100% offline,
 * nitidez instantânea no Android e compatibilidade com Modo Claro e Modo Escuro.
 */

/**
 * Gera um ícone SVG inline monocromático alinhado ao sistema visual.
 * @param {string} pathContent
 * @param {number} [size]
 * @returns {string}
 */
function svg(pathContent, size = 22) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pathContent}</svg>`;
}

/**
 * Envolve elementos vetoriais em um container SVG responsivo para estados vazios e destaques.
 * @param {string} content
 * @param {number} [width]
 * @param {number} [height]
 * @returns {string}
 */
function illustrationSvg(content, width = 136, height = 109) {
  return `<svg width="${width}" height="${height}" viewBox="0 0 160 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${content}</svg>`;
}

/**
 * Dicionário oficial de ícones da interface (V1 + V2.0).
 * @readonly
 */
export const ICONS = {
  // 22 ícones originais preservados
  sell: svg('<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>', 24),
  stock: svg('<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>', 24),
  debt: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/><line x1="6" y1="15" x2="10" y2="15"/>', 24),
  summary: svg('<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>', 24),
  plus: svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>', 20),
  minus: svg('<line x1="5" y1="12" x2="19" y2="12"/>', 20),
  close: svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>', 20),
  search: svg('<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>', 18),
  check: svg('<polyline points="20 6 9 17 4 12"/>', 20),
  alert: svg('<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>', 20),
  edit: svg('<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>', 18),
  trash: svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>', 18),
  undo: svg('<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>', 18),
  cash: svg('<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>', 20),
  pix: svg('<path d="M12 2L2 12l10 10 10-10L12 2z"/><path d="M8.5 9.5l7 5m0-5l-7 5"/>', 20),
  whatsapp: svg('<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>', 18),
  download: svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>', 18),
  upload: svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>', 18),
  copy: svg('<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 18),
  install: svg('<rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>', 18),
  chevronRight: svg('<polyline points="9 18 15 12 9 6"/>', 18),
  history: svg('<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>', 18),

  // 19 novos ícones V2.0
  pixKey: svg('<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L19 4"/><path d="M16 7l3 3"/><path d="M18.5 4.5l2.5 2.5"/>', 18),
  share: svg('<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>', 18),
  menuCard: svg('<rect x="4" y="3" width="16" height="18" rx="2"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="12" y2="16"/>', 18),
  tag: svg('<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>', 18),
  combo: svg('<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5" rx="1"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>', 18),
  wallet: svg('<path d="M20 7H5a2 2 0 0 1 0-4h13"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/><path d="M21 12h-4a2 2 0 0 0 0 4h4v-4z"/>', 20),
  calendar: svg('<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>', 18),
  cooler: svg('<rect x="3" y="9" width="18" height="12" rx="2"/><path d="M7 9V6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v3"/><line x1="3" y1="13" x2="21" y2="13"/><path d="M12 15.5v3"/><path d="M10.5 17h3"/>', 18),
  expense: svg('<circle cx="9.5" cy="13.5" r="6.5"/><line x1="7" y1="13.5" x2="12" y2="13.5"/><path d="M16 8l5-5"/><polyline points="16 3 21 3 21 8"/>', 18),
  receipt: svg('<path d="M5 3v18l3.5-2 3.5 2 3.5-2 3.5 2V3l-3.5 2L12 3 8.5 5 5 3z"/><line x1="9" y1="9" x2="15" y2="9"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="17" x2="12" y2="17"/>', 18),
  sparkle: svg('<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 17l.7 1.8L21.5 19.5l-1.8.7L19 22l-.7-1.8-1.8-.7 1.8-.7L19 17z"/>', 18),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', 18),
  chevronDown: svg('<polyline points="6 9 12 15 18 9"/>', 18),
  arrowBack: svg('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>', 20),
  checkCircle: svg('<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>', 20),
  info: svg('<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>', 18),
  bell: svg('<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>', 18),
  percent: svg('<line x1="19" y1="5" x2="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>', 18),
  layers: svg('<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>', 18),
};

/**
 * Ilustrações vetoriais leves e acolhedoras para estados vazios e recursos V2.0.
 * Projetadas com CSS custom properties do tema para nitidez em Modo Claro e Modo Escuro.
 * @readonly
 */
export const ILLUSTRATIONS = {
  /** Freezer artesanal limpo com sacolés coloridos */
  emptyFreezer: illustrationSvg(`
    <ellipse cx="80" cy="108" rx="58" ry="11" fill="var(--bg-subtle)"/>
    <circle cx="80" cy="62" r="46" fill="var(--primary-soft)"/>
    <path d="M29 36l2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5z" fill="#60A5FA"/>
    <path d="M130 28l1.6 3.8 3.8 1.6-3.8 1.6-1.6 3.8-1.6-3.8-3.8-1.6 3.8-1.6 1.6-3.8z" fill="#34D399"/>
    <g transform="translate(55 46) rotate(-14)">
      <polygon points="-5,-20 5,-20 2,-14 -2,-14" fill="#FCE7F3"/>
      <rect x="-8" y="-12" width="16" height="32" rx="7" fill="#FFFFFF" stroke="var(--border-strong)" stroke-width="1.6"/>
      <rect x="-6" y="-5" width="12" height="22" rx="5" fill="#F43F5E"/>
      <rect x="-4" y="-8" width="2.2" height="20" rx="1.1" fill="#FFFFFF" fill-opacity="0.48"/>
      <rect x="-4" y="-14" width="8" height="3.5" rx="1.7" fill="#FBBF24"/>
    </g>
    <g transform="translate(80 42)">
      <polygon points="-5,-22 5,-22 2,-15 -2,-15" fill="#D1FAE5"/>
      <rect x="-8.5" y="-13" width="17" height="34" rx="7.5" fill="#FFFFFF" stroke="var(--border-strong)" stroke-width="1.6"/>
      <rect x="-6.5" y="-6" width="13" height="24" rx="5.5" fill="#34D399"/>
      <rect x="-4.5" y="-9" width="2.2" height="22" rx="1.1" fill="#FFFFFF" fill-opacity="0.48"/>
      <rect x="-4.2" y="-15" width="8.4" height="3.6" rx="1.8" fill="#1D4ED8"/>
    </g>
    <g transform="translate(105 46) rotate(14)">
      <polygon points="-5,-20 5,-20 2,-14 -2,-14" fill="#FEF3C7"/>
      <rect x="-8" y="-12" width="16" height="32" rx="7" fill="#FFFFFF" stroke="var(--border-strong)" stroke-width="1.6"/>
      <rect x="-6" y="-5" width="12" height="22" rx="5" fill="#FBBF24"/>
      <rect x="-4" y="-8" width="2.2" height="20" rx="1.1" fill="#FFFFFF" fill-opacity="0.5"/>
      <rect x="-4" y="-14" width="8" height="3.5" rx="1.7" fill="#F43F5E"/>
    </g>
    <rect x="38" y="58" width="84" height="46" rx="9" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2.4"/>
    <rect x="35" y="54" width="90" height="10" rx="5" fill="var(--bg-elevated)" stroke="var(--border-strong)" stroke-width="2.4"/>
    <rect x="66" y="70" width="28" height="5" rx="2.5" fill="var(--border-strong)"/>
    <path d="M52 84h10M57 79v10M53.5 80.5l7 7M60.5 80.5l-7 7" stroke="#60A5FA" stroke-width="1.8" stroke-linecap="round"/>
    <rect x="48" y="104" width="10" height="5" rx="2.5" fill="var(--border-strong)"/>
    <rect x="102" y="104" width="10" height="5" rx="2.5" fill="var(--border-strong)"/>
  `),

  /** Carteira e selo comemorativo suave para tudo quitado */
  allPaid: illustrationSvg(`
    <ellipse cx="80" cy="108" rx="56" ry="10" fill="var(--bg-subtle)"/>
    <circle cx="80" cy="60" r="45" fill="var(--success-soft)"/>
    <circle cx="34" cy="40" r="3.5" fill="#FBBF24"/>
    <circle cx="128" cy="36" r="4" fill="#34D399"/>
    <path d="M30 78l1.8 4 4 1.8-4 1.8-1.8 4-1.8-4-4-1.8 4-1.8 1.8-4z" fill="#60A5FA"/>
    <g transform="translate(64 40) rotate(-10)">
      <rect x="-18" y="-14" width="38" height="24" rx="4" fill="#34D399" stroke="#15803D" stroke-width="2"/>
      <circle cx="1" cy="-2" r="5" fill="#DCFCE7"/>
    </g>
    <circle cx="102" cy="36" r="10" fill="#FBBF24" stroke="#B45309" stroke-width="2"/>
    <circle cx="102" cy="36" r="5.5" fill="#FEF3C7"/>
    <rect x="38" y="46" width="76" height="54" rx="12" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2.4"/>
    <path d="M38 58c0-6.6 5.4-12 12-12h52c6.6 0 12 5.4 12 12v6H38v-6z" fill="var(--bg-subtle)"/>
    <rect x="88" y="67" width="30" height="16" rx="8" fill="var(--bg-elevated)" stroke="var(--border-strong)" stroke-width="2.2"/>
    <circle cx="97" cy="75" r="3.2" fill="var(--primary)"/>
    <circle cx="112" cy="86" r="18" fill="#16A34A" stroke="var(--bg-surface)" stroke-width="3"/>
    <path d="M104 86.5l5.2 5.2 10.8-11" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  `),

  /** Bloquinho e relógio minimalista para histórico vazio */
  emptyHistory: illustrationSvg(`
    <ellipse cx="80" cy="108" rx="54" ry="10" fill="var(--bg-subtle)"/>
    <circle cx="80" cy="60" r="45" fill="var(--primary-soft)"/>
    <rect x="44" y="24" width="66" height="80" rx="10" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2.4"/>
    <rect x="61" y="18" width="32" height="11" rx="5.5" fill="var(--bg-subtle)" stroke="var(--border-strong)" stroke-width="2"/>
    <line x1="57" y1="44" x2="97" y2="44" stroke="var(--primary)" stroke-width="3" stroke-linecap="round" stroke-opacity="0.45"/>
    <line x1="57" y1="57" x2="92" y2="57" stroke="var(--border-strong)" stroke-width="3" stroke-linecap="round"/>
    <line x1="57" y1="70" x2="84" y2="70" stroke="var(--border-strong)" stroke-width="3" stroke-linecap="round"/>
    <line x1="57" y1="83" x2="76" y2="83" stroke="var(--border-subtle)" stroke-width="3" stroke-linecap="round"/>
    <circle cx="108" cy="84" r="20" fill="var(--bg-elevated)" stroke="var(--primary)" stroke-width="2.6"/>
    <circle cx="108" cy="84" r="14" fill="var(--primary-soft)"/>
    <path d="M108 75v9l6 3.5" stroke="var(--primary-text)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M33 44l1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5 1.5-3.5z" fill="#60A5FA"/>
  `),

  /** Escudo de proteção e celular seguro para backup */
  backupShield: illustrationSvg(`
    <ellipse cx="80" cy="109" rx="56" ry="10" fill="var(--bg-subtle)"/>
    <circle cx="80" cy="60" r="46" fill="var(--primary-soft)"/>
    <rect x="44" y="22" width="54" height="86" rx="10" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2.4"/>
    <rect x="51" y="32" width="40" height="62" rx="4" fill="var(--bg-subtle)"/>
    <line x1="65" y1="27" x2="77" y2="27" stroke="var(--border-strong)" stroke-width="2.4" stroke-linecap="round"/>
    <circle cx="71" cy="101" r="2.6" fill="var(--border-strong)"/>
    <rect x="57" y="42" width="28" height="6" rx="3" fill="#60A5FA" fill-opacity="0.55"/>
    <rect x="57" y="54" width="22" height="6" rx="3" fill="#34D399" fill-opacity="0.65"/>
    <rect x="57" y="66" width="26" height="6" rx="3" fill="var(--border-strong)"/>
    <path d="M106 44l22 8v18c0 15.5-9.5 27.5-22 33-12.5-5.5-22-17.5-22-33V52l22-8z" fill="#1D4ED8" stroke="var(--bg-surface)" stroke-width="3" stroke-linejoin="round"/>
    <path d="M106 50l16 5.8v14.2c0 11.6-6.8 20.8-16 25.4V50z" fill="#2563EB"/>
    <path d="M97 73.5l5.8 5.8 11.4-12" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M126 28l1.6 3.6 3.6 1.6-3.6 1.6-1.6 3.6-1.6-3.6-3.6-1.6 3.6-1.6 1.6-3.6z" fill="#34D399"/>
  `),

  /** Bolsa térmica e isopor estilizada com sacolés gelados */
  coolerBag: illustrationSvg(`
    <ellipse cx="80" cy="109" rx="58" ry="10" fill="var(--bg-subtle)"/>
    <circle cx="80" cy="60" r="46" fill="var(--primary-soft)"/>
    <path d="M52 54c0-18 12.5-30 28-30s28 12 28 30" stroke="var(--border-strong)" stroke-width="4.5" stroke-linecap="round"/>
    <g transform="translate(65 44) rotate(-14)">
      <rect x="-7.5" y="-12" width="15" height="28" rx="6.5" fill="#FFFFFF" stroke="var(--border-strong)" stroke-width="1.6"/>
      <rect x="-5.5" y="-5" width="11" height="19" rx="4.5" fill="#F43F5E"/>
      <rect x="-3.5" y="-14" width="7" height="3.2" rx="1.6" fill="#FBBF24"/>
    </g>
    <g transform="translate(95 44) rotate(14)">
      <rect x="-7.5" y="-12" width="15" height="28" rx="6.5" fill="#FFFFFF" stroke="var(--border-strong)" stroke-width="1.6"/>
      <rect x="-5.5" y="-5" width="11" height="19" rx="4.5" fill="#34D399"/>
      <rect x="-3.5" y="-14" width="7" height="3.2" rx="1.6" fill="#1D4ED8"/>
    </g>
    <rect x="38" y="54" width="84" height="50" rx="12" fill="#2563EB" stroke="var(--border-strong)" stroke-width="2.2"/>
    <rect x="34" y="48" width="92" height="14" rx="7" fill="var(--bg-surface)" stroke="var(--border-strong)" stroke-width="2.2"/>
    <rect x="52" y="70" width="56" height="24" rx="7" fill="#1E40AF"/>
    <path d="M80 75v14M74 78.5l12 7M86 78.5l-12 7" stroke="#DBEAFE" stroke-width="2.1" stroke-linecap="round"/>
    <path d="M28 34l1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5 1.5-3.5z" fill="#60A5FA"/>
  `),

  /** Sacolés festivos para encomendas e eventos */
  partyOrder: illustrationSvg(`
    <ellipse cx="80" cy="109" rx="56" ry="10" fill="var(--bg-subtle)"/>
    <circle cx="80" cy="60" r="46" fill="var(--warning-soft)"/>
    <circle cx="32" cy="40" r="4" fill="#F43F5E"/>
    <circle cx="128" cy="44" r="3.5" fill="#34D399"/>
    <circle cx="122" cy="86" r="3" fill="#60A5FA"/>
    <path d="M40 24l1.8 4 4 1.8-4 1.8-1.8 4-1.8-4-4-1.8 4-1.8 1.8-4z" fill="#FBBF24"/>
    <path d="M118 22l1.6 3.5 3.5 1.6-3.5 1.6-1.6 3.5-1.6-3.5-3.5-1.6 3.5-1.6 1.6-3.5z" fill="#F43F5E"/>
    <g transform="translate(56 62) rotate(-18)">
      <polygon points="-5,-30 5,-30 2,-23 -2,-23" fill="#FCE7F3"/>
      <rect x="-9" y="-21" width="18" height="46" rx="8" fill="#FFFFFF" stroke="var(--border-strong)" stroke-width="1.8"/>
      <rect x="-6.8" y="-12" width="13.6" height="34" rx="6" fill="#F43F5E"/>
      <rect x="-4.5" y="-15" width="2.4" height="32" rx="1.2" fill="#FFFFFF" fill-opacity="0.45"/>
      <rect x="-4.5" y="-23.5" width="9" height="4" rx="2" fill="#FBBF24"/>
    </g>
    <g transform="translate(104 62) rotate(18)">
      <polygon points="-5,-30 5,-30 2,-23 -2,-23" fill="#FEF3C7"/>
      <rect x="-9" y="-21" width="18" height="46" rx="8" fill="#FFFFFF" stroke="var(--border-strong)" stroke-width="1.8"/>
      <rect x="-6.8" y="-12" width="13.6" height="34" rx="6" fill="#FBBF24"/>
      <rect x="-4.5" y="-15" width="2.4" height="32" rx="1.2" fill="#FFFFFF" fill-opacity="0.5"/>
      <rect x="-4.5" y="-23.5" width="9" height="4" rx="2" fill="#2563EB"/>
    </g>
    <g transform="translate(80 58)">
      <polygon points="-5.5,-32 5.5,-32 2.2,-24 -2.2,-24" fill="#D1FAE5"/>
      <rect x="-10" y="-22" width="20" height="50" rx="9" fill="#FFFFFF" stroke="var(--border-strong)" stroke-width="1.8"/>
      <rect x="-7.5" y="-12" width="15" height="37" rx="6.5" fill="#34D399"/>
      <rect x="-5" y="-16" width="2.6" height="35" rx="1.3" fill="#FFFFFF" fill-opacity="0.48"/>
      <rect x="-5" y="-24.5" width="10" height="4.2" rx="2.1" fill="#F43F5E"/>
    </g>
    <path d="M62 84c6 4 12 4 18 0 6 4 12 4 18 0" stroke="#3B82F6" stroke-width="4.5" stroke-linecap="round"/>
    <circle cx="80" cy="85" r="5.2" fill="#FBBF24" stroke="#1E40AF" stroke-width="2"/>
  `),
};
