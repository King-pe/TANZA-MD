const axios = require('axios');

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';

const COUNTRY_LEAGUES = [
  { key: 'england', flag: '🏴󠁧󠁢󠁥󠁮󠁧󠁿', label: 'England (Premier League)', slug: 'eng.1', aliases: ['eng', 'uk', 'epl', 'premier', 'uingereza', 'wingereza'] },
  { key: 'spain', flag: '🇪🇸', label: 'Spain (La Liga)', slug: 'esp.1', aliases: ['esp', 'laliga', 'hispania', 'spain'] },
  { key: 'italy', flag: '🇮🇹', label: 'Italy (Serie A)', slug: 'ita.1', aliases: ['ita', 'seriea', 'italia'] },
  { key: 'germany', flag: '🇩🇪', label: 'Germany (Bundesliga)', slug: 'ger.1', aliases: ['ger', 'bundesliga', 'ujerumani'] },
  { key: 'france', flag: '🇫🇷', label: 'France (Ligue 1)', slug: 'fra.1', aliases: ['fra', 'ligue1', 'ufaransa'] },
  { key: 'portugal', flag: '🇵🇹', label: 'Portugal (Primeira Liga)', slug: 'por.1', aliases: ['por', 'ureno', 'primeira'] },
  { key: 'netherlands', flag: '🇳🇱', label: 'Netherlands (Eredivisie)', slug: 'ned.1', aliases: ['ned', 'holland', 'uholanzi', 'eredivisie'] },
  { key: 'turkey', flag: '🇹🇷', label: 'Turkey (Super Lig)', slug: 'tur.1', aliases: ['tur', 'uturuki'] },
  { key: 'scotland', flag: '🏴󠁧󠁢󠁳󠁣󠁴󠁿', label: 'Scotland (Premiership)', slug: 'sco.1', aliases: ['sco', 'uskoti'] },
  { key: 'belgium', flag: '🇧🇪', label: 'Belgium (Pro League)', slug: 'bel.1', aliases: ['bel', 'ubelgiji'] },
  { key: 'tanzania', flag: '🇹🇿', label: 'Tanzania (CAF Clubs & Taifa Stars)', slug: 'caf-tz', aliases: ['tz', 'tza', 'simba', 'yanga', 'azam', 'taifa'] },
  { key: 'kenya', flag: '🇰🇪', label: 'Kenya (Premier League)', slug: 'ken.1', aliases: ['ken', 'fkf', 'gor'] },
  { key: 'uganda', flag: '🇺🇬', label: 'Uganda (Premier League)', slug: 'uga.1', aliases: ['uga', 'upl', 'vipers'] },
  { key: 'nigeria', flag: '🇳🇬', label: 'Nigeria (NPFL)', slug: 'nga.1', aliases: ['nga', 'ngr', 'npfl', 'naija'] },
  { key: 'ghana', flag: '🇬🇭', label: 'Ghana (Premier League)', slug: 'gha.1', aliases: ['gha', 'gpl'] },
  { key: 'southafrica', flag: '🇿🇦', label: 'South Africa (PSL)', slug: 'rsa.1', aliases: ['rsa', 'sa', 'zaf', 'psl', 'afrikakusini'] },
  { key: 'saudi', flag: '🇸🇦', label: 'Saudi Arabia (Pro League)', slug: 'ksa.1', aliases: ['ksa', 'saudiarabia', 'spl', 'saudia'] },
  { key: 'usa', flag: '🇺🇸', label: 'USA (MLS)', slug: 'usa.1', aliases: ['us', 'mls', 'marekani'] },
  { key: 'brazil', flag: '🇧🇷', label: 'Brazil (Serie A)', slug: 'bra.1', aliases: ['bra', 'brazili'] },
  { key: 'argentina', flag: '🇦🇷', label: 'Argentina (Liga Profesional)', slug: 'arg.1', aliases: ['arg', 'ajentina'] },
  { key: 'mexico', flag: '🇲🇽', label: 'Mexico (Liga MX)', slug: 'mex.1', aliases: ['mex', 'meksiko'] },
  { key: 'japan', flag: '🇯🇵', label: 'Japan (J.League)', slug: 'jpn.1', aliases: ['jpn', 'japani'] },
  { key: 'ucl', flag: '🏆', label: 'UEFA Champions League', slug: 'uefa.champions', aliases: ['champions', 'cl', 'uefa'] },
  { key: 'europa', flag: '🥈', label: 'UEFA Europa League', slug: 'uefa.europa', aliases: ['uel', 'europaleague'] },
  { key: 'caf', flag: '🌍', label: 'CAF Champions League', slug: 'caf.champions', aliases: ['ccl', 'afrika', 'africa'] },
  { key: 'confed', flag: '🌍', label: 'CAF Confederation Cup', slug: 'caf.confed', aliases: ['confederation'] },
  { key: 'afcon', flag: '🏆', label: 'AFCON (Africa Cup)', slug: 'caf.nations', aliases: ['afcon', 'nations'] },
  { key: 'world', flag: '🌐', label: 'FIFA World Cup', slug: 'fifa.world', aliases: ['wc', 'worldcup', 'dunia', 'fifa'] },
  { key: 'all', flag: '⚽', label: 'All Live Matches', slug: 'all', aliases: ['zote', 'live', 'top'] },
];

const TANZANIA_TEAM_RE = /\b(simba|young africans|yanga|azam|singida|tanzania|taifa stars|jkt|coastal union|namungo|kmc|dodoma)\b/i;

function normalizeKey(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function resolveCountryLeague(rawInput) {
  const norm = normalizeKey(rawInput);
  if (!norm) return null;
  for (const item of COUNTRY_LEAGUES) {
    if (normalizeKey(item.key) === norm) return item;
    if (normalizeKey(item.slug) === norm) return item;
    if (item.aliases.some((a) => normalizeKey(a) === norm)) return item;
  }
  // Partial match fallback (e.g. "engl" -> england)
  for (const item of COUNTRY_LEAGUES) {
    if (item.key.startsWith(norm) || item.label.toLowerCase().includes(norm)) return item;
  }
  return null;
}

function formatEatTime(isoDate) {
  if (!isoDate) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Dar_es_Salaam',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(isoDate)) + ' EAT';
  } catch {
    return '';
  }
}

function formatMatchLine(event) {
  const comp = event?.competitions?.[0];
  const competitors = comp?.competitors || [];
  const home = competitors.find((c) => c.homeAway === 'home') || competitors[0];
  const away = competitors.find((c) => c.homeAway === 'away') || competitors[1];
  if (!home || !away) return null;

  const homeName = home.team?.shortDisplayName || home.team?.displayName || 'Home';
  const awayName = away.team?.shortDisplayName || away.team?.displayName || 'Away';
  const homeScore = home.score ?? '0';
  const awayScore = away.score ?? '0';

  const statusObj = event?.status || comp?.status || {};
  const state = statusObj?.type?.state || 'pre';
  const detail = statusObj?.type?.shortDetail || statusObj?.type?.detail || '';

  if (state === 'in') {
    return `🟢 *${homeName}* ${homeScore} - ${awayScore} *${awayName}*\n   _LIVE · ${detail}_`;
  }
  if (state === 'post') {
    return `✅ *${homeName}* ${homeScore} - ${awayScore} *${awayName}*\n   _${detail || 'FT'}_`;
  }
  const timeStr = formatEatTime(event.date);
  return `🕒 *${homeName}* vs *${awayName}*\n   _${timeStr || detail || 'Scheduled'}_`;
}

function buildCountryMenuText(prefix = '.') {
  const lines = [
    `╭───────────────────────────╮`,
    `│  ⚽ *MATOKEO YA MPIRA LIVE*`,
    `╰───────────────────────────╯`,
    `Chagua nchi au ligi kwa kuandika:`,
    `*${prefix}mpira <nchi>*`,
    ``,
    `🌍 *Afrika & Tanzania:*`,
    `• ${prefix}mpira tanzania 🇹🇿`,
    `• ${prefix}mpira kenya 🇰🇪`,
    `• ${prefix}mpira uganda 🇺🇬`,
    `• ${prefix}mpira nigeria 🇳🇬`,
    `• ${prefix}mpira ghana 🇬🇭`,
    `• ${prefix}mpira southafrica 🇿🇦`,
    `• ${prefix}mpira caf / confed / afcon`,
    ``,
    `🇪🇺 *Ulaya:*`,
    `• ${prefix}mpira england 🏴󠁧󠁢󠁥󠁮󠁧󠁿`,
    `• ${prefix}mpira spain 🇪🇸`,
    `• ${prefix}mpira italy 🇮🇹`,
    `• ${prefix}mpira germany 🇩🇪`,
    `• ${prefix}mpira france 🇫🇷`,
    `• ${prefix}mpira portugal 🇵🇹`,
    `• ${prefix}mpira netherlands 🇳🇱`,
    `• ${prefix}mpira ucl / europa`,
    ``,
    `🌎 *Nyingine:*`,
    `• ${prefix}mpira saudi / usa / brazil / argentina`,
    `• ${prefix}mpira all _(mechi zote live)_`,
  ];
  return lines.join('\n');
}

async function fetchEspnScoreboard(slug) {
  const url = `${ESPN_BASE}/${slug}/scoreboard`;
  const resp = await axios.get(url, {
    timeout: 10000,
    headers: { 'User-Agent': 'Tanza-MD/2.0' },
  });
  return Array.isArray(resp.data?.events) ? resp.data.events : [];
}

async function getFootballScores(countryInput, prefix = '.') {
  const clean = String(countryInput || '').trim();
  if (!clean || /^(list|nchi|help|menu)$/i.test(clean)) {
    return buildCountryMenuText(prefix);
  }

  const chosen = resolveCountryLeague(clean);
  if (!chosen) {
    return (
      `⚠️ Nchi/ligi *"${clean}"* haijapatikana.\n\n` +
      buildCountryMenuText(prefix)
    );
  }

  try {
    let events = [];
    let note = '';

    if (chosen.slug === 'caf-tz') {
      const [ccl, conf, nations] = await Promise.allSettled([
        fetchEspnScoreboard('caf.champions'),
        fetchEspnScoreboard('caf.confed'),
        fetchEspnScoreboard('caf.nations'),
      ]);
      const combined = [
        ...(ccl.status === 'fulfilled' ? ccl.value : []),
        ...(conf.status === 'fulfilled' ? conf.value : []),
        ...(nations.status === 'fulfilled' ? nations.value : []),
      ];
      const tzOnly = combined.filter((ev) => TANZANIA_TEAM_RE.test(String(ev.name || ev.shortName || '')));
      if (tzOnly.length > 0) {
        events = tzOnly;
      } else {
        events = combined;
        note = '_Hakuna mechi ya timu za Tanzania iliyoonekana sasa — hizi ni mechi za karibuni za CAF._\n';
      }
    } else {
      events = await fetchEspnScoreboard(chosen.slug);
    }

    if (!events.length) {
      return (
        `${chosen.flag} *${chosen.label}*\n` +
        `Hakuna mechi zilizopo kwenye ratiba ya leo/sasa hivi.\n\n` +
        `Jaribu nchi nyingine kwa *${prefix}mpira list*`
      );
    }

    const lines = [
      `${chosen.flag} *MATOKEO — ${chosen.label.toUpperCase()}*`,
      `───────────────────────────`,
    ];
    if (note) lines.push(note);

    const formatted = events
      .slice(0, 12)
      .map(formatMatchLine)
      .filter(Boolean);

    lines.push(...formatted);
    lines.push(`───────────────────────────`);
    lines.push(`_Badili nchi: *${prefix}mpira list*_`);
    return lines.join('\n');
  } catch (err) {
    return `Imeshindwa kupata matokeo ya *${chosen.label}* sasa hivi (${err.message}). Jaribu tena punde.`;
  }
}

module.exports = {
  COUNTRY_LEAGUES,
  resolveCountryLeague,
  buildCountryMenuText,
  getFootballScores,
};
