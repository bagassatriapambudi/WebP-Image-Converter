import { encode } from '@jsquash/webp';
import { calculateTargetDimensions, type ResizeMode, type ResizeOptions } from '../utils/resize';

export type { ResizeMode, ResizeOptions };

export type ConvertRequest =
	| {
			id: string;
			source: 'file';
			file: File;
			quality: number;
			resize: ResizeOptions;
	  }
	| {
			id: string;
			source: 'raw';
			rgbaBuffer: ArrayBuffer;
			originalWidth: number;
			originalHeight: number;
			width: number;
			height: number;
			quality: number;
	  };

export interface ConvertResponse {
	id: string;
	buffer?: ArrayBuffer;
	originalWidth?: number;
	originalHeight?: number;
	width?: number;
	height?: number;
	error?: string;
}

self.onmessage = async (e: MessageEvent<ConvertRequest>) => {
	const req = e.data;

	try {
		if (req.source === 'raw') {
			const imageData = new ImageData(
				new Uint8ClampedArray(req.rgbaBuffer),
				req.width,
				req.height
			);
			const webpBuffer = await encode(imageData, { quality: req.quality });

			const response: ConvertResponse = {
				id: req.id,
				buffer: webpBuffer,
				originalWidth: req.originalWidth,
				originalHeight: req.originalHeight,
				width: req.width,
				height: req.height
			};

			(self as unknown as Worker).postMessage(response, [webpBuffer]);
			return;
		}

		// Alur raster: JPG, PNG, AVIF, WebP
		const bitmap = await createImageBitmap(req.file);
		const originalWidth = bitmap.width;
		const originalHeight = bitmap.height;

		const { targetWidth, targetHeight } = calculateTargetDimensions(
			originalWidth,
			originalHeight,
			req.resize
		);

		const canvas = new OffscreenCanvas(targetWidth, targetHeight);
		const ctx = canvas.getContext('2d');

		if (!ctx) {
			bitmap.close();
			throw new Error('Failed to initialize OffscreenCanvas.');
		}

		// Use high-quality interpolation when resizing images
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = 'high';

		ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
		bitmap.close();

		const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
		const webpBuffer = await encode(imageData, { quality: req.quality });

		const response: ConvertResponse = {
			id: req.id,
			buffer: webpBuffer,
			originalWidth,
			originalHeight,
			width: targetWidth,
			height: targetHeight
		};

		(self as unknown as Worker).postMessage(response, [webpBuffer]);
	} catch (err) {
		const response: ConvertResponse = {
			id: req.id,
			error: err instanceof Error ? err.message : 'Failed to convert image'
		};
		(self as unknown as Worker).postMessage(response);
	}
};
