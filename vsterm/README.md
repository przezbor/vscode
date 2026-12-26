# VSTerm

VSTerm ist ein eigenständiger Windows-Terminal-Client auf Basis des echten VS-Code-Terminals.
Der Fork (`vsterm/fork`) basiert auf VS Code 1.151.1 (Commit `5333c1dd67`) und nutzt die
unveränderte Terminal-Implementierung von VS Code: xterm.js, node-pty, Terminal-Tabs, Splits,
Profile, Shell-Integration, terminal-suggest und das Einstellungssystem.

Die App ist ausschließlich ein Terminal: Editor, Sidebar, Activity Bar, Secondary Side Bar,
Status Bar und Menüleiste sind dauerhaft ausgeblendet; das Terminal-Panel füllt das gesamte
Fenster. Wird das letzte Terminal geschlossen, beendet sich die App.

## Aufbau

- `src/vs/workbench/contrib/vsterm/` – die einzige eigene Workbench-Erweiterung:
  - `browser/vsterm.contribution.ts`: Terminal-only-Standardwerte, Layout-Erzwingung,
    Fokus auf das erste Terminal, Schließen des Fensters beim letzten Terminal.
  - `browser/media/vsterm.css`: blendet die Panel-Kopfzeilen-Bestandteile aus, die kein
    Terminal braucht (View-Switcher, Maximieren/Schließen), und setzt das VSTerm-Icon in die
    Titlebar.
  - `browser/media/vsterm-icon.svg`: Titlebar-Icon.
- `product.json` – auf VSTerm umbenannt (`vsterm`, Datenordner `.vsterm`, `.vsterm-shared`,
  URL-Protokoll `vsterm`, AppUserModelId `VSTerm.VSTerm`).
- `resources/win32/code.ico`, `code_150x150.png`, `code_70x70.png`, `vsterm_512x512.png` –
  generierte App-Icons (erzeugt mit `vsterm/make-icons.ps1`).
- `vsterm/` – Build-, Paket- und Testskripte (nicht Teil der App-Logik).

## Voraussetzungen

- Windows x64, Node.js, pnpm
- Installiertes VS Code mit exakt demselben Commit (`5333c1dd67`). Ohne C++-Toolchain werden
  die vorgebauten nativen Module (node-pty, spdlog, …) und `node_modules.asar` aus dieser
  Installation übernommen (gleiche ABI). Der Pfad lässt sich über `VSTERM_VSCODE_APP` setzen.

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
node vsterm/package.mjs                            # erzeugt ..\dist\VSTerm\
..\dist\VSTerm\VSTerm.exe
```

`vsterm/package.mjs` kombiniert das Produktions-Bundle (`out-vscode` ohne Source Maps und ohne
das nicht benötigte Sessions-Fenster) mit der Electron-Laufzeit aus `.build/electron`, den
vorgebauten Node-Modulen und den benötigten Built-in-Extensions (`terminal-suggest`,
`theme-defaults`, `theme-modern-icons`, `theme-seti`) zu einem klassischen VS-Code-Layout
ohne Installer. `VSTerm.exe` wird per `rcedit` gebrandet.

## Testen

`vsterm/run-pkg.ps1` startet das gebaute Paket mit temporärem Profil und optionalem
Remote-Debugging-Port. Die CDP-Helfer (`cdp.mjs`, `click.mjs`, `type.mjs`,
`cdp-console.mjs`, `screenshot.ps1`) prüfen das laufende Fenster (Terminal-E/A, neue Tabs,
Splits, Beenden).

## Profil und Einstellungen

Benutzerdaten liegen unter `%APPDATA%\vsterm`, Erweiterungen unter `%USERPROFILE%\.vsterm`,
geteilte Daten unter `%USERPROFILE%\.vsterm-shared`. Alle Terminal-Einstellungen von VS Code
(`terminal.integrated.*`) funktionieren unverändert; VSTerm setzt lediglich passende
Standardwerte.
