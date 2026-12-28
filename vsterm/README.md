# Terminal

Terminal ist ein eigenständiger Windows-Terminal-Client auf Basis des echten VS-Code-Terminals.
Der Fork (`vsterm/fork`) basiert auf VS Code 1.151.1 (Commit `5333c1dd67`) und nutzt die
Terminal-Implementierung von VS Code: xterm.js, node-pty, Terminal-Tabs, Splits, Profile,
Shell-Integration, terminal-suggest und das Einstellungssystem. Gegenüber VS Code sind nur wenige
Stellen angepasst (scharfe Schrift über den DOM-Renderer, Vektor-Zeichen für Block- und
Rahmenzeichen, Bild-Addon auch ohne WebGL); siehe [Schriftbild](#schriftbild) und
[Bilder](#bilder-sixel-iterm-kitty).

Die App ist ausschließlich ein Terminal: Editor, Sidebar, Activity Bar, Secondary Side Bar,
Status Bar und Menüleiste sind dauerhaft ausgeblendet; das Terminal-Panel füllt das gesamte
Fenster. Wird das letzte Terminal geschlossen, beendet sich die App.

## Aufbau

- `src/vs/workbench/contrib/vsterm/` – die einzige eigene Workbench-Erweiterung:
  - `browser/vsterm.contribution.ts`: Terminal-only-Standardwerte, Layout-Erzwingung,
    Fokus auf das erste Terminal, Schließen des Fensters beim letzten Terminal.
  - `browser/media/vsterm.css`: blendet die Panel-Kopfzeilen-Bestandteile aus, die kein
    Terminal braucht (View-Switcher, Maximieren/Schließen), setzt das Windows-Terminal-Icon
    in die Titlebar und dockt das Terminal-Raster bündig an den linken und unteren Fensterrand
    (ohne Kartenabstand, Rahmen und 20px-Gutter).
  - `browser/media/terminal-icon.png`: Titlebar-Icon (offizielles Windows-Terminal-Icon).
- `product.json` – auf Terminal umbenannt (`terminal`, Datenordner `.terminal`, `.terminal-shared`,
  URL-Protokoll `terminal`, AppUserModelId `Terminal.Terminal`).
- `resources/win32/code.ico`, `code_150x150.png`, `code_70x70.png` – App-Icons mit dem
  Windows-Terminal-Icon (erzeugt mit `vsterm/make-icons.ps1` aus `terminal-icon.png`, für die
  ICO-Größen mit den offiziellen Target-Size-Assets von Windows Terminal).
- `vsterm/xterm/` – Fork-Patch für xterm.js: Der DOM-Renderer zeichnet Box-Drawing-, Block- und
  Powerline-Zeichen als zellfüllende Vektor-Masken (wie die Custom-Glyphs des WebGL-Renderers).
  `build.mjs` baut das gepatchte `xterm.js` aus dem xterm-Quellpaket in `node_modules` plus den
  Dateien unter `vsterm/xterm/src/`.
- `vsterm/` – Build-, Paket- und Testskripte (nicht Teil der App-Logik).

## Voraussetzungen

- Windows x64, Node.js, pnpm
- Installiertes VS Code mit exakt demselben Commit (`5333c1dd67`). Ohne C++-Toolchain werden
  die vorgebauten nativen Module (node-pty, spdlog, …) und `node_modules.asar` aus dieser
  Installation übernommen (gleiche ABI). Der Pfad lässt sich über `TERMINAL_VSCODE_APP` setzen.

## Entwickeln

```powershell
pnpm install --ignore-scripts --frozen-lockfile   # nur falls node_modules fehlt
node vsterm/sync-native.mjs                        # native Module aus installiertem VS Code
node vsterm/xterm/build.mjs                        # gepatchtes xterm.js bauen/installieren
node build/next/build-fast.ts --client-only        # Dev-Build nach out/
.\vsterm\run-dev.ps1 -ExtraArgs '--remote-debugging-port=9222'
.\vsterm\stop-dev.ps1
```

## Paket bauen

```powershell
node build/next/index.ts bundle --minify --nls     # Produktions-Bundle nach out-vscode/
node vsterm/package.mjs                            # baut xterm.js und erzeugt ..\dist\Terminal\
..\dist\Terminal\Terminal.exe
```

`vsterm/package.mjs` kombiniert das Produktions-Bundle (`out-vscode` ohne Source Maps und ohne
das nicht benötigte Sessions-Fenster) mit der Electron-Laufzeit aus `.build/electron`, den
vorgebauten Node-Modulen und den benötigten Built-in-Extensions (`terminal-suggest`,
`theme-defaults`, `theme-modern-icons`, `theme-seti`) zu einem klassischen VS-Code-Layout
ohne Installer. `Terminal.exe` wird per `rcedit` gebrandet. Vorher baut es das gepatchte
`xterm.js` über `vsterm/xterm/build.mjs` und kopiert es entpackt nach
`resources/app/node_modules/@xterm/xterm/lib/xterm.js`; `terminalInstance.ts` lädt es direkt von
dort (statt aus `node_modules.asar`).

## Testen

`vsterm/run-pkg.ps1` startet das gebaute Paket mit temporärem Profil und optionalem
Remote-Debugging-Port. Die CDP-Helfer (`cdp.mjs`, `click.mjs`, `type.mjs`,
`cdp-console.mjs`, `screenshot.ps1`) prüfen das laufende Fenster (Terminal-E/A, neue Tabs,
Splits, Beenden).

## Profil und Einstellungen

Benutzerdaten liegen unter `%APPDATA%\Terminal`, Erweiterungen unter `%USERPROFILE%\.terminal`,
geteilte Daten unter `%USERPROFILE%\.terminal-shared`. Alle Terminal-Einstellungen von VS Code
(`terminal.integrated.*`) funktionieren unverändert; Terminal setzt lediglich passende
Standardwerte.

## Schriftbild

Terminal rendert standardmäßig über den DOM-Renderer (`terminal.integrated.gpuAcceleration: "off"`),
weil xterm.js im WebGL-Renderer Text nur grau ohne ClearType-Subpixelglättung zeichnet, was unter
Windows unscharf wirkt. Zusätzlich liegt der Stacking-Context für das Terminal nicht mehr auf
`.xterm-screen`, sondern auf `.xterm-scrollable-element` (`terminal.css`): `.xterm-screen` hatte
`z-index: 31` bei transparentem Hintergrund, wodurch Chromium die LCD-Subpixelglättung für den
gesamten Terminaltext abschaltet. Wer den WebGL-Renderer bevorzugt, kann
`terminal.integrated.gpuAcceleration` auf `"auto"` oder `"on"` stellen; der Text wird dann wieder
grau geglättet.

Der DOM-Renderer zeichnet Box-Drawing-Zeichen (U+2500–U+257F), Block-Elemente (U+2580–U+259F,
außer den Schattierungszeichen U+2591–U+2593) und Powerline-Separatoren (U+E0B0–U+E0B7) als
zellfüllende SVG-Masken mit derselben Geometrie wie die Custom-Glyphs des WebGL-Renderers
(`vsterm/xterm/`). Dadurch füllen diese Zeichen ihre Zelle unabhängig von der Schrift-Hinted-Höhe
– etwa bei Fenster-Zoom (`Ctrl+-`/`Ctrl+=`, zurücksetzen mit `Ctrl+Num0`, fraktionaler
Device-Pixel-Ratio) oder Windows-Anzeigeskalierung – und es entstehen keine Lücken mehr zwischen
Zeilen in Scrollbars, Trennlinien und Rahmen.

`Ctrl+-`/`Ctrl+=` ist der Seiten-Zoom des Workbench-Fensters (Chromium-Zoom): Die gesamte
Oberfläche und damit auch die Schrift werden physisch kleiner bzw. größer; Schriftfamilie,
Schriftschnitt und `terminal.integrated.fontSize` bleiben unverändert, und das Terminal misst
Zeilen/Spalten neu. Die Terminal-Schriftgröße selbst ändern die separaten Befehle
„Increase/Decrease/Reset Font Size" (bzw. `Ctrl+Mausrad`), die `terminal.integrated.fontSize`
anpassen. Beim Hinauszoomen wirkt Text durch die kleinere Geräte-Pixelgröße und das
ClearType-Hinting leichter/dünner, obwohl die Schriftart gleich bleibt.

Die Masken sind auf ganze Geräte-Pixel ausgelegt: Das Overlay-Rechteck einer Zelle und die
SVG-Maske sind so groß wie die aufgerundete Zellbreite bzw. Zellhöhe in Geräte-Pixeln (die
Zeilenhöhe wird vorher auf Chromiums 1/64-Geräte-Pixel-Layoutraster quantisiert), und die
`viewBox` verwendet Geräte-Pixel als Einheit. Chromium rastert Masken-Kacheln auf einem ganzen
Geräte-Pixel-Raster und rundet den Kachelursprung; ein Boxmaß mit fraktionalen Geräte-Pixeln
würde die Kachel stattdessen strecken und Linien je nach Spalte abwechselnd 1 oder 2 Pixel dick
zeichnen. Deshalb werden geradlinige Rahmenlinien in ganzzahlige, gefüllte Rechtecke auf dem
Kachelraster umgewandelt: Die Linienstärke ist `max(1, round(Strichstärke * DPR))` Geräte-Pixel,
an Ecken/Abzweigungen werden die Segmente um die halbe Stärke verlängert (Gehrung), freie Enden
bleiben bündig, und Segmente, die den Zellrand berühren, reichen bis an die volle Kachelkante,
damit benachbarte Zeilen und Spalten ohne Lücke überlappen. Block-Elemente werden in Achtel-
Rasterung auf die ganze Kachelgröße gerundet, sodass auch vollflächige Blöcke und Scrollbar-Daumen
über Zellgrenzen hinweg geschlossen bleiben. Kurven und Powerline-Formen bleiben antialiasing-
Pfade in Geräte-Pixel-Koordinaten. Jede Zelle wird über `left: var(--xterm-custom-glyph-x)` direkt
an der Zeile verankert (nicht am Inline-Span), weil Chromium Inline-Layout auf 1/64 CSS-Pixel
quantisiert und sonst gleiche Spalten von Zeile zu Zeile wandern. Der Kachelursprung kann durch
das Runden auf Geräte-Pixel um weniger als ein Pixel von der exakten fraktionalen Zellposition
abweichen; Linienstärke und Ausrichtung über alle Zeilen und Spalten bleiben dabei konstant.

## Bilder (Sixel, iTerm, Kitty)

Sixel-, iTerm-Inline- und Kitty-Grafiken sind standardmäßig aktiv
(`terminal.integrated.enableImages: true` und `terminal.integrated.windowsUseConptyDll: true`).
Das xterm.js-Bild-Addon zeichnet die Bilder in Canvas-Ebenen über dem Terminal und funktioniert
mit dem DOM-Renderer (Standard) genauso wie mit dem WebGL-Renderer; der Text behält dabei
ClearType. Unter Windows reicht die mitgelieferte `conpty.dll` die Grafik-Sequenzen durch,
während die Inbox-ConPTY-Version sie entfernt. `terminal.integrated.enableImages` lässt sich zur
Laufzeit umschalten, das Bild-Addon wird dann geladen bzw. entladen.
