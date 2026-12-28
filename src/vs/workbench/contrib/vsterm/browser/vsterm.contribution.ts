/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { TerminalCommandId } from '../../terminal/common/terminal.js';
import './media/vsterm.css';

// Defaults for the standalone terminal app. These are regular default values, so they can still
// be overridden by the user in their settings.
const vstermConfigurationDefaults = {
	// Terminal-only layout: no editor, sidebar, activity bar, secondary side bar or status bar.
	'workbench.startupEditor': 'none',
	'workbench.activityBar.location': 'hidden',
	'workbench.statusBar.visible': false,
	'workbench.secondarySideBar.defaultVisibility': 'hidden',
	'workbench.panel.defaultLocation': 'bottom',
	'workbench.panel.opensMaximized': 'always',
	'workbench.layoutControl.enabled': false,
	'window.commandCenter': false,
	'window.menuBarVisibility': 'hidden',
	'window.enableMenuBarMnemonics': false,

	// Terminal tabs and behavior.
	'terminal.integrated.defaultLocation': 'view',
	'terminal.integrated.tabs.enabled': true,
	'terminal.integrated.tabs.hideCondition': 'singleTerminal',
	'terminal.integrated.tabs.showActions': 'always',
	'terminal.integrated.hideOnStartup': 'never',
	'terminal.integrated.hideOnLastClosed': false,
	// The first-run hint points at a VS Code onboarding feature; keep the prompt clean instead.
	'terminal.integrated.initialHint': false,

	// Image support (Sixel and Kitty graphics; iTerm2 inline images are intentionally disabled so
	// OSC 1337 stays available for shell integration). The image addon draws its canvas layers on
	// top of the DOM renderer, so images work without WebGL. On Windows the newer ConPTY DLL
	// shipped with the app is needed to pass the graphics sequences through.
	//
	// GPU acceleration stays off by default: the DOM renderer draws text with ClearType subpixel
	// antialiasing, which keeps the terminal crisp on Windows, while the WebGL renderer only
	// produces grayscale antialiasing. "auto"/"on" can still be selected in the settings.
	'terminal.integrated.enableImages': true,
	'terminal.integrated.gpuAcceleration': 'off',
	'terminal.integrated.windowsUseConptyDll': true,

	// Keep the app focused on the terminal: no AI features, welcome page, trust or update prompts.
	'chat.disableAIFeatures': true,
	'workbench.welcomePage.walkthroughs.openOnInstall': false,
	'workbench.tips.enabled': false,
	'security.workspace.trust.enabled': false,
	'update.mode': 'none',
	'update.showReleaseNotes': false,
	'telemetry.telemetryLevel': 'off'
};

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerDefaultConfigurations([{
	source: 'vsterm',
	overrides: vstermConfigurationDefaults
}]);

/**
 * Turns the workbench into a terminal-only application: the terminal panel fills the whole window
 * and all other workbench parts stay hidden.
 */
export class VSTermWorkbenchContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'vsterm.workbench';

	private _shuttingDown = false;
	private _enforceScheduled = false;

	constructor(
		@IWorkbenchLayoutService private readonly _layoutService: IWorkbenchLayoutService,
		@ICommandService private readonly _commandService: ICommandService,
		@ITerminalService private readonly _terminalService: ITerminalService,
		@ILifecycleService private readonly _lifecycleService: ILifecycleService,
		@IConfigurationService private readonly _configurationService: IConfigurationService
	) {
		super();

		this._register(this._lifecycleService.onWillShutdown(() => this._shuttingDown = true));
		this._init();
	}

	private async _init(): Promise<void> {
		await this._lifecycleService.when(LifecyclePhase.Restored);

		this._applyTerminalOnlyLayout();

		// Enforce the layout whenever something tries to show another part or hide the panel.
		this._register(this._layoutService.onDidChangePartVisibility(() => this._scheduleEnforceLayout()));
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('workbench.statusBar.visible') && this._configurationService.getValue('workbench.statusBar.visible') !== false) {
				this._scheduleEnforceLayout();
			}
		}));

		this._registerTerminalLifecycle();

		// Make sure there is an active terminal and give it the keyboard focus. When the panel becomes
		// visible the terminal view creates the initial terminal itself, so wait for it to appear
		// instead of triggering a second creation through the focus command.
		await this._waitForTerminalInstance();
		await this._commandService.executeCommand(TerminalCommandId.Focus);
	}

	private _waitForTerminalInstance(): Promise<void> {
		if (this._terminalService.instances.length > 0) {
			return Promise.resolve();
		}
		return new Promise<void>(resolve => {
			const listener = this._terminalService.onDidChangeInstances(() => {
				if (this._terminalService.instances.length > 0) {
					listener.dispose();
					resolve();
				}
			});
			this._register(listener);
		});
	}

	private _applyTerminalOnlyLayout(): void {
		if (this._shuttingDown) {
			return;
		}

		const layout = this._layoutService;
		if (layout.isVisible(Parts.BANNER_PART)) {
			layout.setPartHidden(true, Parts.BANNER_PART);
		}
		if (layout.isVisible(Parts.ACTIVITYBAR_PART)) {
			layout.setPartHidden(true, Parts.ACTIVITYBAR_PART);
		}
		if (layout.isVisible(Parts.SIDEBAR_PART)) {
			layout.setPartHidden(true, Parts.SIDEBAR_PART);
		}
		if (layout.isVisible(Parts.AUXILIARYBAR_PART)) {
			layout.setPartHidden(true, Parts.AUXILIARYBAR_PART);
		}
		if (layout.isVisible(Parts.CHAT_PART)) {
			layout.setPartHidden(true, Parts.CHAT_PART);
		}
		if (!layout.isVisible(Parts.PANEL_PART)) {
			layout.setPartHidden(false, Parts.PANEL_PART);
		}
		if (layout.isVisible(Parts.EDITOR_PART)) {
			// Maximizing the panel hides the editor part and makes the panel fill the window.
			layout.toggleMaximizedPanel();
		}
		if (this._configurationService.getValue('workbench.statusBar.visible') !== false) {
			this._configurationService.updateValue('workbench.statusBar.visible', false);
		}
	}

	private _scheduleEnforceLayout(): void {
		if (this._enforceScheduled || this._shuttingDown) {
			return;
		}
		this._enforceScheduled = true;
		queueMicrotask(() => {
			this._enforceScheduled = false;
			this._applyTerminalOnlyLayout();
		});
	}

	private _registerTerminalLifecycle(): void {
		let hadInstances = this._terminalService.instances.length > 0;
		this._register(this._terminalService.onDidChangeInstances(() => {
			const count = this._terminalService.instances.length;
			if (count > 0) {
				hadInstances = true;
				return;
			}
			if (hadInstances && !this._shuttingDown) {
				// The last terminal was closed, a terminal app has nothing left to show.
				hadInstances = false;
				this._commandService.executeCommand('workbench.action.closeWindow');
			}
		}));
	}
}

registerWorkbenchContribution2(VSTermWorkbenchContribution.ID, VSTermWorkbenchContribution, WorkbenchPhase.BlockStartup);
