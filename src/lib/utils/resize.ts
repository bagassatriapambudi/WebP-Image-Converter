export type ResizeMode = 'none' | 'percentage' | 'dimensions';

export interface ResizeOptions {
	mode: ResizeMode;
	percentage?: number;
	width?: number;
	height?: number;
	maintainAspectRatio?: boolean;
	preventUpscale?: boolean;
}

export function calculateTargetDimensions(
	origW: number,
	origH: number,
	resize: ResizeOptions
): { targetWidth: number; targetHeight: number } {
	if (!resize || resize.mode === 'none') {
		return { targetWidth: origW, targetHeight: origH };
	}

	const noUpscale = resize.preventUpscale ?? true;

	if (resize.mode === 'percentage') {
		let scale = (resize.percentage ?? 100) / 100;
		if (!Number.isFinite(scale) || scale <= 0) scale = 1;
		if (noUpscale && scale > 1) scale = 1;

		return {
			targetWidth: Math.max(1, Math.round(origW * scale)),
			targetHeight: Math.max(1, Math.round(origH * scale))
		};
	}

	// Mode: 'dimensions'
	const reqW = resize.width && resize.width > 0 ? resize.width : undefined;
	const reqH = resize.height && resize.height > 0 ? resize.height : undefined;
	const lockAspect = resize.maintainAspectRatio ?? true;

	if (!reqW && !reqH) {
		return { targetWidth: origW, targetHeight: origH };
	}

	if (lockAspect) {
		let scale = 1;
		if (reqW && reqH) {
			// Fit proportionally inside the bounding box (Width x Height)
			scale = Math.min(reqW / origW, reqH / origH);
		} else if (reqW) {
			scale = reqW / origW;
		} else if (reqH) {
			scale = reqH / origH;
		}

		if (noUpscale && scale > 1) scale = 1;

		return {
			targetWidth: Math.max(1, Math.round(origW * scale)),
			targetHeight: Math.max(1, Math.round(origH * scale))
		};
	}

	// Unlocked aspect ratio (exact dimensions)
	let finalW = reqW ?? origW;
	let finalH = reqH ?? origH;

	if (noUpscale) {
		finalW = Math.min(finalW, origW);
		finalH = Math.min(finalH, origH);
	}

	return {
		targetWidth: Math.max(1, Math.round(finalW)),
		targetHeight: Math.max(1, Math.round(finalH))
	};
}
