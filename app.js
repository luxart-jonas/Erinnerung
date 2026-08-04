/*
 * app.js
 * ---------------------------------------------------------------
 * Gesamte App-Logik: lokale Speicherung, Chat-Zustandsautomat
 * (Textbaustein-basiert, KEINE KI), Kalenderansicht mit manueller
 * Bearbeitung, Benachrichtigungen, Spracheingabe.
 * Alles laeuft ausschliesslich im Browser des Nutzers.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'erinnerungen_v1';
  var WEEKDAY_NAMES = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
  var MONTH_NAMES = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

  // ---------------------------------------------------------------
  // Supabase-Anbindung (nur fuer echte Push-Zustellung bei
  // geschlossener App/Browser - siehe README "Wie Push wirklich
  // funktioniert"). Reminder-Daten bleiben zusaetzlich immer lokal
  // in localStorage; Supabase bekommt nur Titel + Zeitpunkte, damit
  // eine serverseitige Funktion (jede Minute per Cron) faellige
  // Erinnerungen erkennen und per Web Push zustellen kann - auch
  // wenn dein Browser komplett geschlossen ist.
  //
  // SUPABASE_ANON_KEY ist ein "publishable" Key (kein Geheimnis,
  // vergleichbar mit einem API-Key fuers Frontend); Zugriff wird
  // durch Row-Level-Security-Policies in der Datenbank kontrolliert.
  // ERINNERUNGEN_VAPID_PUBLIC_KEY ist per Definition oeffentlich
  // (die Gegenstelle, der private Schluessel, bleibt serverseitig).
  var SUPABASE_URL = 'https://ormpszktwwiahjooukjk.supabase.co';
  var SUPABASE_ANON_KEY = 'sb_publishable_xRMdTBygm49mpiEXJsfWPg_3Gt5R_1y';
  var ERINNERUNGEN_VAPID_PUBLIC_KEY = 'BKqJ1NC0AjMsCcjTT_mHbzXPHE8HYJ_wJ-Hi6jqXDAivSPPLUxYErQLI5NLmM8FnV6_p4nhfTaMMt1jxXtgeQrw';

  function supaHeaders(extra) {
    return Object.assign({
      apikey: SUPABASE_ANON_KEY,
      Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
      'Content-Type': 'application/json'
    }, extra || {});
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; i++) outputArray[i] = rawData.charCodeAt(i);
    return outputArray;
  }

  // Legt/aktualisiert den Erinnerungs-Datensatz in Supabase, damit die
  // serverseitige Funktion ihn per Zeitabfrage findet. Rein optional/
  // best effort: schlaegt es fehl (z.B. offline), bleibt die App lokal
  // trotzdem voll funktionsfaehig - nur die "auch bei geschlossener App"-
  // Zustellung entfaellt dann fuer diesen Eintrag.
  function recurrenceToFields(recurrence) {
    if (!recurrence) return { recurrence_type: null, recurrence_month: null, recurrence_day: null, recurrence_weekday: null };
    if (recurrence.type === 'yearly') {
      return { recurrence_type: 'yearly', recurrence_month: recurrence.month, recurrence_day: recurrence.day, recurrence_weekday: null };
    }
    return { recurrence_type: 'weekly', recurrence_month: null, recurrence_day: null, recurrence_weekday: recurrence.weekday };
  }

  function syncReminderCreate(r) {
    fetch(SUPABASE_URL + '/rest/v1/erinnerungen_termine', {
      method: 'POST',
      headers: supaHeaders({ Prefer: 'return=representation' }),
      body: JSON.stringify(Object.assign(
        { titel: r.title, termin_am: r.eventAt, faellig_um: r.remindAt },
        recurrenceToFields(r.recurrence)
      ))
    }).then(function (res) { return res.json(); })
      .then(function (data) {
        if (Array.isArray(data) && data[0] && data[0].id) {
          updateReminderById(r.id, { remoteId: data[0].id }, { skipSync: true });
        }
      })
      .catch(function (e) { console.warn('Supabase-Sync (Anlegen) fehlgeschlagen, bleibt lokal:', e); });
  }

  function syncReminderUpdate(r) {
    if (!r.remoteId) { syncReminderCreate(r); return; }
    fetch(SUPABASE_URL + '/rest/v1/erinnerungen_termine?id=eq.' + r.remoteId, {
      method: 'PATCH',
      headers: supaHeaders({ Prefer: 'return=minimal' }),
      body: JSON.stringify(Object.assign(
        {
          titel: r.title, termin_am: r.eventAt, faellig_um: r.remindAt,
          erledigt: !!r.notified, push_gesendet: !!r.notified
        },
        recurrenceToFields(r.recurrence)
      ))
    }).catch(function (e) { console.warn('Supabase-Sync (Update) fehlgeschlagen:', e); });
  }

  function syncReminderDelete(remoteId) {
    if (!remoteId) return;
    fetch(SUPABASE_URL + '/rest/v1/erinnerungen_termine?id=eq.' + remoteId, {
      method: 'DELETE',
      headers: supaHeaders({ Prefer: 'return=minimal' })
    }).catch(function (e) { console.warn('Supabase-Sync (Löschen) fehlgeschlagen:', e); });
  }

  // Meldet dieses Geraet/diesen Browser fuer echte Web-Push-Zustellung an.
  // Funktioniert nur ueber HTTPS oder localhost (Browser-Sicherheitsvorgabe).
  function subscribeForPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription().then(function (existing) {
        if (existing) return existing;
        return reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(ERINNERUNGEN_VAPID_PUBLIC_KEY)
        });
      });
    }).then(function (sub) {
      if (!sub) return;
      var json = sub.toJSON();
      return fetch(SUPABASE_URL + '/rest/v1/erinnerungen_push_subscriptions?on_conflict=endpoint', {
        method: 'POST',
        headers: supaHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify({ endpoint: json.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth })
      });
    }).catch(function (e) {
      // Bewusst ohne Chat-Meldung - die Anmeldung laeuft im Hintergrund,
      // die Funktion selbst bleibt unveraendert aktiv.
      console.warn('Push-Abo fehlgeschlagen:', e);
    });
  }

  // ---------------------------------------------------------------
  // Speicherung (localStorage, komplett lokal, kein Server)
  // ---------------------------------------------------------------
  function loadReminders() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      console.error('Konnte Erinnerungen nicht laden', e);
      return [];
    }
  }

  function saveReminders(list) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  }

  function addReminder(r) {
    var list = loadReminders();
    list.push(r);
    saveReminders(list);
    scheduleBackgroundTrigger(r);
    syncReminderCreate(r);
    renderCalendar();
    renderUpcoming();
    renderDayDetail();
    return r;
  }

  function updateReminderById(id, patch, opts) {
    var list = loadReminders();
    var idx = list.findIndex(function (x) { return x.id === id; });
    if (idx === -1) return null;
    list[idx] = Object.assign({}, list[idx], patch);
    saveReminders(list);
    if (!opts || !opts.skipSync) syncReminderUpdate(list[idx]);
    renderCalendar();
    renderUpcoming();
    renderDayDetail();
    return list[idx];
  }

  function deleteReminderById(id) {
    var list = loadReminders();
    var entry = list.find(function (x) { return x.id === id; });
    list = list.filter(function (x) { return x.id !== id; });
    saveReminders(list);
    if (entry && entry.remoteId) syncReminderDelete(entry.remoteId);
    renderCalendar();
    renderUpcoming();
    renderDayDetail();
  }

  function uid() {
    return 'r_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  // ---------------------------------------------------------------
  // Formatierung
  // ---------------------------------------------------------------
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtDate(d) {
    return pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + '.' + d.getFullYear();
  }
  function fmtTime(d) {
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtWeekdayDate(d) {
    return WEEKDAY_NAMES[(d.getDay() + 6) % 7] + ', ' + fmtDate(d);
  }
  function fmtFull(d) {
    return fmtWeekdayDate(d) + ' um ' + fmtTime(d) + ' Uhr';
  }

  // ---------------------------------------------------------------
  // Wiederkehrende Erinnerungen (jaehrlich per Datum wie Geburtstage,
  // woechentlich per Wochentag) - weiterhin rein regelbasiert, keine KI.
  // ---------------------------------------------------------------
  var RECURRING_RE = /\bwiederkehrend(e|en)?\b/i;
  var DEFAULT_RECURRING_HOUR = 9;

  function recurrenceFromParsed(parsed) {
    if (parsed.debug && parsed.debug.explicitDate) {
      var dt = parsed.debug.explicitDate.date;
      return { type: 'yearly', month: dt.getMonth(), day: dt.getDate() };
    }
    if (parsed.debug && parsed.debug.weekday) {
      return { type: 'weekly', weekday: parsed.debug.weekday.dow };
    }
    return null;
  }

  function recurrenceLabel(recurrence) {
    if (recurrence.type === 'yearly') {
      return 'jedes Jahr am ' + pad2(recurrence.day) + '.' + pad2(recurrence.month + 1) + '.';
    }
    return 'jeden ' + WEEKDAY_NAMES[recurrence.weekday];
  }

  function firstOccurrence(recurrence, hour, minute, now) {
    var d;
    if (recurrence.type === 'yearly') {
      d = new Date(now.getFullYear(), recurrence.month, recurrence.day, hour, minute, 0, 0);
      if (d.getTime() <= now.getTime()) d.setFullYear(d.getFullYear() + 1);
    } else {
      d = ReminderParser.nextWeekdayDate(now, recurrence.weekday, false);
      d.setHours(hour, minute, 0, 0);
    }
    return d;
  }

  function advanceOccurrence(prevDate, recurrence) {
    var d = new Date(prevDate.getTime());
    if (recurrence.type === 'yearly') {
      d.setFullYear(d.getFullYear() + 1);
    } else {
      d.setDate(d.getDate() + 7);
    }
    return d;
  }
  function toLocalInputDate(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function toLocalInputTime(d) {
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  // ---------------------------------------------------------------
  // Chat: Nachrichten rendern
  // ---------------------------------------------------------------
  var chatLog = document.getElementById('chat-log');

  function addMsg(text, who) {
    var div = document.createElement('div');
    div.className = 'msg ' + who;
    div.textContent = text;
    chatLog.appendChild(div);
    chatLog.scrollTop = chatLog.scrollHeight;
    return div;
  }

  function botSay(text) { addMsg(text, 'bot'); }
  function userSay(text) { addMsg(text, 'user'); }
  function systemNote(text) { addMsg(text, 'system'); }

  // ---------------------------------------------------------------
  // Quick-Reply-Buttons (statt "ja"/"nein" tippen zu muessen)
  // ---------------------------------------------------------------
  var activeQuickReplies = null;

  function clearQuickReplies() {
    if (activeQuickReplies && activeQuickReplies.parentNode) {
      activeQuickReplies.parentNode.removeChild(activeQuickReplies);
    }
    activeQuickReplies = null;
  }

  function showQuickReplies(options) {
    clearQuickReplies();
    var container = document.createElement('div');
    container.className = 'quick-replies';
    options.forEach(function (opt) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quick-reply-btn';
      btn.textContent = opt.label;
      btn.addEventListener('click', function () {
        handleUserText(opt.value);
      });
      container.appendChild(btn);
    });
    chatLog.appendChild(container);
    activeQuickReplies = container;
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  // ---------------------------------------------------------------
  // Chat-Zustandsautomat (deterministisch, Textbausteine, KEINE KI)
  // ---------------------------------------------------------------
  var YES_RE = /\b(ja|jep|jup|jo|jup|passt|korrekt|genau|richtig|stimmt|ok|okay|alles klar)\b/i;
  var NO_RE = /\b(nein|falsch|nicht korrekt|ne|nö|stopp|abbrechen)\b/i;

  var pending = null; // aktueller offener Erinnerungs-Dialog

  function resetPending() { pending = null; }

  function greet() {
    botSay('Hallo! Sag mir einfach, woran ich dich erinnern soll – z.B. "Erinnere mich, dass ich nächsten Dienstag um 10:00 einen Termin beim Zahnarzt habe" oder "Erinnere mich in 2 Minuten". Für Wiederkehrendes (Geburtstage, wöchentliche Aufgaben) sag einfach "erinnere mich wiederkehrend an ...".');
  }

  function handleUserText(rawText) {
    var text = rawText.trim();
    if (!text) return;
    clearQuickReplies();
    userSay(text);

    if (!pending) {
      startNewReminderFlow(text);
      return;
    }

    switch (pending.state) {
      case 'awaiting_event_time':
        handleAwaitingEventTime(text);
        break;
      case 'awaiting_recurrence':
        handleAwaitingRecurrence(text);
        break;
      case 'choose_remind_mode':
        handleChooseRemindMode(text);
        break;
      case 'awaiting_remind_date':
        handleAwaitingRemindDate(text);
        break;
      case 'awaiting_remind_time':
        handleAwaitingRemindTime(text);
        break;
      case 'confirm':
        handleConfirm(text);
        break;
      case 'ask_another':
        handleAskAnother(text);
        break;
      default:
        startNewReminderFlow(text);
    }
  }

  function startNewReminderFlow(text) {
    var now = new Date();

    if (RECURRING_RE.test(text)) {
      startRecurringFlow(text, now);
      return;
    }

    var parsed = ReminderParser.parseInput(text, now);
    var title = parsed.title || 'Erinnerung';

    if (parsed.isRelativeInstant) {
      // "in 2 Minuten" -> Datum+Zeit direkt vollstaendig, Termin = Erinnerung selbst
      pending = { state: 'confirm', title: title, eventAt: null, remindAt: parsed.date };
      askConfirmation();
      return;
    }

    if (parsed.hasDate && parsed.hasTime) {
      // Termin ist vollstaendig bekannt (Datum + Uhrzeit) - statt direkt
      // "wann soll ich dich erinnern" zu fragen (das ist bei z.B. "heute
      // um 10:00" doppelt gemoppelt, weil ja schon eine Uhrzeit da ist),
      // erst kurz per Klick klaeren, ob genau dann oder vorher erinnert
      // werden soll.
      pending = { state: 'x', title: title, eventAt: parsed.date, remindAt: null };
      askChooseRemindMode();
      return;
    }

    if (parsed.hasDate && !parsed.hasTime) {
      pending = { state: 'awaiting_event_time', title: title, eventDateOnly: parsed.dateOnly };
      botSay('Verstanden, der Termin ist am ' + fmtWeekdayDate(parsed.dateOnly) + '. Um wie viel Uhr?');
      return;
    }

    // Kein Datum/Zeit erkannt -> Titel uebernehmen, direkt nach Erinnerungszeitpunkt fragen
    pending = { state: 'awaiting_remind_date', title: title, eventAt: null, remindAt: null };
    botSay('Okay, "' + title + '". Wann soll ich dich daran erinnern?');
  }

  function handleAwaitingEventTime(text) {
    var time = ReminderParser.parseTimeOfDay(text);
    if (!time) {
      botSay('Das habe ich als Uhrzeit nicht verstanden. Bitte gib z.B. "10:00" oder "10 Uhr" an.');
      return;
    }
    var eventAt = ReminderParser.combineDateAndTime(pending.eventDateOnly, time);
    pending.eventAt = eventAt;
    askChooseRemindMode();
  }

  // Klaert per Klick, ob exakt zum Termin oder vorher erinnert werden soll
  // - vermeidet die unnoetige Rueckfrage, wenn ohnehin schon eine volle
  // Uhrzeit genannt wurde (z.B. "heute um 10:00 Kaffee trinken").
  function askChooseRemindMode() {
    pending.state = 'choose_remind_mode';
    botSay('"' + pending.title + '" am ' + fmtFull(pending.eventAt) + '. Soll ich dich genau dann erinnern, oder lieber vorher?');
    showQuickReplies([
      { label: 'Genau dann erinnern', value: 'Genau dann erinnern' },
      { label: 'Lieber vorher erinnern', value: 'Lieber vorher erinnern' }
    ]);
  }

  function handleChooseRemindMode(text) {
    if (/genau/i.test(text)) {
      pending.remindAt = pending.eventAt;
      pending.state = 'confirm';
      askConfirmation();
      return;
    }
    if (/vorher|früher/i.test(text)) {
      pending.state = 'awaiting_remind_date';
      botSay('Wann soll ich dich daran erinnern? (z.B. "am Montag" oder "in 2 Stunden")');
      return;
    }
    botSay('Magst du "genau dann" oder "lieber vorher" erinnert werden?');
    showQuickReplies([
      { label: 'Genau dann erinnern', value: 'Genau dann erinnern' },
      { label: 'Lieber vorher erinnern', value: 'Lieber vorher erinnern' }
    ]);
  }

  function startRecurringFlow(text, now) {
    var cleaned = text.replace(RECURRING_RE, ' ');
    var parsed = ReminderParser.parseInput(cleaned, now);
    var title = parsed.title || 'Erinnerung';
    var recurrence = recurrenceFromParsed(parsed);
    var explicitTime = (parsed.debug && parsed.debug.time)
      ? { hour: parsed.debug.time.hour, minute: parsed.debug.time.minute }
      : null;

    if (!recurrence) {
      pending = { state: 'awaiting_recurrence', title: title, presetTime: explicitTime };
      botSay('Wiederkehrende Erinnerung "' + title + '" – wann soll das sein? (z.B. "jeden Samstag" oder "am 23.12.")');
      return;
    }

    var timeInfo = explicitTime || { hour: DEFAULT_RECURRING_HOUR, minute: 0 };
    var when = firstOccurrence(recurrence, timeInfo.hour, timeInfo.minute, now);
    pending = { state: 'confirm', title: title, eventAt: when, remindAt: when, recurrence: recurrence };
    askConfirmation();
  }

  function handleAwaitingRecurrence(text) {
    var now = new Date();
    var parsed = ReminderParser.parseInput(text, now);
    var recurrence = recurrenceFromParsed(parsed);
    if (!recurrence) {
      botSay('Das habe ich nicht als Wochentag oder Datum erkannt. Bitte z.B. "jeden Samstag" oder "am 23.12." angeben.');
      return;
    }
    var explicitTime = (parsed.debug && parsed.debug.time)
      ? { hour: parsed.debug.time.hour, minute: parsed.debug.time.minute }
      : null;
    var timeInfo = pending.presetTime || explicitTime || { hour: DEFAULT_RECURRING_HOUR, minute: 0 };
    var when = firstOccurrence(recurrence, timeInfo.hour, timeInfo.minute, now);
    pending.eventAt = when;
    pending.remindAt = when;
    pending.recurrence = recurrence;
    pending.state = 'confirm';
    askConfirmation();
  }

  function handleAwaitingRemindDate(text) {
    var now = new Date();
    var parsed = ReminderParser.parseInput(text, now);

    if (parsed.isRelativeInstant) {
      pending.remindAt = parsed.date;
      pending.state = 'confirm';
      askConfirmation();
      return;
    }

    if (parsed.hasDate && parsed.hasTime) {
      pending.remindAt = parsed.date;
      pending.state = 'confirm';
      askConfirmation();
      return;
    }

    if (parsed.hasDate && !parsed.hasTime) {
      pending.remindDateOnly = parsed.dateOnly;
      pending.state = 'awaiting_remind_time';
      botSay('Um wie viel Uhr soll ich dich am ' + fmtWeekdayDate(parsed.dateOnly) + ' erinnern?');
      return;
    }

    botSay('Das habe ich zeitlich nicht verstanden. Nenn mir bitte einen Tag (z.B. "Montag", "morgen", "in 3 Tagen").');
  }

  function handleAwaitingRemindTime(text) {
    var time = ReminderParser.parseTimeOfDay(text);
    if (!time) {
      botSay('Das habe ich als Uhrzeit nicht verstanden. Bitte gib z.B. "9:00" oder "9 Uhr" an.');
      return;
    }
    pending.remindAt = ReminderParser.combineDateAndTime(pending.remindDateOnly, time);
    pending.state = 'confirm';
    askConfirmation();
  }

  function askConfirmation() {
    var lines = [];
    var sameTime = pending.eventAt && pending.remindAt && pending.eventAt.getTime() === pending.remindAt.getTime();
    var prefix = pending.recurrence ? '🔁 Wiederkehrend, ' + recurrenceLabel(pending.recurrence) + ' – ' : '';
    if (pending.eventAt && !sameTime) {
      lines.push(prefix + 'Termin: "' + pending.title + '" am ' + fmtFull(pending.eventAt));
      lines.push('Erinnerung: ' + fmtFull(pending.remindAt));
    } else if (pending.recurrence) {
      lines.push(prefix + '"' + pending.title + '", erstmals am ' + fmtFull(pending.remindAt));
    } else {
      lines.push('Erinnerung: "' + pending.title + '" am ' + fmtFull(pending.remindAt));
    }
    lines.push('Passt das so?');
    botSay(lines.join('\n'));
    showQuickReplies([{ label: 'Ja', value: 'Ja' }, { label: 'Nein', value: 'Nein' }]);
  }

  function handleConfirm(text) {
    if (YES_RE.test(text)) {
      var r = {
        id: uid(),
        title: pending.title,
        eventAt: pending.eventAt ? pending.eventAt.toISOString() : null,
        remindAt: pending.remindAt.toISOString(),
        notified: false,
        createdAt: new Date().toISOString(),
        recurrence: pending.recurrence || null
      };
      addReminder(r);
      requestNotificationPermissionIfNeeded();
      botSay('Gespeichert ✅. Möchtest du noch eine weitere Erinnerung anlegen?');
      showQuickReplies([{ label: 'Ja', value: 'Ja' }, { label: 'Nein', value: 'Nein' }]);
      pending = { state: 'ask_another' };
      return;
    }
    if (NO_RE.test(text)) {
      botSay('Kein Problem, ich habe nichts gespeichert. Formuliere es gern noch einmal.');
      resetPending();
      return;
    }
    botSay('Bitte "Ja" oder "Nein" wählen – passt das so?');
    showQuickReplies([{ label: 'Ja', value: 'Ja' }, { label: 'Nein', value: 'Nein' }]);
  }

  function handleAskAnother(text) {
    if (YES_RE.test(text)) {
      resetPending();
      botSay('Sehr gern, woran soll ich dich erinnern?');
      return;
    }
    if (NO_RE.test(text)) {
      resetPending();
      botSay('Alles klar, ich bin bereit für die nächste Erinnerung, sobald du magst.');
      return;
    }
    // Nutzer hat vermutlich direkt die naechste Erinnerung diktiert
    resetPending();
    startNewReminderFlow(text);
  }

  // ---------------------------------------------------------------
  // Benachrichtigungen
  // ---------------------------------------------------------------
  var notifStatusBtn = document.getElementById('notif-status');

  function updateNotifStatusUI() {
    if (!('Notification' in window)) {
      notifStatusBtn.classList.remove('ok');
      notifStatusBtn.title = 'Dieser Browser unterstützt keine Benachrichtigungen';
      return;
    }
    if (Notification.permission === 'granted') {
      notifStatusBtn.classList.add('ok');
      notifStatusBtn.title = 'Benachrichtigungen aktiv';
    } else {
      notifStatusBtn.classList.remove('ok');
      notifStatusBtn.title = 'Benachrichtigungen anklicken zum Aktivieren';
    }
  }

  function requestNotificationPermissionIfNeeded() {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') {
      Notification.requestPermission().then(function (perm) {
        updateNotifStatusUI();
        if (perm === 'granted') subscribeForPush();
      });
    } else if (Notification.permission === 'granted') {
      subscribeForPush();
    }
  }

  notifStatusBtn.addEventListener('click', function () {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().then(function (perm) {
        updateNotifStatusUI();
        if (perm === 'granted') subscribeForPush();
      });
    } else {
      systemNote('Benachrichtigungsstatus: ' + (('Notification' in window) ? Notification.permission : 'nicht unterstützt'));
    }
  });

  function fireNotification(r) {
    var title = 'Erinnerung';
    var body = r.title + (r.eventAt ? ' (Termin: ' + fmtFull(new Date(r.eventAt)) + ')' : '');
    if ('Notification' in window && Notification.permission === 'granted') {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(function (reg) {
          reg.showNotification(title, { body: body, tag: r.id }).catch(function () {
            try { new Notification(title, { body: body }); } catch (e) {}
          });
        });
      } else {
        try { new Notification(title, { body: body }); } catch (e) {}
      }
    }
    systemNote('🔔 ' + body);
  }

  function scheduleBackgroundTrigger(r) {
    // Best-effort, experimentelle Notification Triggers API (aktuell nur
    // vereinzelt/hinter Flags verfuegbar). Kein Fehler, falls nicht unterstuetzt.
    try {
      if (typeof TimestampTrigger === 'undefined') return;
      if (!('serviceWorker' in navigator)) return;
      navigator.serviceWorker.ready.then(function (reg) {
        reg.showNotification('Erinnerung', {
          body: r.title,
          tag: r.id,
          showTrigger: new TimestampTrigger(new Date(r.remindAt).getTime())
        }).catch(function () {});
      });
    } catch (e) { /* ignore, Fallback ist der periodische Check */ }
  }

  // Entfernt erledigte Erinnerungen, deren Tag bereits vorbei ist, komplett
  // aus dem Speicher (lokal + Supabase) - "keine Speicherung der erledigten
  // Punkte". Wiederkehrende Erinnerungen sind ausgenommen: die werden beim
  // Ausloesen direkt auf den naechsten Termin weitergeschaltet statt geloescht.
  function purgePastCompleted() {
    var list = loadReminders();
    var startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    var removedRemoteIds = [];
    var kept = list.filter(function (r) {
      if (r.recurrence) return true;
      if (!r.notified) return true;
      var day = entryDisplayDate(r);
      var dayOnly = new Date(day.getFullYear(), day.getMonth(), day.getDate());
      if (dayOnly.getTime() < startOfToday.getTime()) {
        if (r.remoteId) removedRemoteIds.push(r.remoteId);
        return false;
      }
      return true;
    });
    if (kept.length !== list.length) {
      saveReminders(kept);
      removedRemoteIds.forEach(syncReminderDelete);
      return true;
    }
    return false;
  }

  function checkDueReminders() {
    var list = loadReminders();
    var now = Date.now();
    var changed = false;
    list.forEach(function (r) {
      if (!r.notified && new Date(r.remindAt).getTime() <= now) {
        fireNotification(r);
        changed = true;
        if (r.recurrence) {
          // Wiederkehrend: sofort auf den naechsten Termin weiterschalten,
          // statt als endgueltig erledigt zu markieren.
          var next = advanceOccurrence(new Date(r.remindAt), r.recurrence);
          r.remindAt = next.toISOString();
          r.eventAt = next.toISOString();
          r.notified = false;
        } else {
          r.notified = true;
        }
        // Sofort auch remote aktualisieren, damit die serverseitige
        // Pruefung (Web Push, laeuft parallel jede Minute) moeglichst
        // keine doppelte Benachrichtigung mehr verschickt, falls die App
        // gerade offen war und schneller reagiert hat.
        syncReminderUpdate(r);
      }
    });
    if (changed) saveReminders(list);
    var purged = purgePastCompleted();
    if (changed || purged) {
      renderCalendar();
      renderUpcoming();
      renderDayDetail();
    }
  }

  // ---------------------------------------------------------------
  // Kalender
  // ---------------------------------------------------------------
  var calTitle = document.getElementById('cal-title');
  var calGrid = document.getElementById('cal-grid');
  var dayDetail = document.getElementById('day-detail');
  var dayDetailTitle = document.getElementById('day-detail-title');
  var dayDetailList = document.getElementById('day-detail-list');
  var upcomingList = document.getElementById('upcoming-list');

  var calYear, calMonth; // aktuell angezeigter Monat
  var selectedDateKey = null;

  function dateKey(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

  function entryDisplayDate(r) {
    return new Date(r.eventAt || r.remindAt);
  }

  function remindersByDay() {
    var map = {};
    loadReminders().forEach(function (r) {
      var d = entryDisplayDate(r);
      var k = dateKey(d);
      (map[k] = map[k] || []).push(r);
    });
    return map;
  }

  function renderCalendar() {
    var map = remindersByDay();
    calTitle.textContent = MONTH_NAMES[calMonth] + ' ' + calYear;
    calGrid.innerHTML = '';

    ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].forEach(function (d) {
      var el = document.createElement('div');
      el.className = 'cal-dow';
      el.textContent = d;
      calGrid.appendChild(el);
    });

    var firstOfMonth = new Date(calYear, calMonth, 1);
    var startOffset = (firstOfMonth.getDay() + 6) % 7; // Montag = 0
    var gridStart = new Date(calYear, calMonth, 1 - startOffset);
    var today = new Date();
    var startOfTodayMs = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();

    for (var i = 0; i < 42; i++) {
      var d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      var el = document.createElement('div');
      el.className = 'cal-day';
      if (d.getMonth() !== calMonth) el.className += ' other-month';
      if (dateKey(d) === dateKey(today)) el.className += ' today';
      if (dateKey(d) === selectedDateKey) el.className += ' selected';
      el.textContent = d.getDate();
      el.dataset.key = dateKey(d);
      // Punkt nur zeigen, wenn an diesem Tag noch etwas offen ist. Fuer
      // vergangene Tage zaehlen erledigte Eintraege nicht mehr mit (die
      // werden ohnehin per purgePastCompleted() aufgeraeumt).
      var dayEntries = map[dateKey(d)] || [];
      var isPastDay = d.getTime() < startOfTodayMs;
      var hasDot = dayEntries.some(function (r) { return !(isPastDay && r.notified); });
      if (hasDot) {
        var dot = document.createElement('div');
        dot.className = 'dot';
        el.appendChild(dot);
      }
      el.addEventListener('click', (function (key) {
        return function () { selectedDateKey = key; renderCalendar(); renderDayDetail(); };
      })(dateKey(d)));
      calGrid.appendChild(el);
    }
  }

  function entryRow(r, opts) {
    opts = opts || {};
    var li = document.createElement('li');
    li.className = 'entry-item';
    var d = entryDisplayDate(r);
    var isPast = d.getTime() < Date.now();
    var left = document.createElement('div');
    var titlePrefix = r.recurrence ? '🔁 ' : '';
    var metaSuffix = r.recurrence ? ' · ' + recurrenceLabel(r.recurrence) : '';
    left.innerHTML = '<div>' + titlePrefix + escapeHtml(r.title) + '</div><div class="meta">' +
      (r.eventAt ? 'Termin: ' + fmtFull(new Date(r.eventAt)) + ' · Erinnerung: ' + fmtFull(new Date(r.remindAt)) : 'Erinnerung: ' + fmtFull(new Date(r.remindAt))) +
      metaSuffix +
      '</div>';
    var badge = document.createElement('span');
    badge.className = 'badge' + (r.notified ? ' past' : '');
    badge.textContent = r.notified ? 'erledigt' : 'geplant';
    li.appendChild(left);
    li.appendChild(badge);
    li.addEventListener('click', function () { openModalForEdit(r); });
    return li;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function renderDayDetail() {
    if (!selectedDateKey) { dayDetail.hidden = true; return; }
    var map = remindersByDay();
    var entries = map[selectedDateKey] || [];
    dayDetail.hidden = false;
    var parts = selectedDateKey.split('-');
    var d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    dayDetailTitle.textContent = fmtWeekdayDate(d);
    dayDetailList.innerHTML = '';
    if (!entries.length) {
      var li = document.createElement('li');
      li.className = 'entry-item';
      li.textContent = 'Keine Einträge an diesem Tag.';
      dayDetailList.appendChild(li);
      return;
    }
    entries.sort(function (a, b) { return entryDisplayDate(a) - entryDisplayDate(b); });
    entries.forEach(function (r) { dayDetailList.appendChild(entryRow(r)); });
  }

  function renderUpcoming() {
    var list = loadReminders()
      .filter(function (r) { return !r.notified; })
      .sort(function (a, b) { return new Date(a.remindAt) - new Date(b.remindAt); });
    upcomingList.innerHTML = '';
    if (!list.length) {
      var li = document.createElement('li');
      li.className = 'entry-item';
      li.textContent = 'Keine bevorstehenden Erinnerungen.';
      upcomingList.appendChild(li);
      return;
    }
    list.forEach(function (r) { upcomingList.appendChild(entryRow(r)); });
  }

  document.getElementById('cal-prev').addEventListener('click', function () {
    calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; }
    renderCalendar();
  });
  document.getElementById('cal-next').addEventListener('click', function () {
    calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; }
    renderCalendar();
  });

  // ---------------------------------------------------------------
  // Manuelles Bearbeiten (Modal)
  // ---------------------------------------------------------------
  var modal = document.getElementById('entry-modal');
  var mTitleInput = document.getElementById('m-title');
  var mDate = document.getElementById('m-date');
  var mTime = document.getElementById('m-time');
  var mCustomRemind = document.getElementById('m-custom-remind');
  var mRemindFields = document.getElementById('m-remind-fields');
  var mRemindDate = document.getElementById('m-remind-date');
  var mRemindTime = document.getElementById('m-remind-time');
  var mRecurring = document.getElementById('m-recurring');
  var mRecurringFields = document.getElementById('m-recurring-fields');
  var mRecurringType = document.getElementById('m-recurring-type');
  var mSave = document.getElementById('m-save');
  var mCancel = document.getElementById('m-cancel');
  var mDelete = document.getElementById('m-delete');
  var modalTitleEl = document.getElementById('modal-title');
  var editingId = null;

  function openModalForNew(prefillDate) {
    editingId = null;
    modalTitleEl.textContent = 'Neuer Eintrag';
    mTitleInput.value = '';
    var d = prefillDate || new Date();
    mDate.value = toLocalInputDate(d);
    mTime.value = '09:00';
    mCustomRemind.checked = false;
    mRemindFields.hidden = true;
    mRemindDate.value = toLocalInputDate(d);
    mRemindTime.value = '09:00';
    mRecurring.checked = false;
    mRecurringFields.hidden = true;
    mRecurringType.value = 'yearly';
    mDelete.hidden = true;
    modal.hidden = false;
  }

  function openModalForEdit(r) {
    editingId = r.id;
    modalTitleEl.textContent = 'Eintrag bearbeiten';
    mTitleInput.value = r.title;
    var evt = r.eventAt ? new Date(r.eventAt) : new Date(r.remindAt);
    mDate.value = toLocalInputDate(evt);
    mTime.value = toLocalInputTime(evt);
    var remindDiffers = r.eventAt && r.eventAt !== r.remindAt;
    mCustomRemind.checked = !!remindDiffers;
    mRemindFields.hidden = !remindDiffers;
    var rem = new Date(r.remindAt);
    mRemindDate.value = toLocalInputDate(rem);
    mRemindTime.value = toLocalInputTime(rem);
    mRecurring.checked = !!r.recurrence;
    mRecurringFields.hidden = !r.recurrence;
    mRecurringType.value = (r.recurrence && r.recurrence.type) || 'yearly';
    mDelete.hidden = false;
    modal.hidden = false;
  }

  function closeModal() { modal.hidden = true; editingId = null; }

  mCustomRemind.addEventListener('change', function () {
    mRemindFields.hidden = !mCustomRemind.checked;
  });
  mRecurring.addEventListener('change', function () {
    mRecurringFields.hidden = !mRecurring.checked;
  });
  mCancel.addEventListener('click', closeModal);
  document.getElementById('cal-add').addEventListener('click', function () {
    var pre = selectedDateKey ? new Date(selectedDateKey + 'T09:00:00') : new Date();
    openModalForNew(pre);
  });

  mSave.addEventListener('click', function () {
    var title = mTitleInput.value.trim();
    if (!title) { alert('Bitte einen Titel eingeben.'); return; }
    var eventAt = new Date(mDate.value + 'T' + (mTime.value || '00:00') + ':00');
    var remindAt = eventAt;
    if (mCustomRemind.checked) {
      remindAt = new Date(mRemindDate.value + 'T' + (mRemindTime.value || '00:00') + ':00');
    }
    var recurrence = null;
    if (mRecurring.checked) {
      recurrence = mRecurringType.value === 'weekly'
        ? { type: 'weekly', weekday: (eventAt.getDay() + 6) % 7 }
        : { type: 'yearly', month: eventAt.getMonth(), day: eventAt.getDate() };
    }
    // Wiederkehrende Eintraege werden nie als "erledigt" markiert - sie
    // schalten beim Ausloesen automatisch auf den naechsten Termin weiter.
    var notified = recurrence ? false : (remindAt.getTime() < Date.now());
    if (editingId) {
      updateReminderById(editingId, {
        title: title,
        eventAt: eventAt.toISOString(),
        remindAt: remindAt.toISOString(),
        notified: notified,
        recurrence: recurrence
      });
    } else {
      addReminder({
        id: uid(),
        title: title,
        eventAt: eventAt.toISOString(),
        remindAt: remindAt.toISOString(),
        notified: notified,
        createdAt: new Date().toISOString(),
        recurrence: recurrence
      });
    }
    closeModal();
  });

  mDelete.addEventListener('click', function () {
    if (editingId && confirm('Diesen Eintrag wirklich löschen?')) {
      deleteReminderById(editingId);
      closeModal();
    }
  });

  // ---------------------------------------------------------------
  // Tabs
  // ---------------------------------------------------------------
  document.querySelectorAll('.tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.tab-btn').forEach(function (b) { b.classList.remove('active'); });
      document.querySelectorAll('.tab-panel').forEach(function (p) { p.classList.remove('active'); });
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  // ---------------------------------------------------------------
  // Chat-Formular + Spracheingabe
  // ---------------------------------------------------------------
  var chatForm = document.getElementById('chat-form');
  var chatInput = document.getElementById('chat-input');
  var micBtn = document.getElementById('mic-btn');

  chatForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = chatInput.value;
    chatInput.value = '';
    handleUserText(text);
  });

  var SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
  var recognition = null;
  var isRecording = false;

  if (SpeechRecognitionCtor) {
    recognition = new SpeechRecognitionCtor();
    recognition.lang = 'de-DE';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = function (event) {
      var text = event.results[0][0].transcript;
      handleUserText(text);
    };
    recognition.onend = function () {
      isRecording = false;
      micBtn.classList.remove('recording');
    };
    recognition.onerror = function () {
      isRecording = false;
      micBtn.classList.remove('recording');
      systemNote('Spracheingabe war nicht erfolgreich. Bitte erneut versuchen oder Text eingeben.');
    };

    micBtn.addEventListener('click', function () {
      if (isRecording) { recognition.stop(); return; }
      isRecording = true;
      micBtn.classList.add('recording');
      recognition.start();
    });
  } else {
    micBtn.disabled = true;
    micBtn.title = 'Spracheingabe wird von diesem Browser nicht unterstützt';
  }

  // ---------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------
  function init() {
    var now = new Date();
    calYear = now.getFullYear();
    calMonth = now.getMonth();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(function () {});
      if ('Notification' in window && Notification.permission === 'granted') {
        subscribeForPush();
      }
    }

    updateNotifStatusUI();
    renderCalendar();
    renderUpcoming();
    renderDayDetail();
    checkDueReminders();
    setInterval(checkDueReminders, 15000);

    greet();
  }

  init();
})();
