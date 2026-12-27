# Terminal

Terminal ist ein eigenständiger Windows-Terminal-Client auf Basis des echten VS-Code-Terminals.
Der Fork (`vsterm/fork`) basiert auf VS Code 1.151.1 (Commit `5333c1dd67`) und nutzt die
Terminal-Implementierung von VS Code: xterm.js, node-pty, Terminal-Tabs, Splits, Profile,
Shell-Integration, terminal-suggest und das Einstellungssystem. Gegenüber VS Code sind nur wenige
Stellen angepasst (scharfe Schrift über den DOM-Renderer, Bild-Addon auch ohne WebGL); siehe
[Schriftbild](#schriftbild) und [Bilder](#bilder-sixel-iterm-kitty).

Die App ist ausschließlich ein Terminal: Editor, Sidebar, Activity Bar, Secondary Side Bar,
Status Bar und Menüleiste sind dauerhaft ausgeblendet; das Terminal-Panel füllt das gesamte
Fenster. Wird das letzte Terminal geschlossen, beendet sich die App.

## Aufbau

- `src/vs/workbench/contrib/vsterm/` – die einzige eigene Workbench-Erweiterung:
  - `browser/vsterm.contribution.ts`: Terminal-only-Standardwerte, Layout-Erzwingung,
    Fokus auf das erste Terminal, Schließen des Fensters beim letzten Terminal.
  - `browser/media/vsterm.css`: blendet die Panel-Kopfzeilen-Bestandteile aus, die kein
    Terminal braucht (View-Switcher, Maximieren/Schließen), und setzt das Windows-Terminal-Icon
    in die Titlebar.
  - `browser/media/terminal-icon.png`: Titlebar-Icon (offizielles Windows-Terminal-Icon).
- `product.json` – auf Terminal umbenannt (`terminal`, Datenordner `.terminal`, `.terminal-shared`,
  URL-Protokoll `terminal`, AppUserModelId `Terminal.Terminal`).
- `resources/win32/code.ico`, `code_150x150.png`, `code_70x70.png` – App-Icons mit dem
  Windows-Terminal-Icon (erzeugt mit `vsterm/make-icons.ps1` aus `terminal-icon.png`, für die
  ICO-Größen mit den offiziellen Target-Size-Assets von Windows Terminal).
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
node build/next/build-fast.ts --client-only        # Dev-Build nach out/
.\vsterm\run-dev.ps1 -ExtraArgs '--remote-debugging-port=9222'
.\vsterm\stop-dev.ps1
```

## Paket bauen

```powershell
node build/next/index.ts bundle --minify --nls     # Produktions-Bundle nach out-vscode/
node vsterm/package.mjs                            # erzeugt ..\dist\Terminal\
..\dist\Terminal\Terminal.exe
```

`vsterm/package.mjs` kombiniert das Produktions-Bundle (`out-vscode` ohne Source Maps und ohne
das nicht benötigte Sessions-Fenster) mit der Electron-Laufzeit aus `.build/electron`, den
vorgebauten Node-Modulen und den benötigten Built-in-Extensions (`terminal-suggest`,
`theme-defaults`, `theme-modern-icons`, `theme-seti`) zu einem klassischen VS-Code-Layout
ohne Installer. `Terminal.exe` wird per `rcedit` gebrandet.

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

## Bilder (Sixel, iTerm, Kitty)

Sixel-, iTerm-Inline- und Kitty-Grafiken sind standardmäßig aktiv
(`terminal.integrated.enableImages: true` und `terminal.integrated.windowsUseConptyDll: true`).
Das xterm.js-Bild-Addon zeichnet die Bilder in Canvas-Ebenen über dem Terminal und funktioniert
mit dem DOM-Renderer (Standard) genauso wie mit dem WebGL-Renderer; der Text behält dabei
ClearType. Unter Windows reicht die mitgelieferte `conpty.dll` die Grafik-Sequenzen durch,
während die Inbox-ConPTY-Version sie entfernt. `terminal.integrated.enableImages` lässt sich zur
Laufzeit umschalten, das Bild-Addon wird dann geladen bzw. entladen.
