# Erinnerungen – Erinnerungs-App (ohne KI)

Eine reine Erinnerungs-App ohne KI/Sprachmodell. Alle Termine werden immer
lokal auf deinem Gerät gespeichert (`localStorage`) – zusätzlich werden
Titel + Zeitpunkt (sonst nichts) in ein eigenes Supabase-Projekt
gespiegelt, damit eine kleine serverseitige Funktion echte Push-
Benachrichtigungen zustellen kann, auch wenn die App komplett geschlossen
ist (siehe Abschnitt "Echte Push-Benachrichtigungen" unten). Es gibt
weiterhin keine KI/kein Sprachmodell – nur einen Zeit-Abgleich + Zustell-
Mechanismus.

## So startest du die App

**Am einfachsten (empfohlen):** Starte einen kleinen lokalen Server im
entpackten Ordner, damit Spracheingabe, Kalender-Icon und Benachrichtigungen
zuverlässig funktionieren (manche Browserfunktionen verweigern sich bei
`file://`-Pfaden aus Sicherheitsgründen):

```bash
cd erinnerungs-app
python3 -m http.server 8080
```

Dann im Browser (am besten Chrome) öffnen: `http://localhost:8080/`

**Als App installieren (empfohlen für echte Erinnerungen):**
In Chrome auf dem Mac: Adressleiste → Symbol "App installieren" (oder Menü
→ "Cast, Speichern und teilen" → "Seite als App installieren"). Damit
bekommst du ein eigenes Fenster/Dock-Icon, und die App bleibt im
Hintergrund aktiver als ein normaler Tab.

## Wie die Spracheingabe/Texterkennung funktioniert

Es steckt **keine KI/kein Sprachmodell** dahinter. Die App erkennt feste
Textbausteine per Mustererkennung (reguläre Ausdrücke) in `parser.js`:

- Wochentage: "Montag" … "Sonntag", auch mit "nächsten", "kommenden", "am"
- Relative Tage: "heute", "morgen", "übermorgen"
- Relative Zeiträume: "in 2 Minuten", "in 3 Stunden", "in 5 Tagen", "in 2 Wochen"
- Uhrzeiten: "10:00", "10 Uhr", "10 Uhr 30", "halb elf", "viertel vor zehn"
- Explizite Daten: "15.08." oder "15.08.2026"

Die Spracheingabe (Mikrofon-Button) nutzt die im Browser eingebaute
Spracherkennung (Web Speech API) nur zur **Diktat-zu-Text-Umwandlung** –
der erkannte Text wird danach genau wie getippter Text durch dieselben
Musterregeln geschickt. Das funktioniert aktuell zuverlässig in Chrome;
Firefox unterstützt die Web Speech API bislang nicht.

## Der Chat-Ablauf (Beispiel)

> "Erinnere mich, dass ich nächsten Dienstag einen Termin beim Zahnarzt
> um 10:00 habe."

Die App erkennt Datum (nächster Dienstag) + Uhrzeit (10:00) und fragt per
zwei Buttons nach: **"Genau dann erinnern"** oder **"Lieber vorher
erinnern"**. Bei "Lieber vorher" kommt die bekannte Rückfrage nach dem
Vorlauf-Zeitpunkt (z. B. "am Montag" → dann nach der Uhrzeit), bei "Genau
dann" geht es direkt zur Bestätigung. Das erspart die doppelte Rückfrage
bei einfachen Erinnerungen wie "Erinnere mich heute um 10:00 daran, Kaffee
zu trinken" – dort reicht ein Klick auf "Genau dann".

Antworten/Bestätigungen laufen über Buttons (Ja/Nein) statt Tippzwang;
Tippen geht als Alternative weiterhin.

Kurzform ganz ohne Rückfrage, z. B.:

> "Erinnere mich in 2 Minuten, den Kaffee zu holen."

## Wiederkehrende Erinnerungen

Mit dem Wort **"wiederkehrend"** im Satz merkt die App sich eine
Erinnerung dauerhaft:

> "Bitte erinnere mich wiederkehrend, dass mein Bruder Geburtstag hat am
> 23.12."

→ jährlich am 23.12., standardmäßig um 9:00 (falls keine Uhrzeit genannt
wird). Ohne erkennbares Datum fragt die App nach:

> "Bitte erinnere mich wiederkehrend, Vater anzurufen."
> App: "wann soll das sein?"
> Du: "jeden Samstag"

→ wöchentlich jeden Samstag um 9:00. Ein explizites Kalenderdatum
("am 23.12.") wird dabei als **jährlich** interpretiert (Geburtstage,
Jahrestage), ein genannter Wochentag ("jeden Samstag") als **wöchentlich**.
Wiederkehrende Einträge sind in den Listen mit 🔁 markiert, werden nach dem
Auslösen automatisch auf den nächsten Termin weitergeschaltet und nie als
endgültig erledigt gelöscht. Manuell im Kalender lässt sich das über die
Checkbox "Wiederkehrend" im Eintragsformular ebenfalls einstellen.

## Kalender

Im Tab "Kalender" siehst du eine Monatsansicht, kannst Tage anklicken und
Einträge manuell hinzufügen, bearbeiten oder löschen – unabhängig vom
Chat.

Der rote Punkt zeigt offene Erinnerungen. Für vergangene Tage verschwindet
er automatisch, sobald die Erinnerung erledigt ist – erledigte Einträge auf
vergangenen Tagen werden dann auch direkt aus dem Speicher (lokal + Cloud)
entfernt, es sammelt sich also nichts an. Wiederkehrende Erinnerungen sind
davon ausgenommen: die werden nie gelöscht, sondern beim Auslösen auf den
nächsten Termin weitergeschaltet.

## Echte Push-Benachrichtigungen (auch bei geschlossener App)

Genau wie bei deiner "Ich"-App läuft das über **Web Push**, nicht über die
einfache Browser-`Notification`-API. Der Unterschied: bei Web Push prüft
ein **Server** (eine Supabase Edge Function, per Cron jede Minute
aufgerufen) die Uhrzeit und stößt die Zustellung an – nicht der Browser-Tab
selbst. Das funktioniert deshalb auch, wenn Browser/App komplett zu sind
(auf Android sehr zuverlässig, auf iPhone sofern die Seite "Zum
Home-Bildschirm hinzugefügt" wurde).

Damit das läuft, sind zwei einmalige Schritte nötig:

**1) Zwei neue Secrets im bestehenden Supabase-Projekt eintragen**
(Dashboard → dein Projekt → Edge Functions → Secrets, oder Project
Settings → Edge Functions → Secrets):

```
ERINNERUNGEN_VAPID_PUBLIC_KEY=BKqJ1NC0AjMsCcjTT_mHbzXPHE8HYJ_wJ-Hi6jqXDAivSPPLUxYErQLI5NLmM8FnV6_p4nhfTaMMt1jxXtgeQrw
ERINNERUNGEN_VAPID_PRIVATE_KEY=cquB9qTcTlRunCrEjBz_DXxu6FZpS0xsD9EgFKUgn8E
```

Das sind eigene, frische Schlüssel nur für diese App (getrennt von den
Schlüsseln, die "Ich" schon benutzt) – die bestehende `send-reminders`
Funktion wurde bereits erweitert, sodass sie automatisch auch die
Erinnerungen dieser App mit übernimmt, sobald diese beiden Secrets
gesetzt sind. Bis dahin läuft die App normal weiter, nur eben (noch) ohne
Zustellung bei geschlossener App.

**2) App über HTTPS öffnen (einmal pro Gerät)**
Push-Anmeldung funktioniert nur über eine echte HTTPS-Adresse oder
`localhost` – nicht über eine `file://`-Datei. Am einfachsten: die App wie
weiter unten beschrieben auf GitHub Pages hosten, dort einmal öffnen und
Benachrichtigungen erlauben (Klick auf das Glöckchen-Symbol oben rechts).
Das merkt sich dieses Gerät automatisch für alle künftigen Erinnerungen.

## Wichtige Einschränkungen (ehrlich gesagt)

- Ohne die beiden Secrets aus Schritt 1 bleibt es bei der einfachen
  Variante: Erinnerungen kommen nur, während die App/der Tab offen ist
  (alle 15 Sekunden geprüft), versäumte werden beim nächsten Öffnen
  nachgeholt.
- Auf dem iPhone muss die Seite per "Zum Home-Bildschirm hinzufügen"
  installiert sein, damit Web Push überhaupt erlaubt ist (Safari-Vorgabe
  seit iOS 16.4).
- Es kann in seltenen Fällen zu einer doppelten Benachrichtigung kommen,
  wenn die App genau zum Fälligkeitszeitpunkt offen ist (lokale Prüfung
  und Server-Push überschneiden sich dann kurz) – unschön, aber harmlos.
- Voraussetzung ist eine bestehende Internetverbindung zum Zeitpunkt des
  Anlegens (zum Synchronisieren) und zum Zeitpunkt der Zustellung.

## Daten & Datenschutz

Alle Erinnerungen liegen lokal im `localStorage` deines Browsers auf
diesem Gerät. Zusätzlich werden **nur** Titel, Termin- und
Erinnerungszeitpunkt in die Tabelle `erinnerungen_termine` deines eigenen
Supabase-Projekts gespiegelt (nötig, damit der minütliche Zeit-Check
überhaupt etwas zum Prüfen hat) – keine KI, keine Analyse, keine Weitergabe
an Dritte. Die Push-Anmeldedaten deines Geräts liegen in
`erinnerungen_push_subscriptions`. Beide Tabellen sind aktuell mit einer
offenen ("allow all") Policy versehen, genau wie die bestehenden
`halt_*`-Tabellen deines Projekts – passt für eine private
Einzelnutzer-App, angreifbar aber theoretisch für jeden, der deinen
Supabase-Anon/Publishable-Key kennt (der ohnehin im Frontend-Code steht).
