/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ImageAddon as ImageAddonType } from '@xterm/addon-image';
import type { ITerminalOptions, Terminal } from '@xterm/xterm';
import { strictEqual } from 'assert';
import { importAMDNodeModule } from '../../../../../../amdX.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';

// 2x2 PNG: red, green / blue, white.
const PNG_2X2 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP4z8DwHwxBBAgAAErHCfe6lpIlAAAAAElFTkSuQmCC';

interface ITestPlacement {
	kittyId: number;
	kittyPlacementId: number;
	key: number;
	col: number;
	cols: number;
	rows: number;
	layer: string;
	zIndex: number;
	marker: { line: number } | undefined;
}

suite('ImageAddon protocols', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let TerminalCtor: typeof Terminal;
	let ImageAddonCtor: typeof ImageAddonType;

	setup(async () => {
		TerminalCtor = (await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js')).Terminal;
		ImageAddonCtor = (await importAMDNodeModule<typeof import('@xterm/addon-image')>('@xterm/addon-image', 'lib/addon-image.js')).ImageAddon;
	});

	function createTerminal(options?: ITerminalOptions): { terminal: Terminal; addon: ImageAddonType } {
		const terminal = store.add(new TerminalCtor({ cols: 40, rows: 10, ...options }));
		const container = document.createElement('div');
		document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		terminal.open(container);
		const addon = new ImageAddonCtor({ iipSupport: false, sixelSupport: true, kittySupport: true });
		terminal.loadAddon(addon);
		return { terminal, addon };
	}

	function nextImageAdded(addon: ImageAddonType, label = ''): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			let timer: ReturnType<typeof setTimeout>;
			const disposable = addon.onImageAdded(() => {
				clearTimeout(timer);
				disposable.dispose();
				resolve();
			});
			timer = setTimeout(() => {
				disposable.dispose();
				reject(new Error(`Timed out waiting for image ${label}`));
			}, 2000);
		});
	}

	function write(terminal: Terminal, data: string): Promise<void> {
		return new Promise<void>(resolve => terminal.write(data, resolve));
	}

	async function writePlacement(terminal: Terminal, addon: ImageAddonType, data: string, label = ''): Promise<void> {
		const added = nextImageAdded(addon, label);
		terminal.write(data);
		await added;
		await write(terminal, '');
	}

	function getPlacements(addon: ImageAddonType): ITestPlacement[] {
		return (addon as unknown as { _storage: { getPlacements(): ITestPlacement[] } })._storage.getPlacements();
	}

	function firstPixel(image: HTMLCanvasElement | undefined): number[] | undefined {
		return image?.getContext('2d')?.getImageData(0, 0, 1, 1).data ? Array.from(image.getContext('2d')!.getImageData(0, 0, 1, 1).data) : undefined;
	}

	test('decodes the first sixel image while the decoder initializes lazily', async () => {
		const { terminal, addon } = createTerminal();
		const added = nextImageAdded(addon);
		// Red palette entry, two '~' full-height columns -> 2x6 pixels.
		terminal.write('\x1bPq#0;2;100;0;0#0~~\x1b\\');
		await added;

		const image = addon.getImageAtBufferCell(0, 0);
		strictEqual(image?.width, 2);
		strictEqual(image?.height, 6);
	});

	test('decodes a PNG kitty image with crop and scale in one placement', async () => {
		const { terminal, addon } = createTerminal();
		// 2x2 PNG: red, green / blue, white. Cropping the bottom-right pixel and scaling it to 4x4 cells
		// exercises the merged crop+resize createImageBitmap call.
		const added = nextImageAdded(addon);
		terminal.write(`\x1b_Ga=T,f=100,x=1,y=1,w=1,h=1,c=4,r=4;${PNG_2X2}\x1b\\`);
		await added;

		const image = addon.getImageAtBufferCell(0, 0);
		strictEqual((image?.width ?? 0) > 1, true);
		strictEqual((image?.height ?? 0) > 1, true);
		const pixel = image?.getContext('2d')?.getImageData(0, 0, 1, 1).data;
		strictEqual(pixel?.[0], 255);
		strictEqual(pixel?.[1], 255);
		strictEqual(pixel?.[2], 255);
		strictEqual(pixel?.[3], 255);
	});

	test('keeps kitty placements visible across cell writes, re-placement and deletes', async () => {
		const { terminal, addon } = createTerminal();
		// OpenTUI sequence: transmit a PNG without displaying it, then place it with C=1 and a
		// negative z-index (in the upper half of the int32 range).
		await write(terminal, `\x1b_Ga=t,f=100,i=1,q=2;${PNG_2X2}\x1b\\`);
		strictEqual(getPlacements(addon).length, 0);

		await writePlacement(terminal, addon, '\x1b[2;3H\x1b_Ga=p,i=1,p=1,c=4,r=4,x=1,y=1,w=1,h=1,C=1,z=-1073741823,q=2\x1b\\');

		strictEqual(getPlacements(addon).length, 1);
		const placement = getPlacements(addon)[0];
		strictEqual(placement.col, 2);
		strictEqual(placement.layer, 'bottom');
		strictEqual(placement.zIndex, -1073741823);
		strictEqual(placement.marker?.line, 1);
		strictEqual(terminal.buffer.active.cursorX, 2);
		strictEqual(terminal.buffer.active.cursorY, 1);
		let pixel = firstPixel(addon.getImageAtBufferCell(2, 1));
		strictEqual(pixel?.[0], 255);
		strictEqual(pixel?.[1], 255);
		strictEqual(pixel?.[2], 255);
		strictEqual(pixel?.[3], 255);
		strictEqual(addon.getImageAtBufferCell(6, 1), undefined);

		// Writing spaces / ANSI reset over the covered cells must not remove the placement.
		await write(terminal, '\x1b[2;3H\x1b[0m        ');
		pixel = firstPixel(addon.getImageAtBufferCell(2, 1));
		strictEqual(pixel?.[0], 255);
		strictEqual(pixel?.[1], 255);
		strictEqual(pixel?.[2], 255);

		// d=i with p deletes only the placement, stored data stays for re-display.
		await write(terminal, '\x1b_Ga=d,d=i,i=1,p=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 0);
		strictEqual(addon.getImageAtBufferCell(2, 1), undefined);

		await writePlacement(terminal, addon, '\x1b[2;3H\x1b_Ga=p,i=1,p=1,c=4,r=4,x=1,y=1,w=1,h=1,C=1,z=-1073741823,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 1);
		strictEqual(firstPixel(addon.getImageAtBufferCell(2, 1))?.[0], 255);

		// A second placement of the same image reuses the cached bitmap. p=0 creates a distinct
		// anonymous placement instead of replacing the previous one.
		await writePlacement(terminal, addon, '\x1b[2;8H\x1b_Ga=p,i=1,p=0,c=2,r=2,x=0,y=0,w=1,h=1,C=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 2);
		pixel = firstPixel(addon.getImageAtBufferCell(7, 1));
		strictEqual(pixel?.[0], 255);
		strictEqual(pixel?.[1], 0);
		strictEqual(pixel?.[2], 0);
		// C=1 leaves the cursor at the placement anchor.
		strictEqual(terminal.buffer.active.cursorX, 7);
		strictEqual(terminal.buffer.active.cursorY, 1);

		// d=I removes all placements and frees the image data.
		await write(terminal, '\x1b_Ga=d,d=I,i=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 0);
		strictEqual(addon.getImageAtBufferCell(2, 1), undefined);
		strictEqual(addon.getImageAtBufferCell(7, 1), undefined);
		// Without stored data a placement command has no effect.
		await write(terminal, '\x1b[2;3H\x1b_Ga=p,i=1,p=1,c=4,r=4,C=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 0);
		strictEqual(addon.getImageAtBufferCell(2, 1), undefined);
	});

	test('moves the cursor unless C=1 and supports multiple placements per image', async () => {
		const { terminal, addon } = createTerminal();
		await write(terminal, `\x1b_Ga=t,f=100,i=2,q=2;${PNG_2X2}\x1b\\`);

		// C omitted: cursor moves right by cols and down by rows.
		await writePlacement(terminal, addon, '\x1b[1;3H\x1b_Ga=p,i=2,p=1,c=4,r=2,q=2\x1b\\');
		strictEqual(terminal.buffer.active.cursorX, 6);
		strictEqual(terminal.buffer.active.cursorY, 2);
		strictEqual(firstPixel(addon.getImageAtBufferCell(2, 0))?.[0], 255);

		// Same image, a second positive placement id at another anchor and with a white crop.
		await writePlacement(terminal, addon, '\x1b[5;1H\x1b_Ga=p,i=2,p=2,c=2,r=2,x=1,y=1,w=1,h=1,C=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 2);
		const pixel = firstPixel(addon.getImageAtBufferCell(0, 4));
		strictEqual(pixel?.[0], 255);
		strictEqual(pixel?.[1], 255);
		strictEqual(pixel?.[2], 255);

		// Same positive placement id replaces the previous placement at that id.
		await writePlacement(terminal, addon, '\x1b[8;1H\x1b_Ga=p,i=2,p=2,c=2,r=2,x=0,y=0,w=1,h=1,C=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 2);
		strictEqual(addon.getImageAtBufferCell(0, 4), undefined);
		const replacedPixel = firstPixel(addon.getImageAtBufferCell(0, 7));
		strictEqual(replacedPixel?.[0], 255);
		strictEqual(replacedPixel?.[1], 0);
		strictEqual(replacedPixel?.[2], 0);
	});

	test('anchors kitty placements to buffer markers and removes them when scrolled out', async () => {
		const { terminal, addon } = createTerminal({ scrollback: 5 });
		await write(terminal, `\x1b_Ga=t,f=100,i=3,q=2;${PNG_2X2}\x1b\\`);
		await writePlacement(terminal, addon, '\x1b[2;1H\x1b_Ga=p,i=3,p=1,c=2,r=2,C=1,q=2\x1b\\');
		strictEqual(getPlacements(addon)[0].marker?.line, 1);
		strictEqual(!!addon.getImageAtBufferCell(0, 1), true);

		// Six line feeds push one line out of the scrollback: the marker moves from line 1 to 0.
		await write(terminal, '\x1b[10;1H\n\n\n\n\n\n');
		strictEqual(getPlacements(addon).length, 1);
		strictEqual(getPlacements(addon)[0].marker?.line, 0);
		strictEqual(!!addon.getImageAtBufferCell(0, 0), true);

		// One more line feed trims the marker's line; the placement is disposed.
		await write(terminal, '\n');
		strictEqual(getPlacements(addon).length, 0);
		strictEqual(addon.getImageAtBufferCell(0, 0), undefined);
	});

	test('hides normal placements in the alternate buffer and wipes alternate placements', async () => {
		const { terminal, addon } = createTerminal();
		await write(terminal, `\x1b_Ga=t,f=100,i=4,q=2;${PNG_2X2}\x1b\\`);
		await writePlacement(terminal, addon, '\x1b[1;1H\x1b_Ga=p,i=4,p=1,c=2,r=2,C=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 1);
		strictEqual(!!addon.getImageAtBufferCell(0, 0), true);

		// Switch to the alternate screen: the normal placement stays alive but is not active.
		await write(terminal, '\x1b[?1049h');
		strictEqual(terminal.buffer.active.type, 'alternate');
		strictEqual(getPlacements(addon).length, 1);
		strictEqual(addon.getImageAtBufferCell(0, 0), undefined);

		// A placement created in the alternate buffer is visible there.
		await writePlacement(terminal, addon, '\x1b[2;2H\x1b_Ga=p,i=4,p=2,c=2,r=2,C=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 2);
		strictEqual(!!addon.getImageAtBufferCell(1, 1), true);

		// Leaving the alternate screen wipes alternate placements and restores the normal one.
		await write(terminal, '\x1b[?1049l');
		strictEqual(terminal.buffer.active.type, 'normal');
		strictEqual(getPlacements(addon).length, 1);
		strictEqual(getPlacements(addon)[0].kittyPlacementId, 1);
		strictEqual(addon.getImageAtBufferCell(2, 2), undefined);
		strictEqual(!!addon.getImageAtBufferCell(0, 0), true);
	});

	test('re-transmitting a kitty image id replaces data and placements', async () => {
		const { terminal, addon } = createTerminal();
		await write(terminal, `\x1b_Ga=t,f=100,i=7,q=2;${PNG_2X2}\x1b\\`);
		await writePlacement(terminal, addon, '\x1b[1;1H\x1b_Ga=p,i=7,p=1,c=2,r=2,C=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 1);
		strictEqual(!!addon.getImageAtBufferCell(0, 0), true);

		// Re-transmitting the same id removes old placements and replaces the stored bitmap.
		await write(terminal, `\x1b_Ga=t,f=100,i=7,q=2;${PNG_2X2}\x1b\\`);
		strictEqual(getPlacements(addon).length, 0);
		strictEqual(addon.getImageAtBufferCell(0, 0), undefined);

		await writePlacement(terminal, addon, '\x1b[1;1H\x1b_Ga=p,i=7,p=1,c=2,r=2,x=0,y=0,w=1,h=1,C=1,q=2\x1b\\');
		const pixel = firstPixel(addon.getImageAtBufferCell(0, 0));
		strictEqual(pixel?.[0], 255);
		strictEqual(pixel?.[1], 0);
		strictEqual(pixel?.[2], 0);
	});

	test('implements kitty delete selectors', async () => {
		const { terminal, addon } = createTerminal();
		await write(terminal, `\x1b_Ga=t,f=100,i=10,q=2;${PNG_2X2}\x1b\\`);
		await writePlacement(terminal, addon, '\x1b[1;1H\x1b_Ga=p,i=10,p=1,c=2,r=2,C=1,q=2\x1b\\', 'p1');
		await writePlacement(terminal, addon, '\x1b[1;6H\x1b_Ga=p,i=10,p=2,c=2,r=2,C=1,q=2\x1b\\', 'p2');
		await writePlacement(terminal, addon, '\x1b[5;1H\x1b_Ga=p,i=10,p=3,c=2,r=2,C=1,q=2\x1b\\', 'p3');
		strictEqual(getPlacements(addon).length, 3);

		// d=i,i=10,p=2 removes only the placement with that placement id.
		await write(terminal, '\x1b_Ga=d,d=i,i=10,p=2\x1b\\');
		strictEqual(getPlacements(addon).map(p => p.kittyPlacementId).join(','), '1,3');

		// d=y,y=5 removes placements intersecting row 5 (1-based).
		await write(terminal, '\x1b_Ga=d,d=y,y=5\x1b\\');
		strictEqual(getPlacements(addon).map(p => p.kittyPlacementId).join(','), '1');

		// Add another placement and delete it with the z selector.
		await writePlacement(terminal, addon, '\x1b[1;21H\x1b_Ga=p,i=10,p=4,c=2,r=2,z=5,C=1,q=2\x1b\\', 'p4');
		strictEqual(getPlacements(addon).length, 2);
		// d=p,x=1,y=1 deletes placements intersecting cell (1,1); z=5 placement survives.
		await write(terminal, '\x1b_Ga=d,d=p,x=1,y=1\x1b\\');
		strictEqual(getPlacements(addon).map(p => p.kittyPlacementId).join(','), '4');
		// Lowercase d=z only removes placements, stored data stays available.
		await write(terminal, '\x1b_Ga=d,d=z,z=5\x1b\\');
		strictEqual(getPlacements(addon).length, 0);

		// Lowercase d=a deletes visible placements but keeps stored data.
		await writePlacement(terminal, addon, '\x1b[1;1H\x1b_Ga=p,i=10,p=1,c=2,r=2,C=1,q=2\x1b\\', 'p1-again');
		await writePlacement(terminal, addon, '\x1b[1;6H\x1b_Ga=p,i=10,p=2,c=2,r=2,C=1,q=2\x1b\\', 'p2-again');
		await write(terminal, '\x1b_Ga=d\x1b\\');
		strictEqual(getPlacements(addon).length, 0);
		await writePlacement(terminal, addon, '\x1b[1;1H\x1b_Ga=p,i=10,p=1,c=2,r=2,C=1,q=2\x1b\\', 'p1-a');
		strictEqual(getPlacements(addon).length, 1);

		// Upper case d=I frees stored data once no placements remain.
		await write(terminal, '\x1b_Ga=d,d=I,i=10\x1b\\');
		strictEqual(getPlacements(addon).length, 0);
		await write(terminal, '\x1b[1;1H\x1b_Ga=p,i=10,p=1,c=2,r=2,C=1,q=2\x1b\\');
		strictEqual(getPlacements(addon).length, 0);
		strictEqual(addon.getImageAtBufferCell(0, 0), undefined);
	});

	test('reports the assigned id for a=T without i and honors quiet levels', async () => {
		const { terminal, addon } = createTerminal();
		const responses: string[] = [];
		store.add(terminal.onData(data => responses.push(data)));

		// No image id with q=1: the terminal assigns id 1 and must still report it.
		await write(terminal, `\x1b_Ga=T,f=100,q=1;${PNG_2X2}\x1b\\`);
		strictEqual(responses.join(''), '\x1b_Gi=1;OK\x1b\\');
		strictEqual(getPlacements(addon).length, 1);
		strictEqual(getPlacements(addon)[0].kittyId, 1);

		// Explicit image id with q=1 suppresses the OK response.
		await write(terminal, `\x1b_Ga=T,f=100,i=5,q=1;${PNG_2X2}\x1b\\`);
		strictEqual(responses.join(''), '\x1b_Gi=1;OK\x1b\\');
		strictEqual(getPlacements(addon).length, 2);
	});

	test('d=a only deletes placements visible in the viewport', async () => {
		const { terminal, addon } = createTerminal();
		await write(terminal, `\x1b_Ga=t,f=100,i=20,q=2;${PNG_2X2}\x1b\\`);
		await writePlacement(terminal, addon, '\x1b[1;1H\x1b_Ga=p,i=20,p=1,c=2,r=2,C=1,q=2\x1b\\');

		// Ten line feeds scroll the anchored line out of the 10-row viewport into scrollback.
		await write(terminal, '\x1b[10;1H\n\n\n\n\n\n\n\n\n\n');
		strictEqual(getPlacements(addon).length, 1);
		await write(terminal, '\x1b_Ga=d,d=a\x1b\\');
		strictEqual(getPlacements(addon).length, 1);

		// Scroll back to the top: the placement is visible again and d=a deletes it.
		terminal.scrollToTop();
		await write(terminal, '\x1b_Ga=d,d=a\x1b\\');
		strictEqual(getPlacements(addon).length, 0);
		strictEqual(addon.getImageAtBufferCell(0, 0), undefined);
	});
});
