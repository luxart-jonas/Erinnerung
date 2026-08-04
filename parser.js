/*
 * parser.js
 * ---------------------------------------------------------------
 * Rein regelbasierter (KEIN KI/LLM) Parser fuer deutsche Termin-
 * und Erinnerungs-Formulierungen. Arbeitet ausschliesslich mit
 * regulaeren Ausdruecken und einfachen Wortlisten ("Textbausteine").
 *
 * Oeffentliche API (window.ReminderParser):
 *   parseInput(text, now) -> {
 *     title: string|null,          // erkannter Termin-/Erinnerungstext
 *     date: Date|null,             // vollstaendig aufgeloester Zeitpunkt (falls Datum+Uhrzeit klar)
 *     hasDate: bool,               // wurde ein Datum erkannt?
 *     hasTime: bool,               // wurde eine Uhrzeit erkannt?
 *     isRelativeInstant: bool,     // "in 2 Minuten" -> Datum+Zeit direkt vollstaendig bekannt
 *     dateOnly: Date|null,         // nur das Datum (Mitternacht) falls kein Uhrzeit-Teil erkannt
 *     debug: {...}                 // Rohtreffer, nur zur Fehlersuche
 *   }
 *
 *   parseWeekday(text) -> {dow, forceNextWeek} | null
 *   parseTimeOfDay(text) -> {hour, minute} | null
 *   parseRelativeOffset(text, now) -> Date | null
 *   parseExplicitDate(text, now) -> Date | null   // Datumsteil, Uhrzeit auf 00:00
 *   combineDateAndTime(dateOnly, time) -> Date
 */
(function (global) {
  'use strict';

  var WEEKDAYS = {
    'montag': 0, 'dienstag': 1, 'mittwoch': 2, 'donnerstag': 3,
    'freitag': 4, 'samstag': 5, 'sonnabend': 5, 'sonntag': 6
  };

  var NUMBER_WORDS = {
    'ein': 1, 'eine': 1, 'einen': 1, 'einer': 1,
    'zwei': 2, 'drei': 3, 'vier': 4, 'fuenf': 5, 'fünf': 5,
    'sechs': 6, 'sieben': 7, 'acht': 8, 'neun': 9, 'zehn': 10,
    'elf': 11, 'zwoelf': 12, 'zwölf': 12, 'dreizehn': 13, 'vierzehn': 14,
    'fuenfzehn': 15, 'fünfzehn': 15, 'zwanzig': 20, 'dreissig': 30, 'dreißig': 30,
    'vierzig': 40, 'fuenfzig': 50, 'fünfzig': 50, 'sechzig': 60
  };

  function normalize(s) {
    return s
      .toLowerCase()
      .replace(/ä/g, 'ä').replace(/ö/g, 'ö').replace(/ü/g, 'ü')
      .trim();
  }

  function wordToNumber(w) {
    if (!w) return null;
    var lw = w.toLowerCase();
    if (/^\d+$/.test(lw)) return parseInt(lw, 10);
    if (NUMBER_WORDS.hasOwnProperty(lw)) return NUMBER_WORDS[lw];
    return null;
  }

  function startOfDay(d) {
    var r = new Date(d.getTime());
    r.setHours(0, 0, 0, 0);
    return r;
  }

  // ---- Wochentag -----------------------------------------------------
  var WEEKDAY_RE = new RegExp(
    '\\b(n(?:ä|ae)chste[nrs]?|kommende[nrs]?|diese[nrs]?|am)?\\s*' +
    '(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag)s?\\b',
    'i'
  );

  function parseWeekday(text) {
    var m = WEEKDAY_RE.exec(text);
    if (!m) return null;
    var modifier = (m[1] || '').toLowerCase();
    var dow = WEEKDAYS[m[2].toLowerCase()];
    return {
      dow: dow,
      forceNextWeek: /^n(ä|ae)chste/.test(modifier),
      raw: m[0],
      index: m.index,
      length: m[0].length
    };
  }

  function nextWeekdayDate(now, targetDow, forceNextWeek) {
    var currentDow = (now.getDay() + 6) % 7; // Montag = 0
    var diff = (targetDow - currentDow + 7) % 7;
    if (diff === 0) diff = 7; // "heute" wird nicht als Wochentagsnennung verwendet
    if (forceNextWeek) diff += 0; // bereits naechstmoegliches Vorkommen -> keine weitere Woche noetig
    var d = startOfDay(now);
    d.setDate(d.getDate() + diff);
    return d;
  }

  // ---- Relative Tage: heute / morgen / uebermorgen --------------------
  var RELATIVE_DAY_RE = /\b(heute|morgen|übermorgen|uebermorgen)\b/i;

  function parseRelativeDay(text, now) {
    var m = RELATIVE_DAY_RE.exec(text);
    if (!m) return null;
    var word = m[1].toLowerCase();
    var offset = 0;
    if (word === 'morgen') offset = 1;
    else if (word === 'übermorgen' || word === 'uebermorgen') offset = 2;
    var d = startOfDay(now);
    d.setDate(d.getDate() + offset);
    return { date: d, raw: m[0], index: m.index, length: m[0].length };
  }

  // ---- Explizites Datum: 15.08. / 15.08.2026 --------------------------
  // Hinweis: das Jahr ist optional, das zweite Trennzeichen (Punkt) ebenfalls,
  // damit sowohl "15.08." als auch "15.08" oder "15.08.2026" erkannt werden.
  // (?!\d) statt \b am Ende, weil nach einem Punkt ohne folgende Ziffer kein
  // Wortgrenzen-Uebergang existiert (Punkt und Leerzeichen sind beides keine
  // Wortzeichen).
  var EXPLICIT_DATE_RE = /\b(\d{1,2})\.(\d{1,2})\.?(\d{2,4})?(?!\d)/;

  function parseExplicitDate(text, now) {
    var m = EXPLICIT_DATE_RE.exec(text);
    if (!m) return null;
    var day = parseInt(m[1], 10);
    var month = parseInt(m[2], 10) - 1;
    var year = m[3] ? parseInt(m[3].length === 2 ? '20' + m[3] : m[3], 10) : now.getFullYear();
    var d = new Date(year, month, day, 0, 0, 0, 0);
    if (!m[3] && d.getTime() < startOfDay(now).getTime()) {
      d.setFullYear(d.getFullYear() + 1); // liegt sonst in der Vergangenheit -> naechstes Jahr
    }
    return { date: d, raw: m[0], index: m.index, length: m[0].length };
  }

  // ---- Uhrzeit: "um 10:00", "10 Uhr", "10 Uhr 30", "halb elf" ----------
  var TIME_COLON_RE = /\b(?:um\s+)?(\d{1,2})[:.](\d{2})\s*(?:uhr)?\b/i;
  var TIME_UHR_RE = /\b(?:um\s+)?(\d{1,2})\s*uhr\s*(\d{1,2})?\b/i;
  var TIME_HALB_RE = /\bhalb\s+(\d{1,2}|eins|zwei|drei|vier|fünf|fuenf|sechs|sieben|acht|neun|zehn|elf|zwölf|zwoelf)\b/i;
  var TIME_VIERTEL_RE = /\bviertel\s+(vor|nach)\s+(\d{1,2}|eins|zwei|drei|vier|fünf|fuenf|sechs|sieben|acht|neun|zehn|elf|zwölf|zwoelf)\b/i;

  var HOUR_WORD_TO_NUM = {
    'eins': 1, 'zwei': 2, 'drei': 3, 'vier': 4, 'fünf': 5, 'fuenf': 5,
    'sechs': 6, 'sieben': 7, 'acht': 8, 'neun': 9, 'zehn': 10, 'elf': 11,
    'zwölf': 12, 'zwoelf': 12
  };

  function hourWordToNumber(w) {
    if (/^\d+$/.test(w)) return parseInt(w, 10);
    return HOUR_WORD_TO_NUM[w.toLowerCase()] || null;
  }

  function parseTimeOfDay(text) {
    var m;
    if ((m = TIME_COLON_RE.exec(text))) {
      return {
        hour: parseInt(m[1], 10), minute: parseInt(m[2], 10),
        raw: m[0], index: m.index, length: m[0].length
      };
    }
    if ((m = TIME_HALB_RE.exec(text))) {
      var h = hourWordToNumber(m[1]);
      if (h !== null) {
        return {
          hour: (h - 1 + 24) % 24, minute: 30,
          raw: m[0], index: m.index, length: m[0].length
        };
      }
    }
    if ((m = TIME_VIERTEL_RE.exec(text))) {
      var hh = hourWordToNumber(m[2]);
      if (hh !== null) {
        if (m[1].toLowerCase() === 'vor') {
          return { hour: (hh - 1 + 24) % 24, minute: 45, raw: m[0], index: m.index, length: m[0].length };
        } else {
          return { hour: hh, minute: 15, raw: m[0], index: m.index, length: m[0].length };
        }
      }
    }
    if ((m = TIME_UHR_RE.exec(text))) {
      return {
        hour: parseInt(m[1], 10), minute: m[2] ? parseInt(m[2], 10) : 0,
        raw: m[0], index: m.index, length: m[0].length
      };
    }
    return null;
  }

  // ---- Relative Offsets: "in 2 Minuten/Stunden/Tagen/Wochen" -----------
  var RELATIVE_OFFSET_RE = /\bin\s+(\d+|[a-zäöüß]+)\s+(minuten?|stunden?|tagen?|tag|wochen?)\b/i;

  function parseRelativeOffset(text, now) {
    var m = RELATIVE_OFFSET_RE.exec(text);
    if (!m) return null;
    var amount = wordToNumber(m[1]);
    if (amount === null) return null;
    var unit = m[2].toLowerCase();
    var ms = 0;
    var isTimeUnit = false;
    if (unit.indexOf('minute') === 0) { ms = amount * 60 * 1000; isTimeUnit = true; }
    else if (unit.indexOf('stunde') === 0) { ms = amount * 60 * 60 * 1000; isTimeUnit = true; }
    else if (unit.indexOf('tag') === 0) { ms = amount * 24 * 60 * 60 * 1000; }
    else if (unit.indexOf('woche') === 0) { ms = amount * 7 * 24 * 60 * 60 * 1000; }
    var date = new Date(now.getTime() + ms);
    return {
      date: date, isTimeUnit: isTimeUnit, raw: m[0], index: m.index, length: m[0].length
    };
  }

  function maskSpan(text, span) {
    if (!span) return text;
    return text.slice(0, span.index) + ' '.repeat(span.length) + text.slice(span.index + span.length);
  }

  function combineDateAndTime(dateOnly, time) {
    var d = new Date(dateOnly.getTime());
    d.setHours(time.hour, time.minute, 0, 0);
    return d;
  }

  // ---- Titel-Extraktion ------------------------------------------------
  var FILLER_PATTERNS = [
    /^\s*(bitte\s+)?erinnere\s+mich\s*(daran)?\s*,?\s*/i,
    // "das" ist ein haeufiger Diktier-/Tippfehler fuer "dass"
    /^\s*das{1,2}\s+ich\s+/i,
    /^\s*das{1,2}\s+/i,
    /\bich\s+habe\b/i,
    // Dangling "am"/"habe"/"hat" am Ende, wenn davor ein erkanntes Datum
    // oder eine Uhrzeit entfernt wurde (z.B. "... Geburtstag hat am [23.12.]")
    /\s+am\s*$/i,
    /\bhabe\b\s*\.?\s*$/i,
    /\bhat\b\s*\.?\s*$/i,
    /^\s*an\s+/i,
    /^\s*,\s*/,
    /^\s*(einen|eine|ein)\s+/i
  ];

  function extractTitle(originalText, removedSpans) {
    // Entferne alle erkannten Datum/Zeit-Textstuecke (nach Position, rueckwaerts)
    var spans = removedSpans.slice().sort(function (a, b) { return b.index - a.index; });
    var chars = originalText.split('');
    spans.forEach(function (s) {
      for (var i = s.index; i < s.index + s.length; i++) chars[i] = '';
    });
    var t = chars.join('');

    FILLER_PATTERNS.forEach(function (re) {
      t = t.replace(re, ' ');
    });

    t = t
      .replace(/\bdass\b/gi, ' ')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s,.:;]+|[\s,.:;]+$/g, '')
      .trim();

    if (!t) return null;
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  function parseInput(text, now) {
    now = now || new Date();
    var removedSpans = [];
    var result = {
      title: null,
      date: null,
      hasDate: false,
      hasTime: false,
      isRelativeInstant: false,
      dateOnly: null,
      debug: {}
    };

    // 1) Relativer Sofort-Offset ("in 2 Minuten") hat Vorrang, da er
    //    Datum UND Uhrzeit gleichzeitig festlegt.
    var relOffset = parseRelativeOffset(text, now);
    if (relOffset && relOffset.isTimeUnit) {
      result.date = relOffset.date;
      result.hasDate = true;
      result.hasTime = true;
      result.isRelativeInstant = true;
      removedSpans.push(relOffset);
      result.debug.relOffset = relOffset;
      result.title = extractTitle(text, removedSpans);
      return result;
    }

    // 2) Datum bestimmen: explizit > Wochentag > relativer Tag > Tages-Offset
    var explicitDate = parseExplicitDate(text, now);
    var weekday = !explicitDate ? parseWeekday(text) : null;
    var relDay = (!explicitDate && !weekday) ? parseRelativeDay(text, now) : null;
    var dayOffset = (!explicitDate && !weekday && !relDay && relOffset) ? relOffset : null;

    var dateOnly = null;
    var dateSpan = null;
    if (explicitDate) {
      dateOnly = explicitDate.date;
      dateSpan = explicitDate;
      removedSpans.push(explicitDate);
      result.debug.explicitDate = explicitDate;
    } else if (weekday) {
      dateOnly = nextWeekdayDate(now, weekday.dow, weekday.forceNextWeek);
      dateSpan = weekday;
      removedSpans.push(weekday);
      result.debug.weekday = weekday;
    } else if (relDay) {
      dateOnly = relDay.date;
      dateSpan = relDay;
      removedSpans.push(relDay);
      result.debug.relDay = relDay;
    } else if (dayOffset) {
      dateOnly = startOfDay(dayOffset.date);
      dateSpan = dayOffset;
      removedSpans.push(dayOffset);
      result.debug.dayOffset = dayOffset;
    }

    if (dateOnly) {
      result.hasDate = true;
      result.dateOnly = dateOnly;
    }

    // 3) Uhrzeit bestimmen (auf Text OHNE das bereits erkannte Datum, damit
    //    z.B. "15.08." nicht faelschlich als Uhrzeit "15:08" gelesen wird)
    var timeSearchText = dateSpan ? maskSpan(text, dateSpan) : text;
    var time = parseTimeOfDay(timeSearchText);
    if (time) {
      removedSpans.push(time);
      result.debug.time = time;
      result.hasTime = true;
    }

    if (dateOnly && time) {
      result.date = combineDateAndTime(dateOnly, time);
    } else if (dateOnly && dayOffset && !time) {
      // "in 3 Tagen" ohne Uhrzeit -> Datum bekannt, Uhrzeit fehlt noch
      result.date = null;
    }

    result.title = extractTitle(text, removedSpans);
    return result;
  }

  global.ReminderParser = {
    parseInput: parseInput,
    parseWeekday: parseWeekday,
    parseTimeOfDay: parseTimeOfDay,
    parseRelativeOffset: parseRelativeOffset,
    parseRelativeDay: parseRelativeDay,
    parseExplicitDate: parseExplicitDate,
    combineDateAndTime: combineDateAndTime,
    nextWeekdayDate: nextWeekdayDate,
    _internal: { wordToNumber: wordToNumber, extractTitle: extractTitle }
  };
})(typeof window !== 'undefined' ? window : this);
