# Hydrantenpflege – Spülplanung

Webbasiertes Werkzeug, um Hydranten-Spülungen zu planen: Gebiet festlegen, Hydranten aus OpenStreetMap laden oder eigene importieren, auf mehrere Trupps aufteilen, möglichst kurze Routen berechnen und Laufzettel drucken.

Die Anwendung läuft komplett im Browser (reines HTML/JavaScript, kein Server, keine Anmeldung) und kann kostenlos über **GitHub Pages** bereitgestellt werden.

## Funktionen

- **Gebiet festlegen**
  - Suche nach Stadt/Gemeinde – die Verwaltungsgrenze wird übernommen
  - oder eigene Fläche bzw. Rechteck direkt auf der Karte zeichnen
- **Hydranten**
  - automatisch aus OpenStreetMap laden (`emergency=fire_hydrant`, inkl. Typ, DN, Lage)
  - für Deutschland aus der mitgelieferten **Hydrantenliste** (`data/hydrants/`, schnell, ohne Abfrage bei OSM); der Stand der letzten Synchronisierung steht unter **⚙ Einstellungen**. Optional live von OpenStreetMap.
  - eigene Hydranten importieren: CSV/TXT, GeoJSON, GPX, KML (Duplikate ≤ 10 m werden zusammengeführt)
  - Nummer, Adresse und Beschreibung per Klick bearbeiten, Hydranten ausschließen
  - fehlende Adressen automatisch ergänzen (Nominatim)
- **Gruppen & Routen**
  - Aufteilung auf beliebig viele Gruppen/Trupps (gleich viele Hydranten oder kompakte Gebiete)
  - Routenoptimierung zu Fuß, mit Fahrzeug oder Fahrrad auf echten Straßenentfernungen (OSRM) – das Fortbewegungsmittel ist je Gruppe einzeln einstellbar
  - optionaler Startpunkt (z. B. Gerätehaus), auf Wunsch als Rundtour
  - Hydranten nachträglich zwischen Gruppen verschieben, Reihenfolge manuell ändern oder neu optimieren
  - Zeitschätzung aus Strecke × Tempo (Minuten je km, je Fortbewegungsmittel einstellbar) plus Zeit je Hydrantenstopp – beides unter **⚙ Einstellungen**
- **Ansichten**: Gesamtübersicht aller Gruppen und Einzelansicht je Gruppe, jeweils mit nummerierten Stopps in Gruppenfarbe; von mehreren Gruppen befahrene Straßenabschnitte werden nebeneinander dargestellt
- Seitenleiste in der Breite verstellbar (Rand ziehen, Doppelklick = Standardbreite)
- **Speichern/Laden** jeder Ansicht als XML-Datei (Gesamtplanung oder einzelne Gruppe); zusätzlich automatische Zwischenspeicherung im Browser
- **Laufzettel** als **PDF**, **Word (DOCX)** oder **OpenDocument (ODT)**: Gruppennummer, Karte mit nummerierter Route und Tabelle (Nr., Hydrantennummer, Adresse, Beschreibung, Abhak-Feld, Platz für handschriftliche Bemerkungen); optional mit Übersichtsseite

## Importformat (CSV)

```csv
lat;lon;nummer;adresse;beschreibung
```

Die Kopfzeile ist optional (dann gilt die Reihenfolge `lat, lon, nummer, adresse, beschreibung`). Erkannt werden auch Spaltennamen wie `latitude/longitude`, `breite/länge`, `nr`, `ref`, `strasse`, `bemerkung`. Trennzeichen `;`, `,` oder Tabulator.

## Lokal starten

Wegen der JavaScript-Module muss die Seite über einen Webserver geöffnet werden (nicht per Doppelklick):

```bash
python -m http.server 8000
```

Danach <http://localhost:8000> im Browser öffnen.

## Veröffentlichen mit GitHub Pages

1. Dateien in ein GitHub-Repository hochladen (Branch `main`, Dateien im Hauptverzeichnis).
2. Im Repository **Settings → Pages** öffnen.
3. Unter **Build and deployment** als Quelle **Deploy from a branch** wählen, Branch `main` und Ordner `/ (root)` einstellen, speichern.
4. Nach ein bis zwei Minuten ist das Tool unter `https://<benutzername>.github.io/<repository>/` erreichbar.

## Verwendete Dienste und Bibliotheken

- Karten- und Hydrantendaten © [OpenStreetMap-Mitwirkende](https://www.openstreetmap.org/copyright) (ODbL)
- Hydrantenabfrage: [Overpass API](https://overpass-api.de) (mit Ausweich-Servern)
- Orts- und Adresssuche: [Nominatim](https://nominatim.org)
- Routing: [FOSSGIS-OSRM](https://routing.openstreetmap.de)
- [Leaflet](https://leafletjs.com), [Leaflet-Geoman](https://geoman.io), [jsPDF](https://github.com/parallax/jsPDF) + AutoTable, [JSZip](https://stuk.github.io/jszip/)

Die öffentlichen Dienste sind kostenlos, aber für moderate Nutzung gedacht. Bei sehr großen Gebieten oder häufiger Nutzung können unter **⚙ Einstellungen → Server** eigene Server hinterlegt werden. Ist der Routing-Server nicht erreichbar, rechnet das Tool mit einer Luftlinien-Schätzung weiter und weist darauf hin.

## Hydrantenliste aktualisieren

Die Liste wird **automatisch am 1. jedes Monats** per GitHub Action (`.github/workflows/update-hydrants.yml`) neu aus OpenStreetMap geladen und committet. Unter **Actions → Hydrantenliste aktualisieren → Run workflow** lässt sich das jederzeit auch von Hand starten. Hinweis: GitHub pausiert zeitgesteuerte Actions in Repositories, in denen 60 Tage lang nichts passiert ist – dann dort einmal wieder aktivieren.

Die Liste in `data/hydrants/` enthält alle in OpenStreetMap erfassten Hydranten in Deutschland, aufgeteilt in Kacheln von 0,25° × 0,25°. Manuell aktualisieren (im Ordner `Hydrantenpflege`):

```
python tools/update_hydrants.py --fresh
git add data/hydrants && git commit -m "Hydrantenliste aktualisiert" && git push
```

Das Skript fragt Deutschland kachelweise über die Overpass API ab (Dauer je nach Serverlast ca. 1–4 Stunden) und kann nach einem Abbruch ohne `--fresh` fortgesetzt werden. Die Versionsnummer `?v=` in `index.html` muss dafür nicht erhöht werden; die App erkennt den neuen Stand selbst.
