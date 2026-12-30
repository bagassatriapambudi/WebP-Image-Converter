import { calculateTargetDimensions, type ResizeOptions } from './resize';

export interface DecodedSvgResult {
	rgbaBuffer: ArrayBuffer;
	originalWidth: number;
	originalHeight: number;
	width: number;
	height: number;
}

const MAX_CANVAS_SIDE = 16384;
const UNIT_TO_PX: Record<string, number> = {
	px: 1,
	pt: 96 / 72,
	pc: 16,
	in: 96,
	cm: 96 / 2.54,
	mm: 96 / 25.4
};

export function isSvgFile(file: File): boolean {
	return file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
}

function parseSvgLength(value: string | null): number | undefined {
	if (!value) return undefined;
	const match = value.trim().match(/^([0-9]*\.?[0-9]+)\s*(px|pt|pc|in|cm|mm)?$/i);
	if (!match) return undefined;

	const num = parseFloat(match[1]);
	const unit = (match[2] ?? 'px').toLowerCase();
	const px = num * (UNIT_TO_PX[unit] ?? 1);

	return Number.isFinite(px) && px > 0 ? px : undefined;
}

function parseViewBox(value: string | null): { width: number; height: number } | undefined {
	if (!value) return undefined;
	const parts = value
		.trim()
		.split(/[\s,]+/)
		.filter(Boolean)
		.map(Number);
	if (parts.length !== 4) return undefined;

	const width = parts[2];
	const height = parts[3];
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return undefined;
	}
	return { width, height };
}

function getSvgDimensions(svgEl: SVGSVGElement) {
	const rawW = parseSvgLength(svgEl.getAttribute('width'));
	const rawH = parseSvgLength(svgEl.getAttribute('height'));
	const vb = parseViewBox(svgEl.getAttribute('viewBox'));

	let width: number;
	let height: number;

	if (rawW && rawH) {
		width = rawW;
		height = rawH;
	} else if (rawW && vb) {
		width = rawW;
		height = (rawW * vb.height) / vb.width;
	} else if (rawH && vb) {
		width = (rawH * vb.width) / vb.height;
		height = rawH;
	} else if (vb) {
		width = vb.width;
		height = vb.height;
	} else {
		// Fallback default jika width, height, maupun viewBox tidak ada
		width = 300;
		height = 150;
	}

	return {
		originalWidth: Math.max(1, Math.round(width)),
		originalHeight: Math.max(1, Math.round(height)),
		rawWidth: width,
		rawHeight: height,
		hasViewBox: Boolean(vb)
	};
}

function loadImage(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error('Failed to rasterize SVG image.'));
		img.src = url;
	});
}

export async function decodeSvgToRgba(
	file: File,
	resize: ResizeOptions
): Promise<DecodedSvgResult> {
	const svgText = (await file.text()).replace(/^\uFEFF/, '');
	const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');

	if (doc.getElementsByTagName('parsererror').length > 0) {
		throw new Error('Invalid SVG markup.');
	}

	const root = doc.documentElement;
	if (!root || root.localName.toLowerCase() !== 'svg') {
		throw new Error('File does not contain a valid <svg> root element.');
	}

	const svgEl = root as unknown as SVGSVGElement;
	if (!svgEl.getAttribute('xmlns')) {
		svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
	}

	const { originalWidth, originalHeight, rawWidth, rawHeight, hasViewBox } =
		getSvgDimensions(svgEl);

	// Tambahkan viewBox sintetis supaya vektor tetap ikut diskalakan saat ukuran diubah
	if (!hasViewBox) {
		svgEl.setAttribute('viewBox', `0 0 ${rawWidth} ${rawHeight}`);
	}

	const { targetWidth, targetHeight } = calculateTargetDimensions(
		originalWidth,
		originalHeight,
		resize
	);

	if (targetWidth > MAX_CANVAS_SIDE || targetHeight > MAX_CANVAS_SIDE) {
		throw new Error(`SVG target size (${targetWidth}×${targetHeight} px) exceeds canvas limit.`);
	}

	svgEl.setAttribute('width', String(targetWidth));
	svgEl.setAttribute('height', String(targetHeight));
	svgEl.style.removeProperty('width');
	svgEl.style.removeProperty('height');

	if (resize.mode === 'dimensions' && resize.maintainAspectRatio === false) {
		svgEl.setAttribute('preserveAspectRatio', 'none');
	}

	const serialized = new XMLSerializer().serializeToString(svgEl);
	const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
	const url = URL.createObjectURL(blob);

	try {
		const img = await loadImage(url);
		const canvas = document.createElement('canvas');
		canvas.width = targetWidth;
		canvas.height = targetHeight;

		const ctx = canvas.getContext('2d');
		if (!ctx) {
			throw new Error('Failed to initialize 2D canvas context.');
		}

		ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

		let imageData: ImageData;
		try {
			imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
		} catch {
			throw new Error(
				'Cannot read SVG pixels (canvas may be tainted by <foreignObject> or restricted content).'
			);
		}

		return {
            rgbaBuffer: imageData.data.buffer,
            originalWidth,
            originalHeight,
            width: targetWidth,
            height: targetHeight
        };

	} finally {
		URL.revokeObjectURL(url);
	}
}
