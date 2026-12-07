// Copyright (c) 2026 developerasaad
// All rights reserved.

package parties

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"

	// Register the PNG decoder for image.Decode.
	_ "image/png"

	"golang.org/x/image/webp"

	"github.com/rwcarlsen/goexif/exif"
)

// Party document image processing — Go-native (no subprocess
// workarounds), mirroring the reference pipeline exactly:
//
//	decode → correct EXIF orientation → cap the longest side at 2560 px
//	(never upscale) → re-encode as JPEG (quality 85)
//
// Re-encoding strips ALL source metadata (EXIF/GPS/color profiles) as a
// side effect — the output carries pixels only. Every image type is
// normalized to image/jpeg: these are identity/declaration documents
// where universal browser preview matters more than alpha/animation
// fidelity.
const (
	imageMaxDimension = 2560
	imageJPEGQuality  = 85
)

// processDocumentImage normalizes one sniffed image. A decode failure is
// an invalid-file error, never a silently-accepted passthrough.
func processDocumentImage(data []byte) ([]byte, error) {
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fileInvalid("The image file could not be processed. It may be corrupted.")
	}

	oriented := applyExifOrientation(data, decoded)
	capped := capDimensions(oriented)

	var output bytes.Buffer
	if err := jpeg.Encode(&output, capped, &jpeg.Options{Quality: imageJPEGQuality}); err != nil {
		return nil, fileInvalid("The image file could not be processed. It may be corrupted.")
	}
	if output.Len() == 0 {
		return nil, fileInvalid("The image file could not be processed. It may be corrupted.")
	}
	return output.Bytes(), nil
}

// applyExifOrientation returns the orientation-corrected image. EXIF is
// read from the original bytes (JPEG only; PNG/WebP carry no EXIF
// orientation in practice — a missing/invalid EXIF leaves the pixels
// untouched).
func applyExifOrientation(original []byte, img image.Image) image.Image {
	orientation := readExifOrientation(original)
	if orientation <= 1 || orientation > 8 {
		return img
	}
	return orientImage(img, orientation)
}

// readExifOrientation extracts the EXIF Orientation tag (1–8); 0 when
// absent or unreadable.
func readExifOrientation(data []byte) int {
	metadata, err := exif.Decode(bytes.NewReader(data))
	if err != nil {
		return 0
	}
	tag, err := metadata.Get(exif.Orientation)
	if err != nil {
		return 0
	}
	value, err := tag.Int(0)
	if err != nil {
		return 0
	}
	return value
}

// orientImage applies one EXIF orientation transform. The
// transformations follow the EXIF specification:
//
//	2 = flip horizontal    3 = rotate 180     4 = flip vertical
//	5 = transpose          6 = rotate 90 CW   7 = transverse
//	8 = rotate 270 CW
func orientImage(img image.Image, orientation int) image.Image {
	bounds := img.Bounds()
	width, height := bounds.Dx(), bounds.Dy()

	switch orientation {
	case 2, 3, 4:
		out := image.NewRGBA(image.Rect(0, 0, width, height))
		for y := 0; y < height; y++ {
			for x := 0; x < width; x++ {
				px := img.At(bounds.Min.X+x, bounds.Min.Y+y)
				switch orientation {
				case 2:
					out.Set(width-1-x, y, px)
				case 3:
					out.Set(width-1-x, height-1-y, px)
				case 4:
					out.Set(x, height-1-y, px)
				}
			}
		}
		return out
	case 5, 6, 7, 8:
		// The 90° family — dimensions swap.
		out := image.NewRGBA(image.Rect(0, 0, height, width))
		for y := 0; y < height; y++ {
			for x := 0; x < width; x++ {
				px := img.At(bounds.Min.X+x, bounds.Min.Y+y)
				switch orientation {
				case 5: // transpose
					out.Set(y, x, px)
				case 6: // rotate 90 CW
					out.Set(height-1-y, x, px)
				case 7: // transverse
					out.Set(height-1-y, width-1-x, px)
				case 8: // rotate 270 CW (90 CCW)
					out.Set(y, width-1-x, px)
				}
			}
		}
		return out
	}
	return img
}

// capDimensions scales the image down when its longest side exceeds the
// cap; never upscales. Box-filter sampling keeps down-scaled identity
// documents legible (the reference used canvas scaling; the product
// contract is the dimension cap + re-encode, not a specific filter).
func capDimensions(img image.Image) image.Image {
	bounds := img.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	if width <= imageMaxDimension && height <= imageMaxDimension {
		return img
	}

	scale := float64(imageMaxDimension) / float64(maxInt(width, height))
	newWidth := maxInt(1, int(float64(width)*scale+0.5))
	newHeight := maxInt(1, int(float64(height)*scale+0.5))

	out := image.NewRGBA(image.Rect(0, 0, newWidth, newHeight))
	for y := 0; y < newHeight; y++ {
		// Box filter: average the source rows covered by this target row.
		y0 := bounds.Min.Y + y*height/newHeight
		y1 := bounds.Min.Y + (y+1)*height/newHeight
		if y1 <= y0 {
			y1 = y0 + 1
		}
		for x := 0; x < newWidth; x++ {
			x0 := bounds.Min.X + x*width/newWidth
			x1 := bounds.Min.X + (x+1)*width/newWidth
			if x1 <= x0 {
				x1 = x0 + 1
			}
			out.Set(x, y, averageColor(img, x0, x1, y0, y1))
		}
	}
	return out
}

// averageColor averages a rectangle of pixels (the box filter core).
func averageColor(img image.Image, x0, x1, y0, y1 int) color.Color {
	var sumR, sumG, sumB, sumA, count uint64
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			r, g, b, a := img.At(x, y).RGBA()
			sumR += uint64(r)
			sumG += uint64(g)
			sumB += uint64(b)
			sumA += uint64(a)
			count++
		}
	}
	if count == 0 {
		return color.RGBA{}
	}
	return color.RGBA64{
		R: uint16(sumR / count),
		G: uint16(sumG / count),
		B: uint16(sumB / count),
		A: uint16(sumA / count),
	}
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// webpRegistered keeps the WebP decoder import attached to this pipeline.
var webpRegistered = webp.Decode
