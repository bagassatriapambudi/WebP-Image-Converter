<script lang="ts">
	import { resolve } from '$app/paths';
	import avatar from '#lib/assets/125743117.webp';

	interface DependencyCredit {
		name: string;
		role: string;
		description: string;
		license: string;
		url: string;
	}

	const developer = {
		description:
			'Most of the code in the project you see here was written by AI, my role was limited to auditing the generated code, spotting mistakes, fixing errors, debugging and ensuring that the code functions as intended according to the initial requirements.',
		ctaText: 'See me more here ↓',
		avatarUrl: avatar,
		websiteUrl: 'https://bagassatriapambudi.github.io/'
	};

	const dependencies: DependencyCredit[] = [
		{
			name: '@jsquash/webp',
			role: 'WebAssembly WebP Encoder',
			description:
				'A WebAssembly port of Google’s official libwebp codec, enabling high-speed, consistent WebP encoding directly inside the browser across all modern platforms.',
			license: 'Apache-2.0 / BSD-3-Clause',
			url: 'https://www.npmjs.com/package/@jsquash/webp'
		},
		{
			name: 'fflate',
			role: 'Client-Side ZIP Archiver',
			description:
				'An ultra-fast, lightweight JavaScript compression library used to bundle multiple converted WebP files into a single downloadable .ZIP archive without server overhead.',
			license: 'MIT',
			url: 'https://www.npmjs.com/package/fflate'
		},
		{
			name: 'SvelteKit & Svelte 5',
			role: 'Application Framework',
			description:
				'Provides fine-grained reactivity and minimal runtime overhead so the interface remains responsive during heavy batch image conversions.',
			license: 'MIT',
			url: 'https://svelte.dev'
		},
		{
			name: 'Tailwind CSS',
			role: 'UI Styling',
			description:
				'Utility-first CSS framework powering the clean, responsive interface and layout components.',
			license: 'MIT',
			url: 'https://tailwindcss.com'
		}
	];
</script>

<div class="mx-auto max-w-4xl px-4 py-10">
	<header class="mb-8">
		<h1 class="text-3xl font-bold tracking-tight text-gray-900">About WebP Image Converter</h1>
		<p class="mt-2 text-base text-gray-600">
			A fast, privacy-first image optimization tool built to run entirely inside your web browser.
		</p>
	</header>

	<section class="mb-8 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
		<h2 class="text-lg font-semibold text-gray-900">How It Works & Key Features</h2>
		<p class="mt-2 text-sm leading-relaxed text-gray-600">
			Unlike traditional online converters that require uploading your files to a remote server,
			<strong>WebP Image Converter</strong> processes everything locally on your device using
			<strong>WebAssembly (WASM)</strong> and background <strong>Web Workers</strong>. Your images
			never leave your computer or phone.
		</p>

		<div class="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
			<div class="rounded-lg border border-gray-100 bg-gray-50/80 p-4">
				<h3 class="text-sm font-semibold text-gray-900">100% Private & Offline-Capable</h3>
				<p class="mt-1 text-xs leading-relaxed text-gray-600">
					Zero server uploads, zero file size limits imposed by cloud bandwidth, and complete data
					privacy for sensitive assets.
				</p>
			</div>

			<div class="rounded-lg border border-gray-100 bg-gray-50/80 p-4">
				<h3 class="text-sm font-semibold text-gray-900">Non-Blocking Web Worker Engine</h3>
				<p class="mt-1 text-xs leading-relaxed text-gray-600">
					Heavy pixel decoding and WebP compression run in a separate background thread so the user
					interface never freezes.
				</p>
			</div>

			<div class="rounded-lg border border-gray-100 bg-gray-50/80 p-4">
				<h3 class="text-sm font-semibold text-gray-900">Precision Resizing & Quality Control</h3>
				<p class="mt-1 text-xs leading-relaxed text-gray-600">
					Supports percentage scaling, custom pixel dimensions with aspect-ratio locking, upscale
					protection, and adjustable compression levels.
				</p>
			</div>

			<div class="rounded-lg border border-gray-100 bg-gray-50/80 p-4">
				<h3 class="text-sm font-semibold text-gray-900">Instant Batch Processing</h3>
				<p class="mt-1 text-xs leading-relaxed text-gray-600">
					Convert multiple JPG, PNG, AVIF, or WebP files at once and download them individually or
					bundled together in a single ZIP file.
				</p>
			</div>
		</div>
	</section>

	<section class="mb-8 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
		<h2 class="text-lg font-semibold text-gray-900">Open-Source Credits & Dependencies</h2>
		<p class="mt-1 text-sm text-gray-600">
			This project is made possible by the following open-source libraries and tools created by the
			developer community:
		</p>

		<div class="mt-5 divide-y divide-gray-100">
			{#each dependencies as dep (dep.name)}
				<div class="py-4 first:pt-0 last:pb-0">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex items-center gap-2">
							<a
								href={dep.url}
								target="_blank"
								rel="noopener noreferrer"
								class="font-semibold text-blue-600 hover:text-blue-700 hover:underline"
							>
								{dep.name}
							</a>
							<span class="rounded-md bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
								{dep.role}
							</span>
						</div>
						<span class="text-xs text-gray-400">License: {dep.license}</span>
					</div>
					<p class="mt-1.5 text-sm leading-relaxed text-gray-600">
						{dep.description}
					</p>
				</div>
			{/each}
		</div>

		<p class="mt-5 rounded-lg bg-blue-50/70 p-3 text-xs leading-relaxed text-blue-900">
			Special thanks to the maintainers of <strong>jSquash</strong> and Google’s
			<a
				href="https://developers.google.com/speed/webp"
				target="_blank"
				rel="noopener noreferrer"
				class="font-medium underline hover:text-blue-700"
			>
				libwebp
			</a>
			project for bringing native-speed WebP encoding to the web platform.
		</p>
	</section>

	<section class="mb-8 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
		<h2 class="text-lg font-semibold text-gray-900">About Me</h2>

		<div class="mt-4 flex flex-col items-center gap-6 sm:flex-row sm:items-start">
			<div
				class="h-24 w-24 shrink-0 overflow-hidden rounded-2xl border border-gray-200 bg-gray-50 shadow-sm"
			>
				<img src={developer.avatarUrl} alt="developer" class="h-full w-full object-cover" />
			</div>

			<div class="flex-1 text-center sm:text-left">
				<p class="text-sm leading-relaxed text-gray-600">
					{developer.description}
				</p>

				<p class="mt-3 text-xs font-medium text-gray-500">
					{developer.ctaText}
				</p>

				<div class="mt-2.5 flex flex-wrap justify-center gap-2.5 sm:justify-start">
					<a
						href={developer.websiteUrl}
						target="_blank"
						rel="noopener noreferrer"
						class="inline-flex items-center gap-2 rounded-lg bg-gray-900 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-gray-800"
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
							<circle cx="12" cy="12" r="10" />
							<path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
							<path d="M2 12h20" />
						</svg>
						<span>Visit My Links</span>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
							class="h-3.5 w-3.5 opacity-75"
							aria-hidden="true"
						>
							<path d="M15 3h6v6" />
							<path d="M10 14 21 3" />
							<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
						</svg>
					</a>
				</div>
			</div>
		</div>
	</section>

	<div>
		<a
			href={resolve('/')}
			class="inline-flex items-center gap-2 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-gray-800"
		>
			<span>← Back to Converter</span>
		</a>
	</div>
</div>
