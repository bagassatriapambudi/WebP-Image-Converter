<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { SvelteMap } from 'svelte/reactivity';
	import { zipSync } from 'fflate';
	import type {
		ConvertRequest,
		ConvertResponse,
		ResizeMode,
		ResizeOptions
	} from '#lib/workers/webp.worker.ts';
	import { decodeSvgToRgba, isSvgFile } from '#lib/utils/svg.ts';

	interface ConversionItem {
		id: string;
		originalFile: File;
		originalName: string;
		originalFormat: string;
		originalSize: number;
		previewUrl: string;
		isSvg: boolean;
		settingsKey: string;
		status: 'processing' | 'done' | 'error';
		webpBlob?: Blob;
		webpUrl?: string;
		webpSize?: number;
		dimensions?: string;
		isResized?: boolean;
		error?: string;
	}

	const SUPPORTED_FORMATS = ['JPG', 'PNG', 'AVIF', 'WebP', 'SVG'];
	const RESIZE_TABS: { value: ResizeMode; label: string }[] = [
		{ value: 'none', label: 'Original' },
		{ value: 'percentage', label: 'Scale (%)' },
		{ value: 'dimensions', label: 'Custom (px)' }
	];

	let worker: Worker | null = null;
	const activeJobTokens = new SvelteMap<string, string>();

	// Compression & resize settings
	let quality = $state(80);
	let resizeMode = $state<ResizeMode>('none');
	let resizePercentage = $state<number>(50);
	let targetWidth = $state<number | ''>('');
	let targetHeight = $state<number | ''>('');
	let maintainAspectRatio = $state(true);
	let preventUpscale = $state(true);

	// Queue & UI states
	let isDragging = $state(false);
	let isZipping = $state(false);
	let noticeMessage = $state<string | null>(null);
	let items = $state<ConversionItem[]>([]);

	// Compare preview modal state
	let previewItemId = $state<string | null>(null);
	let compareView = $state<'split' | 'side'>('split');
	let comparePosition = $state(50);

	// Leave confirmation modal state
	let showLeaveModal = $state(false);
	let pendingTarget = $state<URL | null>(null);
	let bypassLeaveGuard = false;

	let currentSettingsKey = $derived(
		JSON.stringify({
			quality,
			resizeMode,
			resizePercentage:
				typeof resizePercentage === 'number' && Number.isFinite(resizePercentage)
					? resizePercentage
					: 100,
			targetWidth:
				typeof targetWidth === 'number' && Number.isFinite(targetWidth) && targetWidth > 0
					? targetWidth
					: null,
			targetHeight:
				typeof targetHeight === 'number' && Number.isFinite(targetHeight) && targetHeight > 0
					? targetHeight
					: null,
			maintainAspectRatio,
			preventUpscale
		})
	);

	let completedItems = $derived(items.filter((item) => item.status === 'done' && item.webpBlob));
	let processingCount = $derived(items.filter((item) => item.status === 'processing').length);
	let errorCount = $derived(items.filter((item) => item.status === 'error').length);
	let outdatedCount = $derived(
		items.filter((item) => item.settingsKey !== currentSettingsKey).length
	);
	let hasSvgItems = $derived(items.some((item) => item.isSvg));
	let progressPercent = $derived(
		items.length === 0
			? 0
			: Math.round(((completedItems.length + errorCount) / items.length) * 100)
	);

	let totalOriginalBytes = $derived(
		completedItems.reduce((sum, item) => sum + item.originalSize, 0)
	);
	let totalWebpBytes = $derived(
		completedItems.reduce((sum, item) => sum + (item.webpSize ?? 0), 0)
	);
	let totalDelta = $derived(getSizeDelta(totalOriginalBytes, totalWebpBytes));

	let qualityHint = $derived.by(() => {
		if (quality <= 50) return 'Smallest file';
		if (quality <= 72) return 'Compact';
		if (quality <= 86) return 'Balanced';
		if (quality <= 94) return 'High quality';
		return 'Near lossless';
	});

	let previewItem = $derived(
		previewItemId ? (items.find((item) => item.id === previewItemId) ?? null) : null
	);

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
					webpBlob: undefined,
					webpUrl: undefined,
					webpSize: undefined,
					dimensions: undefined,
					isResized: undefined,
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
			URL.revokeObjectURL(item.previewUrl);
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

	function openPreview(id: string) {
		previewItemId = id;
		compareView = 'split';
		comparePosition = 50;
	}

	function closePreview() {
		previewItemId = null;
	}

	function handleWindowKeydown(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		if (previewItemId !== null) {
			closePreview();
		} else if (showLeaveModal) {
			cancelLeave();
		}
	}

	function getFileFormat(file: File, svg: boolean): string {
		if (svg) return 'SVG';
		const ext = file.name.split('.').pop()?.toUpperCase();
		if (ext === 'JPEG') return 'JPG';
		if (ext && ['JPG', 'PNG', 'AVIF', 'WEBP'].includes(ext)) return ext;
		const mimeSub = file.type.split('/')[1]?.toUpperCase();
		if (mimeSub === 'JPEG') return 'JPG';
		return mimeSub || 'IMG';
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
		const settingsKey = currentSettingsKey;
		activeJobTokens.set(id, jobToken);
		const resize = buildResizePayload();

		if (existingId) {
			const idx = items.findIndex((i) => i.id === existingId);
			if (idx !== -1) {
				items[idx] = {
					...items[idx],
					settingsKey,
					status: 'processing',
					error: undefined
				};
			}
		} else {
			items.push({
				id,
				originalFile: file,
				originalName: file.name,
				originalFormat: getFileFormat(file, svg),
				originalSize: file.size,
				previewUrl: URL.createObjectURL(file),
				isSvg: svg,
				settingsKey,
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
			// Ignore result if item was cleared, removed, or reprocessed while decoding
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
					webpBlob: undefined,
					webpUrl: undefined,
					webpSize: undefined,
					dimensions: undefined,
					isResized: undefined,
					error: err instanceof Error ? err.message : 'Failed to decode SVG'
				};
			}
		}
	}

	function handleFiles(fileList: FileList | null) {
		if (!fileList) return;
		let rejectedCount = 0;

		for (const file of Array.from(fileList)) {
			if (!file.type.startsWith('image/') && !isSvgFile(file)) {
				rejectedCount++;
				continue;
			}
			void enqueueFile(file);
		}

		if (rejectedCount > 0) {
			noticeMessage = `Skipped ${rejectedCount} unsupported file${rejectedCount > 1 ? 's' : ''}. Use JPG, PNG, AVIF, WebP, or SVG.`;
		} else {
			noticeMessage = null;
		}
	}

	function reprocessAll() {
		noticeMessage = null;
		for (const item of items) {
			void enqueueFile(item.originalFile, item.id);
		}
	}

	function retryItem(id: string) {
		const item = items.find((i) => i.id === id);
		if (!item) return;
		void enqueueFile(item.originalFile, item.id);
	}

	function removeItem(id: string) {
		const item = items.find((i) => i.id === id);
		if (!item) return;

		activeJobTokens.delete(id);
		URL.revokeObjectURL(item.previewUrl);
		if (item.webpUrl) URL.revokeObjectURL(item.webpUrl);
		if (previewItemId === id) closePreview();

		items = items.filter((i) => i.id !== id);
		if (items.length === 0) noticeMessage = null;
	}

	function clearAll() {
		activeJobTokens.clear();
		closePreview();
		items.forEach((item) => {
			URL.revokeObjectURL(item.previewUrl);
			if (item.webpUrl) URL.revokeObjectURL(item.webpUrl);
		});
		items = [];
		noticeMessage = null;
	}

	function toWebpFilename(originalName: string): string {
		const base = originalName.replace(/\.[^/.]+$/, '');
		return `${base}.webp`;
	}

	async function downloadAllZip() {
		if (completedItems.length === 0 || isZipping) return;
		isZipping = true;

		try {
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
		} finally {
			isZipping = false;
		}
	}

	function formatBytes(bytes: number): string {
		if (bytes <= 0) return '0 B';
		const k = 1024;
		const sizes = ['B', 'KB', 'MB'];
		const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
		return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 1)} ${sizes[i]}`;
	}

	function getSizeDelta(
		before: number,
		after?: number
	): { label: string; saved: boolean; neutral: boolean } {
		if (after === undefined || before <= 0) {
			return { label: '0%', saved: false, neutral: true };
		}
		const diff = ((before - after) / before) * 100;
		if (Math.abs(diff) < 0.5) {
			return { label: '0%', saved: false, neutral: true };
		}
		if (diff > 0) {
			return { label: `-${diff.toFixed(0)}%`, saved: true, neutral: false };
		}
		return { label: `+${Math.abs(diff).toFixed(0)}%`, saved: false, neutral: false };
	}
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<div class="mx-auto max-w-4xl px-4 py-8 sm:py-10">
	<!-- Hero Header (only shown before files are loaded to keep active workspace compact) -->
	{#if items.length === 0}
		<header class="mb-7 text-center">
			<div
				class="mb-3 inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="h-3.5 w-3.5"
					aria-hidden="true"
				>
					<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
					<path d="m9 12 2 2 4-4" />
				</svg>
				100% Local &amp; Private • No Uploads
			</div>
			<h1 class="text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
				WebP Image Converter
			</h1>
			<p class="mx-auto mt-2.5 max-w-xl text-sm leading-relaxed text-gray-600">
				Convert and resize images directly in your own browser using WebAssembly. Fast batch
				processing with zero server uploads.
			</p>
		</header>
	{/if}

	<!-- Drag & Drop Zone (Full card when empty, compact bar when files exist) -->
	<label
		ondragover={(e) => {
			e.preventDefault();
			isDragging = true;
		}}
		ondragleave={(e) => {
			const next = e.relatedTarget as Node | null;
			if (!next || !e.currentTarget.contains(next)) {
				isDragging = false;
			}
		}}
		ondrop={(e) => {
			e.preventDefault();
			isDragging = false;
			handleFiles(e.dataTransfer?.files ?? null);
		}}
		class="group flex cursor-pointer transition-all focus-within:ring-2 focus-within:ring-blue-500 focus-within:ring-offset-2 {items.length ===
		0
			? 'flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-12 text-center'
			: 'flex-col items-center justify-between gap-3 rounded-xl border-2 border-dashed px-4 py-3.5 sm:flex-row'} {isDragging
			? 'border-blue-500 bg-blue-50/80 shadow-inner'
			: 'border-gray-300 bg-gray-50 hover:border-blue-400 hover:bg-blue-50/30'}"
	>
		<input
			type="file"
			accept="image/png, image/jpeg, image/webp, image/avif, image/svg+xml, .svg"
			multiple
			class="hidden"
			onchange={(e) => {
				handleFiles(e.currentTarget.files);
				e.currentTarget.value = '';
			}}
		/>

		{#if items.length === 0}
			<div
				class="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-indigo-100 bg-white text-indigo-600 shadow-sm transition group-hover:scale-105 group-hover:border-blue-200 group-hover:text-blue-600"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="h-7 w-7"
					aria-hidden="true"
				>
					<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
					<polyline points="17 8 12 3 7 8" />
					<line x1="12" x2="12" y1="3" y2="15" />
				</svg>
			</div>

			<p class="text-base font-semibold text-gray-900">
				{isDragging ? 'Drop your images to start converting' : 'Drop images here, or click to browse'}
			</p>
			<p class="mt-1 text-xs text-gray-500">Batch conversion supported — process multiple files at once</p>

			<div class="mt-4 flex flex-wrap items-center justify-center gap-1.5">
				{#each SUPPORTED_FORMATS as fmt (fmt)}
					<span
						class="rounded-md border border-gray-200 bg-white px-2 py-0.5 text-[11px] font-semibold tracking-wide text-gray-600"
					>
						{fmt}
					</span>
				{/each}
			</div>
		{:else}
			<div class="flex items-center gap-3">
				<div
					class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white text-blue-600 shadow-xs ring-1 ring-gray-200"
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						class="h-4.5 w-4.5"
						aria-hidden="true"
					>
						<path d="M5 12h14" />
						<path d="M12 5v14" />
					</svg>
				</div>
				<div class="text-left">
					<p class="text-sm font-semibold text-gray-900">
						{isDragging ? 'Drop to add more images' : 'Add more images'}
					</p>
					<p class="text-xs text-gray-500">Drag &amp; drop or click — JPG, PNG, AVIF, WebP, SVG</p>
				</div>
			</div>
			<span
				class="shrink-0 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 shadow-xs transition group-hover:border-blue-300 group-hover:text-blue-700"
			>
				Browse Files
			</span>
		{/if}
	</label>

	<!-- Unsupported file warning -->
	{#if noticeMessage}
		<div
			role="alert"
			class="mt-3 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-800"
		>
			<span>{noticeMessage}</span>
			<button
				type="button"
				onclick={() => (noticeMessage = null)}
				aria-label="Dismiss message"
				class="cursor-pointer rounded p-0.5 text-amber-700 transition hover:bg-amber-100"
			>
				<svg
					xmlns="http://www.w3.org/2000/svg"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					class="h-4 w-4"
					aria-hidden="true"
				>
					<path d="M18 6 6 18" />
					<path d="m6 6 12 12" />
				</svg>
			</button>
		</div>
	{/if}

	<!-- Settings Panel -->
	<section
		aria-label="Conversion settings"
		class="mt-5 rounded-2xl border border-gray-200 bg-white p-5 shadow-xs"
	>
		<div class="grid grid-cols-1 gap-5 md:grid-cols-12 md:items-end">
			<!-- Compression Quality -->
			<div class="md:col-span-5">
				<div class="mb-2 flex items-center justify-between gap-2">
					<label for="quality" class="text-sm font-semibold text-gray-800">
						Quality
						<span class="ml-1 text-xs font-normal text-gray-500">({qualityHint})</span>
					</label>
					<div class="flex items-center gap-1">
						{#each [65, 80, 90] as preset (preset)}
							<button
								type="button"
								onclick={() => (quality = preset)}
								class="cursor-pointer rounded-md px-2 py-0.5 text-xs font-medium transition {quality ===
								preset
									? 'bg-blue-600 text-white'
									: 'bg-gray-100 text-gray-600 hover:bg-gray-200'}"
							>
								{preset}%
							</button>
						{/each}
					</div>
				</div>
				<div class="flex items-center gap-3">
					<input
						id="quality"
						type="range"
						min="1"
						max="100"
						bind:value={quality}
						class="h-2 w-full cursor-pointer appearance-none rounded-lg bg-gray-200 accent-blue-600"
					/>
					<span class="w-12 text-right text-lg font-bold tabular-nums text-blue-600">
						{quality}%
					</span>
				</div>
			</div>

			<!-- Resize Mode Segmented Selector -->
			<div class="md:col-span-4">
				<p class="mb-2 text-sm font-semibold text-gray-800">Resize</p>
				<div
					role="radiogroup"
					aria-label="Resize mode"
					class="grid grid-cols-3 rounded-lg bg-gray-100 p-1"
				>
					{#each RESIZE_TABS as tab (tab.value)}
						<button
							type="button"
							role="radio"
							aria-checked={resizeMode === tab.value}
							onclick={() => (resizeMode = tab.value)}
							class="cursor-pointer rounded-md px-2 py-1.5 text-xs font-semibold transition {resizeMode ===
							tab.value
								? 'bg-white text-gray-900 shadow-xs'
								: 'text-gray-600 hover:text-gray-900'}"
						>
							{tab.label}
						</button>
					{/each}
				</div>
			</div>

			<!-- Reapply Button -->
			<div class="md:col-span-3">
				<button
					type="button"
					disabled={items.length === 0 || processingCount > 0}
					onclick={reprocessAll}
					class="relative flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-40 {outdatedCount >
						0 && items.length > 0
						? 'bg-blue-600 shadow-sm hover:bg-blue-700'
						: 'bg-gray-900 hover:bg-gray-800'}"
				>
					{#if outdatedCount > 0 && items.length > 0}
						<span class="h-2 w-2 rounded-full bg-amber-300" aria-hidden="true"></span>
						Apply Changes
					{:else}
						Reapply All
					{/if}
				</button>
			</div>
		</div>

		{#if outdatedCount > 0 && items.length > 0}
			<p class="mt-2.5 text-right text-xs font-medium text-blue-700">
				{outdatedCount}
				{outdatedCount > 1 ? 'images use' : 'image uses'} previous settings — click
				<strong>Apply Changes</strong> to re-convert.
			</p>
		{/if}

		<!-- Expanded Resize Controls -->
		{#if resizeMode !== 'none'}
			<div class="mt-4 border-t border-gray-100 pt-4">
				{#if resizeMode === 'percentage'}
					<div class="flex flex-wrap items-center gap-3">
						<label for="percentage" class="text-sm font-medium text-gray-700">Scale to:</label>
						<div class="flex items-center gap-1.5">
							<input
								id="percentage"
								type="number"
								min="1"
								max="200"
								bind:value={resizePercentage}
								class="w-20 rounded-lg border border-gray-300 px-2.5 py-1.5 text-sm tabular-nums focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
							/>
							<span class="text-sm font-medium text-gray-500">%</span>
						</div>
						<div class="flex flex-wrap gap-1.5">
							{#each [25, 50, 75, 100] as pct (pct)}
								<button
									type="button"
									onclick={() => (resizePercentage = pct)}
									class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition {resizePercentage ===
									pct
										? 'border-blue-500 bg-blue-50 text-blue-700'
										: 'border-gray-200 text-gray-600 hover:bg-gray-50'}"
								>
									{pct}%
								</button>
							{/each}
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
									class="w-24 rounded-lg border border-gray-300 px-2.5 py-1.5 text-sm tabular-nums focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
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
									class="w-24 rounded-lg border border-gray-300 px-2.5 py-1.5 text-sm tabular-nums focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
								/>
							</div>

							<span class="text-xs text-gray-500">px</span>

							<div class="flex flex-wrap gap-1.5 sm:pl-1">
								{#each [{ label: 'HD 1280', w: 1280 }, { label: 'FHD 1920', w: 1920 }] as preset (preset.w)}
									<button
										type="button"
										onclick={() => {
											targetWidth = preset.w;
											targetHeight = '';
											maintainAspectRatio = true;
										}}
										class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition {targetWidth ===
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
				<div class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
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
							Fits proportionally inside {targetWidth}×{targetHeight} px
						</span>
					{/if}
				</div>

				{#if preventUpscale && hasSvgItems}
					<p class="mt-2 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs text-indigo-700">
						Tip: SVG files are vector graphics — uncheck <strong>prevent upscaling</strong> if you
						want to scale small icons up sharply.
					</p>
				{/if}
			</div>
		{/if}
	</section>

	<!-- Conversion Queue & Batch Summary -->
	{#if items.length > 0}
		<section class="mt-7" aria-label="Conversion results">
			<!-- Summary Toolbar -->
			<div
				class="mb-4 flex flex-col gap-3 rounded-xl border border-gray-200 bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between"
			>
				<div class="min-w-0 flex-1">
					<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
						<h2 class="text-base font-bold text-gray-900">
							Queue ({completedItems.length}/{items.length})
						</h2>
						{#if processingCount > 0}
							<span class="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600">
								<span
									class="h-3 w-3 animate-spin rounded-full border-2 border-blue-600 border-t-transparent"
									aria-hidden="true"
								></span>
								Converting {processingCount}...
							</span>
						{:else if errorCount > 0}
							<span class="text-xs font-medium text-red-600">
								{errorCount} failed
							</span>
						{/if}
					</div>

					{#if completedItems.length > 0}
						<div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-600">
							<span>Total: {formatBytes(totalOriginalBytes)}</span>
							<span aria-hidden="true">→</span>
							<span class="font-semibold text-gray-900">{formatBytes(totalWebpBytes)}</span>
							<span
								class="rounded-full px-2 py-0.5 font-semibold {totalDelta.saved
									? 'bg-emerald-100 text-emerald-700'
									: totalDelta.neutral
										? 'bg-gray-200 text-gray-700'
										: 'bg-amber-100 text-amber-700'}"
							>
								{totalDelta.label}
							</span>
						</div>
					{/if}
				</div>

				<div class="flex shrink-0 items-center gap-2">
					<button
						type="button"
						onclick={clearAll}
						class="cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 transition hover:bg-gray-100"
					>
						Clear All
					</button>
					{#if completedItems.length > 1}
						<button
							type="button"
							disabled={isZipping}
							onclick={downloadAllZip}
							class="flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
						>
							<svg
								xmlns="http://www.w3.org/2000/svg"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								class="h-3.5 w-3.5"
								aria-hidden="true"
							>
								<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
								<polyline points="7 10 12 15 17 10" />
								<line x1="12" x2="12" y1="15" y2="3" />
							</svg>
							{isZipping ? 'Zipping...' : `Download ZIP (${completedItems.length})`}
						</button>
					{/if}
				</div>
			</div>

			<!-- Batch Progress Bar -->
			{#if processingCount > 0}
				<div class="mb-4 h-1.5 w-full overflow-hidden rounded-full bg-gray-200">
					<div
						class="h-full rounded-full bg-blue-600 transition-all duration-300"
						style="width: {progressPercent}%"
					></div>
				</div>
			{/if}

			<!-- Item Cards -->
			<div class="space-y-3">
				{#each items as item (item.id)}
					{@const delta = getSizeDelta(item.originalSize, item.webpSize)}
					<div
						class="flex flex-col gap-3 rounded-xl border bg-white p-3.5 shadow-xs transition sm:flex-row sm:items-center sm:justify-between {item.status ===
						'error'
							? 'border-red-200 bg-red-50/30'
							: 'border-gray-200 hover:border-gray-300'}"
					>
						<!-- Left: Thumbnail + File Info -->
						<div class="flex min-w-0 flex-1 items-center gap-3.5">
							<button
								type="button"
								onclick={() => openPreview(item.id)}
								disabled={item.status !== 'done'}
								title={item.status === 'done' ? 'Click to preview & compare' : item.originalName}
								class="checkerboard relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-gray-200 {item.status ===
								'done'
									? 'cursor-pointer transition hover:border-blue-400 hover:ring-2 hover:ring-blue-500/20'
									: 'cursor-default'}"
							>
								<img
									src={item.webpUrl ?? item.previewUrl}
									alt={item.originalName}
									draggable="false"
									class="h-full w-full object-contain"
								/>
								{#if item.status === 'processing'}
									<span
										class="absolute inset-0 flex items-center justify-center bg-white/75 backdrop-blur-[1px]"
									>
										<span
											class="h-4 w-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent"
											aria-hidden="true"
										></span>
									</span>
								{/if}
							</button>

							<div class="min-w-0 flex-1">
								<div class="flex items-center gap-2">
									<p class="truncate text-sm font-semibold text-gray-900" title={item.originalName}>
										{item.originalName}
									</p>
									<span
										class="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-gray-600"
									>
										{item.originalFormat}
									</span>
									{#if item.settingsKey !== currentSettingsKey}
										<span
											class="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
										>
											Outdated
										</span>
									{/if}
								</div>

								{#if item.status === 'error'}
									<p class="mt-1 text-xs font-medium text-red-600">{item.error}</p>
								{:else}
									<div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
										<span>{formatBytes(item.originalSize)}</span>
										{#if item.status === 'done' && item.webpSize !== undefined}
											<span aria-hidden="true">→</span>
											<span class="font-semibold text-gray-900">
												{formatBytes(item.webpSize)}
											</span>
											<span
												class="rounded-full px-2 py-0.5 text-[11px] font-semibold {delta.saved
													? 'bg-emerald-100 text-emerald-700'
													: delta.neutral
														? 'bg-gray-100 text-gray-700'
														: 'bg-amber-100 text-amber-700'}"
											>
												{delta.label}
											</span>
											<span class={item.isResized ? 'font-medium text-blue-600' : 'text-gray-400'}>
												{item.dimensions}
											</span>
										{:else if item.status === 'processing'}
											<span class="font-medium text-blue-600">Converting to WebP...</span>
										{/if}
									</div>
								{/if}
							</div>
						</div>

						<!-- Right: Actions -->
						<div class="flex shrink-0 items-center justify-end gap-2">
							{#if item.status === 'done' && item.webpUrl}
								<button
									type="button"
									onclick={() => openPreview(item.id)}
									class="cursor-pointer rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 hover:text-gray-900"
								>
									Compare
								</button>
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									href={item.webpUrl}
									download={toWebpFilename(item.originalName)}
									class="rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-gray-800"
								>
									Download
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{:else if item.status === 'error'}
								<button
									type="button"
									onclick={() => retryItem(item.id)}
									class="cursor-pointer rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 transition hover:bg-red-50"
								>
									Retry
								</button>
							{/if}

							<button
								type="button"
								onclick={() => removeItem(item.id)}
								aria-label="Remove {item.originalName}"
								title="Remove file"
								class="cursor-pointer rounded-lg p-1.5 text-gray-400 transition hover:bg-gray-100 hover:text-red-600"
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									stroke-linejoin="round"
									class="h-4 w-4"
									aria-hidden="true"
								>
									<path d="M18 6 6 18" />
									<path d="m6 6 12 12" />
								</svg>
							</button>
						</div>
					</div>
				{/each}
			</div>
		</section>
	{/if}
</div>

<!-- Preview & Compare Modal -->
{#if previewItem && previewItem.webpUrl}
	{@const previewDelta = getSizeDelta(previewItem.originalSize, previewItem.webpSize)}
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<button
			type="button"
			tabindex="-1"
			aria-label="Close preview"
			onclick={closePreview}
			class="fixed inset-0 cursor-pointer bg-gray-900/65 backdrop-blur-sm"
		></button>

		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby="preview-modal-title"
			class="relative z-10 flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl"
		>
			<!-- Modal Header -->
			<div class="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-5 py-3.5">
				<div class="min-w-0 flex-1">
					<h2 id="preview-modal-title" class="truncate text-sm font-bold text-gray-900">
						{previewItem.originalName}
					</h2>
					<div class="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-gray-500">
						<span>{previewItem.originalFormat}: {formatBytes(previewItem.originalSize)}</span>
						<span aria-hidden="true">→</span>
						<span class="font-semibold text-gray-900">
							WebP: {formatBytes(previewItem.webpSize ?? 0)}
						</span>
						<span
							class="rounded-full px-2 py-0.5 text-[11px] font-semibold {previewDelta.saved
								? 'bg-emerald-100 text-emerald-700'
								: previewDelta.neutral
									? 'bg-gray-100 text-gray-700'
									: 'bg-amber-100 text-amber-700'}"
						>
							{previewDelta.label}
						</span>
						{#if previewItem.dimensions}
							<span>({previewItem.dimensions})</span>
						{/if}
					</div>
				</div>

				<div class="flex items-center gap-2">
					<div class="flex rounded-lg bg-gray-100 p-0.5">
						<button
							type="button"
							onclick={() => (compareView = 'split')}
							class="cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold transition {compareView ===
							'split'
								? 'bg-white text-gray-900 shadow-xs'
								: 'text-gray-600 hover:text-gray-900'}"
						>
							Split
						</button>
						<button
							type="button"
							onclick={() => (compareView = 'side')}
							class="cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold transition {compareView ===
							'side'
								? 'bg-white text-gray-900 shadow-xs'
								: 'text-gray-600 hover:text-gray-900'}"
						>
							Side by Side
						</button>
					</div>

					<button
						type="button"
						onclick={closePreview}
						aria-label="Close preview modal"
						class="cursor-pointer rounded-lg p-1.5 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700"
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
							<path d="M18 6 6 18" />
							<path d="m6 6 12 12" />
						</svg>
					</button>
				</div>
			</div>

			<!-- Modal Body -->
			<div class="flex-1 overflow-auto bg-gray-100 p-4 sm:p-6">
				{#if compareView === 'split'}
					<div class="flex flex-col items-center">
						<div
							class="checkerboard relative inline-block overflow-hidden rounded-xl border border-gray-300 shadow-sm select-none"
						>
							<!-- Base: Original -->
							<img
								src={previewItem.previewUrl}
								alt="Original version of {previewItem.originalName}"
								draggable="false"
								class="block max-h-[58vh] w-auto max-w-full object-contain"
							/>

							<!-- Overlay: WebP clipped on the left side -->
							<img
								src={previewItem.webpUrl}
								alt="Converted WebP version of {previewItem.originalName}"
								draggable="false"
								class="pointer-events-none absolute inset-0 h-full w-full object-contain"
								style="clip-path: inset(0 {100 - comparePosition}% 0 0)"
							/>

							<!-- Divider handle -->
							<div
								class="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_6px_rgba(0,0,0,0.45)]"
								style="left: {comparePosition}%"
							>
								<div
									class="absolute top-1/2 left-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-700 shadow-md"
								>
									<svg
										xmlns="http://www.w3.org/2000/svg"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										stroke-linejoin="round"
										class="h-4 w-4"
										aria-hidden="true"
									>
										<path d="m9 18-6-6 6-6" />
										<path d="m15 6 6 6-6 6" />
									</svg>
								</div>
							</div>

							<!-- Corner labels -->
							<span
								class="pointer-events-none absolute top-2.5 left-2.5 rounded-md bg-gray-900/75 px-2 py-0.5 text-[11px] font-semibold text-white"
							>
								WebP
							</span>
							<span
								class="pointer-events-none absolute top-2.5 right-2.5 rounded-md bg-gray-900/75 px-2 py-0.5 text-[11px] font-semibold text-white"
							>
								{previewItem.originalFormat}
							</span>

							<!-- Invisible range overlay for mouse, touch, and keyboard scrubbing -->
							<input
								type="range"
								min="0"
								max="100"
								bind:value={comparePosition}
								aria-label="Drag to compare WebP and original image"
								class="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
							/>
						</div>
						<p class="mt-2.5 text-xs text-gray-500">
							Drag left or right on the image to compare WebP vs {previewItem.originalFormat}.
						</p>
					</div>
				{:else}
					<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<div class="flex flex-col gap-2">
							<p class="text-center text-xs font-semibold text-gray-600">
								Original ({previewItem.originalFormat}) — {formatBytes(previewItem.originalSize)}
							</p>
							<div
								class="checkerboard flex min-h-50 items-center justify-center overflow-hidden rounded-xl border border-gray-300"
							>
								<img
									src={previewItem.previewUrl}
									alt="Original version of {previewItem.originalName}"
									class="max-h-[54vh] w-auto max-w-full object-contain"
								/>
							</div>
						</div>
						<div class="flex flex-col gap-2">
							<p class="text-center text-xs font-semibold text-gray-900">
								WebP — {formatBytes(previewItem.webpSize ?? 0)}
							</p>
							<div
								class="checkerboard flex min-h-50 items-center justify-center overflow-hidden rounded-xl border border-gray-300"
							>
								<img
									src={previewItem.webpUrl}
									alt="Converted WebP version of {previewItem.originalName}"
									class="max-h-[54vh] w-auto max-w-full object-contain"
								/>
							</div>
						</div>
					</div>
				{/if}
			</div>

			<!-- Modal Footer -->
			<div class="flex items-center justify-end gap-2 border-t border-gray-200 bg-white px-5 py-3">
				<button
					type="button"
					onclick={closePreview}
					class="cursor-pointer rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-700 transition hover:bg-gray-50"
				>
					Close
				</button>
				<!-- eslint-disable svelte/no-navigation-without-resolve -->
				<a
					href={previewItem.webpUrl}
					download={toWebpFilename(previewItem.originalName)}
					class="rounded-lg bg-gray-900 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-gray-800"
				>
					Download WebP
				</a>
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</div>
		</div>
	</div>
{/if}

<!-- Leave Confirmation Modal -->
{#if showLeaveModal}
	<div class="fixed inset-0 z-50 flex items-center justify-center p-4">
		<button
			type="button"
			tabindex="-1"
			aria-label="Cancel navigation"
			onclick={cancelLeave}
			class="fixed inset-0 cursor-pointer bg-gray-900/50 backdrop-blur-sm"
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
					class="cursor-pointer rounded-lg border border-gray-300 bg-white px-4 py-2 text-xs font-semibold text-gray-700 transition hover:bg-gray-50"
				>
					Stay &amp; Keep Files
				</button>
				<button
					type="button"
					onclick={confirmLeave}
					class="cursor-pointer rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-red-700"
				>
					Leave &amp; Reset
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.checkerboard {
		background-color: #ffffff;
		background-image:
			linear-gradient(45deg, #f3f4f6 25%, transparent 25%),
			linear-gradient(-45deg, #f3f4f6 25%, transparent 25%),
			linear-gradient(45deg, transparent 75%, #f3f4f6 75%),
			linear-gradient(-45deg, transparent 75%, #f3f4f6 75%);
		background-size: 16px 16px;
		background-position:
			0 0,
			0 8px,
			8px -8px,
			-8px 0;
	}
</style>
