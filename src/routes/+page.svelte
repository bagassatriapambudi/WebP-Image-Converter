<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { zipSync } from 'fflate';
	import type {
		ConvertRequest,
		ConvertResponse,
		ResizeMode,
		ResizeOptions
	} from '#lib/workers/webp.worker.ts';
	import { decodeSvgToRgba, isSvgFile } from '#lib/utils/svg.ts';
	import { SvelteMap } from 'svelte/reactivity';

	interface ConversionItem {
		id: string;
		originalFile: File;
		originalName: string;
		originalSize: number;
		status: 'processing' | 'done' | 'error';
		webpBlob?: Blob;
		webpUrl?: string;
		webpSize?: number;
		dimensions?: string;
		isResized?: boolean;
		error?: string;
	}

	let worker: Worker | null = null;
	const activeJobTokens = new SvelteMap<string, string>();
	let quality = $state(80);

	// Detail resize states
	let resizeMode = $state<ResizeMode>('none');
	let resizePercentage = $state<number>(50);
	let targetWidth = $state<number | ''>('');
	let targetHeight = $state<number | ''>('');
	let maintainAspectRatio = $state(true);
	let preventUpscale = $state(true);

	let isDragging = $state(false);
	let items = $state<ConversionItem[]>([]);

	// Leave confirmation modal state
	let showLeaveModal = $state(false);
	let pendingTarget = $state<URL | null>(null);
	let bypassLeaveGuard = false;

	let completedItems = $derived(items.filter((item) => item.status === 'done' && item.webpBlob));

	onMount(() => {
		worker = new Worker(new URL('../lib/workers/webp.worker.ts', import.meta.url), {
			type: 'module'
		});

		worker.onmessage = (e: MessageEvent<ConvertResponse>) => {
			const { id, buffer, originalWidth, originalHeight, width, height, error } = e.data;
			const index = items.findIndex((item) => item.id === id);
			if (index === -1) return;

			if (items[index].webpUrl) {
				URL.revokeObjectURL(items[index].webpUrl);
			}

			if (error || !buffer) {
				items[index] = {
					...items[index],
					status: 'error',
					error: error ?? 'Conversion failed'
				};
				return;
			}

			const blob = new Blob([buffer], { type: 'image/webp' });
			const url = URL.createObjectURL(blob);
			const resized = originalWidth !== width || originalHeight !== height;

			items[index] = {
				...items[index],
				status: 'done',
				webpBlob: blob,
				webpUrl: url,
				webpSize: blob.size,
				isResized: resized,
				dimensions: resized
					? `${originalWidth}×${originalHeight} → ${width}×${height} px`
					: `${width} × ${height} px`,
				error: undefined
			};
		};
	});

	onDestroy(() => {
		activeJobTokens.clear();
		worker?.terminate();
		items.forEach((item) => {
			if (item.webpUrl) URL.revokeObjectURL(item.webpUrl);
		});
	});

	// Warn user before leaving the page while images are still loaded
	beforeNavigate(({ to, willUnload, cancel }) => {
		if (bypassLeaveGuard || items.length === 0) return;

		// Trigger the browser's native dialog on refresh, tab close, or external navigation
		if (willUnload) {
			cancel();
			return;
		}

		// Show custom modal for internal route changes (e.g., navigating to /about)
		if (to && to.url.pathname !== page.url.pathname) {
			cancel();
			pendingTarget = to.url;
			showLeaveModal = true;
		}
	});

	function cancelLeave() {
		showLeaveModal = false;
		pendingTarget = null;
	}

	async function confirmLeave() {
		const target = pendingTarget;
		showLeaveModal = false;
		pendingTarget = null;
		if (!target) return;

		bypassLeaveGuard = true;
		try {
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			await goto(target);
		} finally {
			bypassLeaveGuard = false;
		}
	}

	function handleModalKeydown(e: KeyboardEvent) {
		if (showLeaveModal && e.key === 'Escape') {
			cancelLeave();
		}
	}

	function buildResizePayload(): ResizeOptions {
		// Build a plain (non-reactive) object so it can be safely sent via Worker `postMessage`
		return {
			mode: resizeMode,
			percentage:
				typeof resizePercentage === 'number' && Number.isFinite(resizePercentage)
					? resizePercentage
					: 100,
			width:
				typeof targetWidth === 'number' && Number.isFinite(targetWidth) && targetWidth > 0
					? targetWidth
					: undefined,
			height:
				typeof targetHeight === 'number' && Number.isFinite(targetHeight) && targetHeight > 0
					? targetHeight
					: undefined,
			maintainAspectRatio,
			preventUpscale
		};
	}

	async function enqueueFile(file: File, existingId?: string) {
		const svg = isSvgFile(file);
		if (!worker || (!file.type.startsWith('image/') && !svg)) return;

		const id = existingId ?? crypto.randomUUID();
		const jobToken = crypto.randomUUID();
		activeJobTokens.set(id, jobToken);
		const resize = buildResizePayload();

		if (existingId) {
			const idx = items.findIndex((i) => i.id === existingId);
			if (idx !== -1) items[idx].status = 'processing';
		} else {
			items.push({
				id,
				originalFile: file,
				originalName: file.name,
				originalSize: file.size,
				status: 'processing'
			});
		}

		if (!svg) {
			const payload: ConvertRequest = {
				id,
				source: 'file',
				file,
				quality,
				resize
			};
			worker.postMessage(payload);
			return;
		}

		try {
			const decoded = await decodeSvgToRgba(file, resize);
			// Ignore result if item was cleared or reprocessed while decoding
			if (!worker || activeJobTokens.get(id) !== jobToken) return;

			const payload: ConvertRequest = {
				id,
				source: 'raw',
				rgbaBuffer: decoded.rgbaBuffer,
				originalWidth: decoded.originalWidth,
				originalHeight: decoded.originalHeight,
				width: decoded.width,
				height: decoded.height,
				quality
			};

			// Zero-copy transfer ArrayBuffer to Web Worker
			worker.postMessage(payload, [decoded.rgbaBuffer]);
		} catch (err) {
			if (activeJobTokens.get(id) !== jobToken) return;
			const idx = items.findIndex((i) => i.id === id);
			if (idx !== -1) {
				items[idx] = {
					...items[idx],
					status: 'error',
					error: err instanceof Error ? err.message : 'Failed to decode SVG'
				};
			}
		}
	}

	function handleFiles(fileList: FileList | null) {
		if (!fileList) return;
		for (const file of Array.from(fileList)) {
			void enqueueFile(file);
		}
	}

	function reprocessAll() {
		for (const item of items) {
			void enqueueFile(item.originalFile, item.id);
		}
	}

	function clearAll() {
		activeJobTokens.clear();
		items.forEach((item) => {
			if (item.webpUrl) URL.revokeObjectURL(item.webpUrl);
		});
		items = [];
	}

	function toWebpFilename(originalName: string): string {
		const base = originalName.replace(/\.[^/.]+$/, '');
		return `${base}.webp`;
	}

	async function downloadAllZip() {
		if (completedItems.length === 0) return;

		const zipEntries: Record<string, Uint8Array> = {};
		const usedNames: string[] = [];

		for (const item of completedItems) {
			if (!item.webpBlob) continue;

			let filename = toWebpFilename(item.originalName);
			let counter = 1;
			while (usedNames.includes(filename)) {
				const base = item.originalName.replace(/\.[^/.]+$/, '');
				filename = `${base} (${counter}).webp`;
				counter++;
			}
			usedNames.push(filename);

			const arrayBuffer = await item.webpBlob.arrayBuffer();
			zipEntries[filename] = new Uint8Array(arrayBuffer);
		}

		const zipped = zipSync(zipEntries, { level: 0 });
		const zipBlob = new Blob([new Uint8Array(zipped)], { type: 'application/zip' });
		const url = URL.createObjectURL(zipBlob);

		const a = document.createElement('a');
		a.href = url;
		a.download = `webp-converted-${Date.now()}.zip`;
		a.click();
		URL.revokeObjectURL(url);
	}

	function formatBytes(bytes: number): string {
		if (bytes === 0) return '0 B';
		const k = 1024;
		const sizes = ['B', 'KB', 'MB'];
		const i = Math.floor(Math.log(bytes) / Math.log(k));
		return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
	}

	function calcSavings(before: number, after?: number): string {
		if (!after) return '0%';
		const diff = ((before - after) / before) * 100;
		return diff >= 0 ? `-${diff.toFixed(0)}%` : `+${Math.abs(diff).toFixed(0)}%`;
	}
</script>

<svelte:window onkeydown={handleModalKeydown} />

<div class="mx-auto max-w-4xl px-4 py-10">
	<header class="mb-8 text-center">
		<h1 class="text-3xl font-bold tracking-tight text-gray-900">WebP Image Converter</h1>
		<p class="mt-2 text-sm text-gray-600">
			Convert images instantly for your light web project needs in your-own browser using
			WebAssembly. 100% private with no server uploads.
		</p>
	</header>

	<!-- Drag & Drop Area -->
	<label
		ondragover={(e) => {
			e.preventDefault();
			isDragging = true;
		}}
		ondragleave={() => (isDragging = false)}
		ondrop={(e) => {
			e.preventDefault();
			isDragging = false;
			handleFiles(e.dataTransfer?.files ?? null);
		}}
		class="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-10 text-center transition {isDragging
			? 'border-blue-500 bg-blue-50'
			: 'border-gray-300 bg-gray-50 hover:border-gray-400 hover:bg-gray-100'}"
	>
		<input
			type="file"
			accept="image/png, image/jpeg, image/webp, image/avif, image/svg+xml, .svg"
			multiple
			class="hidden"
			onchange={(e) => handleFiles(e.currentTarget.files)}
		/>

		<div class="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
			<svg
				xmlns="http://www.w3.org/2000/svg"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
				class="h-6 w-6"
			>
				<rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
				<circle cx="9" cy="9" r="2" />
				<path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
			</svg>
		</div>

		<p class="text-base font-semibold text-gray-800">
			Drag & drop images here, or click to select files
		</p>
		<p class="mt-1 text-xs text-gray-500">
			Supports JPG, PNG, AVIF, WebP, and SVG (batch upload supported)
		</p>
	</label>

	<!-- Settings Panel -->
	<div class="mt-6 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
		<div class="grid grid-cols-1 gap-5 sm:grid-cols-12 sm:items-end">
			<!-- Compression Quality -->
			<div class="sm:col-span-5">
				<div class="mb-1.5 flex items-center justify-between text-sm font-medium text-gray-700">
					<label for="quality">Compression Quality</label>
					<div class="flex items-center gap-1.5">
						{#each [65, 80, 90] as preset (preset)}
							<button
								type="button"
								style="cursor: pointer;"
								onclick={() => (quality = preset)}
								class="rounded px-1.5 py-0.5 text-xs transition {quality === preset
									? 'bg-blue-100 font-semibold text-blue-700'
									: 'bg-gray-100 text-gray-600 hover:bg-gray-200'}"
							>
								{preset}%
							</button>
						{/each}
					</div>
				</div>
				<div class="flex items-center gap-1">
					<input
						id="quality"
						type="range"
						min="1"
						max="100"
						bind:value={quality}
						class="h-2 w-full cursor-pointer appearance-none rounded-lg bg-gray-200 accent-blue-600"
					/>
					<span class="ml-1 w-9 text-xl font-semibold text-blue-600">{quality}%</span>
				</div>
			</div>

			<!-- Resize Mode Selector -->
			<div class="sm:col-span-4">
				<label for="resizeMode" class="mb-1.5 block text-sm font-medium text-gray-700">
					Resize Options
				</label>
				<select
					id="resizeMode"
					bind:value={resizeMode}
					class="w-full rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-800 focus:border-blue-500 focus:outline-none"
				>
					<option value="none">Original Size (No Resize)</option>
					<option value="percentage">By Percentage (%)</option>
					<option value="dimensions">Custom Dimensions (px)</option>
				</select>
			</div>

			<!-- Reapply Button -->
			<div class="sm:col-span-3">
				<button
					type="button"
					disabled={items.length === 0}
					onclick={reprocessAll}
					class="w-full rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
				>
					Reapply Settings
				</button>
			</div>
		</div>

		<!-- Expanded Resize Controls -->
		{#if resizeMode !== 'none'}
			<div class="mt-4 border-t border-gray-100 pt-4">
				{#if resizeMode === 'percentage'}
					<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
						<div class="flex flex-wrap items-center gap-3">
							<label for="percentage" class="text-sm font-medium text-gray-700">Scale:</label>
							<div class="flex items-center gap-1.5">
								<input
									id="percentage"
									type="number"
									min="1"
									max="200"
									bind:value={resizePercentage}
									class="w-20 rounded-lg border border-gray-300 px-2.5 py-1 text-sm focus:border-blue-500 focus:outline-none"
								/>
								<span class="text-sm text-gray-500">%</span>
							</div>
							<div class="flex gap-1.5">
								{#each [25, 50, 75] as pct (pct)}
									<button
										type="button"
										onclick={() => (resizePercentage = pct)}
										class="rounded-md border px-2.5 py-1 text-xs font-medium transition {resizePercentage ===
										pct
											? 'border-blue-500 bg-blue-50 text-blue-700'
											: 'border-gray-200 text-gray-600 hover:bg-gray-50'}"
									>
										{pct}%
									</button>
								{/each}
							</div>
						</div>
					</div>
				{:else if resizeMode === 'dimensions'}
					<div class="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
						<div class="flex flex-wrap items-center gap-2.5">
							<div class="flex items-center gap-1.5">
								<label for="targetWidth" class="text-xs font-medium text-gray-600">Width</label>
								<input
									id="targetWidth"
									type="number"
									min="1"
									placeholder="Auto"
									bind:value={targetWidth}
									class="w-24 rounded-lg border border-gray-300 px-2.5 py-1 text-sm focus:border-blue-500 focus:outline-none"
								/>
							</div>

							<span class="text-gray-400">×</span>

							<div class="flex items-center gap-1.5">
								<label for="targetHeight" class="text-xs font-medium text-gray-600">Height</label>
								<input
									id="targetHeight"
									type="number"
									min="1"
									placeholder="Auto"
									bind:value={targetHeight}
									class="w-24 rounded-lg border border-gray-300 px-2.5 py-1 text-sm focus:border-blue-500 focus:outline-none"
								/>
							</div>

							<span class="text-xs text-gray-500">px</span>

							<!-- Quick Width Presets -->
							<div class="flex gap-1.5 pl-1">
								{#each [{ label: 'HD (1280)', w: 1280 }, { label: 'FHD (1920)', w: 1920 }] as preset (preset.w)}
									<button
										type="button"
										onclick={() => {
											targetWidth = preset.w;
											targetHeight = '';
											maintainAspectRatio = true;
										}}
										class="rounded-md border px-2 py-1 text-xs font-medium transition {targetWidth ===
											preset.w && targetHeight === ''
											? 'border-blue-500 bg-blue-50 text-blue-700'
											: 'border-gray-200 text-gray-600 hover:bg-gray-50'}"
									>
										{preset.label}
									</button>
								{/each}
							</div>
						</div>

						<label
							class="flex cursor-pointer items-center gap-2 text-xs font-medium text-gray-700 select-none"
						>
							<input
								type="checkbox"
								bind:checked={maintainAspectRatio}
								class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
							/>
							Keep aspect ratio
						</label>
					</div>
				{/if}

				<!-- Common Upscale Protection -->
				<div class="mt-3 flex items-center justify-between border-t border-gray-100 pt-2.5">
					<label class="flex cursor-pointer items-center gap-2 text-xs text-gray-600 select-none">
						<input
							type="checkbox"
							bind:checked={preventUpscale}
							class="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
						/>
						Do not enlarge smaller images (prevent upscaling)
					</label>
					{#if resizeMode === 'dimensions' && maintainAspectRatio && targetWidth && targetHeight}
						<span class="text-xs text-gray-400">
							Fits proportionally within {targetWidth}×{targetHeight} px
						</span>
					{/if}
				</div>
			</div>
		{/if}
	</div>

	<!-- Conversion Results List -->
	{#if items.length > 0}
		<div class="mt-8">
			<div class="mb-4 flex flex-wrap items-center justify-between gap-2">
				<h2 class="text-lg font-semibold text-gray-800">
					Conversion Results ({completedItems.length}/{items.length})
				</h2>
				<div class="flex gap-2">
					<button
						type="button"
						onclick={clearAll}
						class="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-100"
					>
						Clear All
					</button>
					{#if completedItems.length > 1}
						<button
							type="button"
							onclick={downloadAllZip}
							class="rounded-lg bg-blue-600 px-4 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-blue-700"
						>
							Download All (.ZIP)
						</button>
					{/if}
				</div>
			</div>

			<div class="space-y-3">
				{#each items as item (item.id)}
					<div
						class="flex flex-col justify-between gap-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center"
					>
						<div class="min-w-0 flex-1">
							<p class="truncate font-medium text-gray-900">{item.originalName}</p>
							<div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-500">
								<span>Original: {formatBytes(item.originalSize)}</span>
								{#if item.status === 'done' && item.webpSize}
									<span>→</span>
									<span class="font-semibold text-gray-800">
										WebP: {formatBytes(item.webpSize)}
									</span>
									<span class="rounded-full bg-green-100 px-2 py-0.5 font-semibold text-green-700">
										{calcSavings(item.originalSize, item.webpSize)}
									</span>
									<span class={item.isResized ? 'font-medium text-blue-600' : ''}>
										({item.dimensions})
									</span>
								{/if}
							</div>
						</div>

						<div class="flex items-center gap-3">
							{#if item.status === 'processing'}
								<span class="text-sm font-medium text-blue-600">Converting...</span>
							{:else if item.status === 'error'}
								<span class="text-sm text-red-600">{item.error}</span>
							{:else if item.status === 'done' && item.webpUrl}
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={item.webpUrl}
									download={toWebpFilename(item.originalName)}
									class="rounded-lg bg-gray-900 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-gray-800"
								>
									Download WebP
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{/if}
						</div>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>

<!-- Leave Confirmation Modal -->
{#if showLeaveModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<button
			type="button"
			tabindex="-1"
			aria-label="Cancel navigation"
			onclick={cancelLeave}
			class="fixed inset-0 bg-gray-900/50 backdrop-blur-sm"
		></button>

		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="leave-modal-title"
			class="relative z-10 w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-xl"
		>
			<div class="flex items-start gap-3">
				<div
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-600"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-5 w-5"
						aria-hidden="true"
					>
						<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
						<path d="M12 9v4" />
						<path d="M12 17h.01" />
					</svg>
				</div>

				<div class="flex-1">
					<h2 id="leave-modal-title" class="text-base font-bold text-gray-900">
						Leave converter and reset files?
					</h2>
					<p class="mt-1.5 text-sm leading-relaxed text-gray-600">
						You currently have <strong>{items.length} image(s)</strong> loaded ({completedItems.length}
						converted). Navigating away will terminate the Web Worker and clear all uploaded files
						and conversion results.
					</p>
					<p class="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
						Tip: Stay on this page and download your WebP files or ZIP archive first if you want to
						keep your work.
					</p>
				</div>
			</div>

			<div class="mt-5 flex flex-wrap justify-end gap-2">
				<button
					type="button"
					onclick={cancelLeave}
					class="rounded-lg border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-700 transition hover:bg-gray-50"
				>
					Stay &amp; Keep Files
				</button>
				<button
					type="button"
					onclick={confirmLeave}
					class="rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-red-700"
				>
					Leave &amp; Reset
				</button>
			</div>
		</div>
	</div>
{/if}
