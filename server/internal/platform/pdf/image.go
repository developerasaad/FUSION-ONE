// Copyright (c) 2026 developerasaad
// All rights reserved.

// Image embedding — a port of pdfkit's PDFImage: JPEG passthrough (DCTDecode
// with EXIF orientation and CMYK decode handling) and PNG embedding (raw
// IDAT passthrough with PNG predictors, palette/transparency support, alpha
// splitting, and interlace decoding — mirroring png-js).
package pdf

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"fmt"
	"math"
)

// imageXObject is one embedded image (plus its optional SMask and palette
// stream, which the document writer emits as their own objects).
type imageXObject struct {
	label       string
	width       int
	height      int
	orientation int // EXIF orientation (1 for plain PNGs)

	bits        int
	colorSpace  string // DeviceGray / DeviceRGB / DeviceCMYK / Indexed
	filter      string // DCTDecode / FlateDecode
	decode      string // optional /Decode array body (CMYK JPEGs)
	decodeParms string // optional /DecodeParms body
	mask        string // optional /Mask array body
	palette     []byte // Indexed palette stream (colorSpace == "Indexed")
	smask       *imageXObject
	stream      []byte
}

// openImage sniffs and parses the image data (pdfkit PDFImage.open).
func openImage(data []byte, label string) (*imageXObject, error) {
	if len(data) > 2 && data[0] == 0xff && data[1] == 0xd8 {
		return openJPEG(data, label)
	}
	if len(data) > 4 && data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4e && data[3] == 0x47 {
		return openPNG(data, label)
	}
	return nil, fmt.Errorf("unknown image format")
}

// dictBody assembles the object dictionary body (without << >>).
func (img *imageXObject) dictBody() string {
	body := fmt.Sprintf(" /Type /XObject /Subtype /Image /BitsPerComponent %d /Width %d /Height %d",
		img.bits, img.width, img.height)
	if img.colorSpace == "Indexed" {
		body += fmt.Sprintf(" /ColorSpace [ /Indexed /DeviceRGB %d PALETTE_REF ]", len(img.palette)/3-1)
	} else {
		body += " /ColorSpace /" + img.colorSpace
	}
	body += " /Filter /" + img.filter
	if img.decode != "" {
		body += " /Decode " + img.decode
	}
	if img.decodeParms != "" {
		body += " /DecodeParms " + img.decodeParms
	}
	if img.mask != "" {
		body += " /Mask " + img.mask
	}
	if img.smask != nil {
		body += " /SMask SMASK_REF"
	}
	return body
}

// ── JPEG ───────────────────────────────────────────────────────────────────

var jpegSOFMarkers = map[uint16]bool{
	0xffc0: true, 0xffc1: true, 0xffc2: true, 0xffc3: true,
	0xffc5: true, 0xffc6: true, 0xffc7: true,
	0xffc9: true, 0xffca: true, 0xffcb: true, 0xffcd: true, 0xffce: true, 0xffcf: true,
}

func openJPEG(data []byte, label string) (*imageXObject, error) {
	img := &imageXObject{label: label, orientation: 1, filter: "DCTDecode"}
	if binary.BigEndian.Uint16(data[0:2]) != 0xffd8 {
		return nil, fmt.Errorf("SOI not found in JPEG")
	}
	if o := parseExifOrientation(data); o != 0 {
		img.orientation = o
	}
	pos := 2
	var marker uint16
	for pos < len(data) {
		for pos < len(data) && data[pos] != 0xff {
			pos++
		}
		if pos >= len(data) {
			break
		}
		marker = binary.BigEndian.Uint16(data[pos : pos+2])
		pos += 2
		if jpegSOFMarkers[marker] {
			break
		}
		if pos+2 > len(data) {
			return nil, fmt.Errorf("invalid JPEG")
		}
		pos += int(binary.BigEndian.Uint16(data[pos : pos+2]))
	}
	if !jpegSOFMarkers[marker] {
		return nil, fmt.Errorf("invalid JPEG")
	}
	pos += 2 // skip the precision byte position marker math below mirrors pdfkit
	bits := int(data[pos])
	pos++
	height := int(binary.BigEndian.Uint16(data[pos : pos+2]))
	pos += 2
	width := int(binary.BigEndian.Uint16(data[pos : pos+2]))
	pos += 2
	if width == 0 || height == 0 {
		return nil, fmt.Errorf("invalid JPEG dimensions")
	}
	switch data[pos] {
	case 1:
		img.colorSpace = "DeviceGray"
	case 3:
		img.colorSpace = "DeviceRGB"
	case 4:
		img.colorSpace = "DeviceCMYK"
		img.decode = "[1.0 0.0 1.0 0.0 1.0 0.0 1.0 0.0]"
	default:
		img.colorSpace = "DeviceRGB"
	}
	img.bits, img.width, img.height = bits, width, height
	img.stream = data
	return img, nil
}

// parseExifOrientation is pdfkit's EXIF orientation scanner (returns 0 when
// absent).
func parseExifOrientation(data []byte) int {
	if len(data) < 20 {
		return 0
	}
	pos := 2
	for pos < len(data)-4 {
		for pos < len(data) && data[pos] != 0xff {
			pos++
		}
		if pos >= len(data)-4 {
			return 0
		}
		marker := binary.BigEndian.Uint16(data[pos : pos+2])
		pos += 2
		if marker == 0xffda {
			return 0
		}
		if marker >= 0xffd0 && marker <= 0xffd9 || marker == 0xff01 {
			continue
		}
		if pos+2 > len(data) {
			return 0
		}
		segmentLength := int(binary.BigEndian.Uint16(data[pos : pos+2]))
		if marker == 0xffe1 && pos+8 <= len(data) {
			if string(data[pos+2:pos+8]) == "Exif\x00\x00" {
				tiffStart := pos + 8
				if tiffStart+8 > len(data) {
					return 0
				}
				byteOrder := string(data[tiffStart : tiffStart+2])
				little := byteOrder == "II"
				if !little && byteOrder != "MM" {
					return 0
				}
				read16 := func(o int) uint16 {
					if little {
						return binary.LittleEndian.Uint16(data[o : o+2])
					}
					return binary.BigEndian.Uint16(data[o : o+2])
				}
				read32 := func(o int) uint32 {
					if little {
						return binary.LittleEndian.Uint32(data[o : o+4])
					}
					return binary.BigEndian.Uint32(data[o : o+4])
				}
				if read16(tiffStart+2) != 42 {
					return 0
				}
				ifdPos := tiffStart + int(read32(tiffStart+4))
				if ifdPos+2 > len(data) {
					return 0
				}
				entryCount := int(read16(ifdPos))
				for i := 0; i < entryCount; i++ {
					entry := ifdPos + 2 + i*12
					if entry+12 > len(data) {
						return 0
					}
					if read16(entry) == 0x0112 { // Orientation
						return int(read16(entry + 8))
					}
				}
			}
		}
		pos += segmentLength
	}
	return 0
}

// ── PNG ────────────────────────────────────────────────────────────────────

type pngData struct {
	width, height   int
	bits            int
	colorType       int
	interlaceMethod int
	palette         []byte
	imgData         []byte // raw concatenated IDAT (still deflated)
	grayscaleTrans  *int
	rgbTrans        []byte
	indexedTrans    []byte
	colors          int
	colorSpace      string
	hasAlphaChannel bool
	pixelBitlength  int
}

func openPNG(data []byte, label string) (*imageXObject, error) {
	p, err := parsePNG(data)
	if err != nil {
		return nil, err
	}
	img := &imageXObject{label: label, width: p.width, height: p.height, orientation: 1, filter: "FlateDecode"}

	hasAlphaChannel := p.hasAlphaChannel
	isInterlaced := p.interlaceMethod == 1

	if hasAlphaChannel {
		img.bits = 8
	} else {
		img.bits = p.bits
	}
	if !hasAlphaChannel {
		predictor := 1
		if !isInterlaced {
			predictor = 15
		}
		img.decodeParms = fmt.Sprintf("<< /Predictor %d /Colors %d /BitsPerComponent %d /Columns %d >>",
			predictor, p.colors, p.bits, p.width)
	}
	if len(p.palette) == 0 {
		img.colorSpace = p.colorSpace
	} else {
		img.colorSpace = "Indexed"
		img.palette = p.palette
	}
	switch {
	case p.grayscaleTrans != nil:
		v := *p.grayscaleTrans
		img.mask = fmt.Sprintf("[%d %d]", v, v)
	case p.rgbTrans != nil:
		mask := ""
		for _, x := range p.rgbTrans {
			mask += fmt.Sprintf("%d %d ", x, x)
		}
		img.mask = "[" + mask[:len(mask)-1] + "]"
	case p.indexedTrans != nil:
		if err := embedIndexedAlpha(img, p, isInterlaced); err != nil {
			return nil, err
		}
	case hasAlphaChannel:
		if err := splitAlphaChannel(img, p); err != nil {
			return nil, err
		}
	}
	if isInterlaced && img.stream == nil {
		pixels, err := p.decodePixels()
		if err != nil {
			return nil, err
		}
		deflated, err := flateBytes(pixels)
		if err != nil {
			return nil, err
		}
		img.stream = deflated
	}
	if img.stream == nil {
		img.stream = p.imgData
	}
	return img, nil
}

// embedIndexedAlpha handles palette PNGs with a tRNS chunk (pdfkit's
// loadIndexedAlphaChannel).
func embedIndexedAlpha(img *imageXObject, p *pngData, isInterlaced bool) error {
	pixels, err := p.decodePixels()
	if err != nil {
		return err
	}
	alphaChannel := make([]byte, p.width*p.height)
	for j := 0; j < len(pixels) && j < len(alphaChannel); j++ {
		alphaChannel[j] = p.indexedTrans[pixels[j]]
	}
	if isInterlaced {
		deflated, err := flateBytes(pixels)
		if err != nil {
			return err
		}
		img.stream = deflated
	}
	smaskBytes, err := flateBytes(alphaChannel)
	if err != nil {
		return err
	}
	img.smask = &imageXObject{
		label:      img.label + "-s",
		width:      p.width,
		height:     p.height,
		bits:       8,
		colorSpace: "DeviceGray",
		filter:     "FlateDecode",
		decode:     "[0 1]",
		stream:     smaskBytes,
	}
	return nil
}

// splitAlphaChannel handles color types 4/6 (pdfkit's splitAlphaChannel).
func splitAlphaChannel(img *imageXObject, p *pngData) error {
	pixels, err := p.decodePixels()
	if err != nil {
		return err
	}
	colorCount := p.colors
	pixelCount := p.width * p.height
	imgData := make([]byte, pixelCount*colorCount)
	alphaChannel := make([]byte, pixelCount)
	i, px, a := 0, 0, 0
	skipByteCount := 0
	if p.bits == 16 {
		skipByteCount = 1
	}
	for i < len(pixels) {
		for c := 0; c < colorCount; c++ {
			imgData[px] = pixels[i]
			px++
			i++
			i += skipByteCount
		}
		if i >= len(pixels) {
			break
		}
		alphaChannel[a] = pixels[i]
		a++
		i++
		i += skipByteCount
	}
	colors, err := flateBytes(imgData)
	if err != nil {
		return err
	}
	alpha, err := flateBytes(alphaChannel)
	if err != nil {
		return err
	}
	img.stream = colors
	img.smask = &imageXObject{
		label:      img.label + "-s",
		width:      p.width,
		height:     p.height,
		bits:       8,
		colorSpace: "DeviceGray",
		filter:     "FlateDecode",
		decode:     "[0 1]",
		stream:     alpha,
	}
	return nil
}

// flateBytes compresses with the zlib wrapper (PDF FlateDecode streams are
// RFC 1950 — same as Node's zlib.deflateSync the reference uses).
func flateBytes(data []byte) ([]byte, error) {
	var buf bytes.Buffer
	w := zlib.NewWriter(&buf)
	if _, err := w.Write(data); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// parsePNG is the png-js constructor port: chunk scan collecting IHDR, PLTE,
// tRNS, and the concatenated IDAT stream.
func parsePNG(data []byte) (*pngData, error) {
	p := &pngData{}
	pos := 8
	for {
		if pos+8 > len(data) {
			return nil, fmt.Errorf("incomplete or corrupt PNG file")
		}
		chunkSize := int(binary.BigEndian.Uint32(data[pos : pos+4]))
		section := string(data[pos+4 : pos+8])
		pos += 8
		if pos+chunkSize+4 > len(data) && section != "IEND" {
			return nil, fmt.Errorf("incomplete or corrupt PNG file")
		}
		switch section {
		case "IHDR":
			p.width = int(binary.BigEndian.Uint32(data[pos : pos+4]))
			p.height = int(binary.BigEndian.Uint32(data[pos+4 : pos+8]))
			p.bits = int(data[pos+8])
			p.colorType = int(data[pos+9])
			p.interlaceMethod = int(data[pos+12])
		case "PLTE":
			p.palette = append([]byte(nil), data[pos:pos+chunkSize]...)
		case "IDAT":
			p.imgData = append(p.imgData, data[pos:pos+chunkSize]...)
		case "tRNS":
			switch p.colorType {
			case 3:
				p.indexedTrans = append([]byte(nil), data[pos:pos+chunkSize]...)
				if short := 255 - len(p.indexedTrans); short > 0 {
					for i := 0; i < short; i++ {
						p.indexedTrans = append(p.indexedTrans, 255)
					}
				}
			case 0:
				if chunkSize > 0 {
					v := int(data[pos])
					p.grayscaleTrans = &v
				}
			case 2:
				p.rgbTrans = append([]byte(nil), data[pos:pos+chunkSize]...)
			}
		case "IEND":
			switch p.colorType {
			case 0, 3, 4:
				p.colors = 1
			case 2, 6:
				p.colors = 3
			}
			p.hasAlphaChannel = p.colorType == 4 || p.colorType == 6
			colors := p.colors
			if p.hasAlphaChannel {
				colors++
			}
			p.pixelBitlength = p.bits * colors
			if p.colors == 1 {
				p.colorSpace = "DeviceGray"
			} else {
				p.colorSpace = "DeviceRGB"
			}
			return p, nil
		}
		pos += chunkSize + 4 // data + CRC
		if pos > len(data) {
			return nil, fmt.Errorf("incomplete or corrupt PNG file")
		}
	}
}

// decodePixels is the png-js unfiltering + de-interlacing port.
func (p *pngData) decodePixels() ([]byte, error) {
	if len(p.imgData) == 0 {
		return []byte{}, nil
	}
	data, err := zlibInflate(p.imgData)
	if err != nil {
		return nil, err
	}
	width, height := p.width, p.height
	pixelBytes := p.pixelBitlength / 8
	pixels := make([]byte, width*height*pixelBytes)
	pos := 0
	length := len(data)

	pass := func(x0, y0, dx, dy int, singlePass bool) error {
		w := int(math.Ceil(float64(width-x0) / float64(dx)))
		h := int(math.Ceil(float64(height-y0) / float64(dy)))
		if w <= 0 || h <= 0 {
			return nil
		}
		scanlineLength := pixelBytes * w
		var buffer []byte
		if singlePass {
			buffer = pixels
		} else {
			buffer = make([]byte, scanlineLength*h)
		}
		row, c := 0, 0
		for row < h && pos < length {
			filter := data[pos]
			pos++
			for i := 0; i < scanlineLength; i++ {
				if pos >= length {
					break
				}
				b := int(data[pos])
				pos++
				switch filter {
				case 0: // None
					buffer[c] = byte(b)
				case 1: // Sub
					left := 0
					if i >= pixelBytes {
						left = int(buffer[c-pixelBytes])
					}
					buffer[c] = byte((b + left) % 256)
				case 2: // Up
					col := (i - (i % pixelBytes)) / pixelBytes
					upper := 0
					if row != 0 {
						upper = int(buffer[(row-1)*scanlineLength+col*pixelBytes+(i%pixelBytes)])
					}
					buffer[c] = byte((upper + b) % 256)
				case 3: // Average
					col := (i - (i % pixelBytes)) / pixelBytes
					left := 0
					if i >= pixelBytes {
						left = int(buffer[c-pixelBytes])
					}
					upper := 0
					if row != 0 {
						upper = int(buffer[(row-1)*scanlineLength+col*pixelBytes+(i%pixelBytes)])
					}
					buffer[c] = byte((b + (left+upper)/2) % 256)
				case 4: // Paeth
					col := (i - (i % pixelBytes)) / pixelBytes
					left := 0
					if i >= pixelBytes {
						left = int(buffer[c-pixelBytes])
					}
					upper, upperLeft := 0, 0
					if row != 0 {
						upper = int(buffer[(row-1)*scanlineLength+col*pixelBytes+(i%pixelBytes)])
						if col != 0 {
							upperLeft = int(buffer[(row-1)*scanlineLength+(col-1)*pixelBytes+(i%pixelBytes)])
						}
					}
					pred := left + upper - upperLeft
					da := abs(pred - left)
					db := abs(pred - upper)
					dc := abs(pred - upperLeft)
					var paeth int
					if da <= db && da <= dc {
						paeth = left
					} else if db <= dc {
						paeth = upper
					} else {
						paeth = upperLeft
					}
					buffer[c] = byte((b + paeth) % 256)
				default:
					return fmt.Errorf("invalid filter algorithm: %d", filter)
				}
				c++
			}
			if !singlePass {
				pixelsPos := ((y0+row*dy)*width + x0) * pixelBytes
				bufferPos := row * scanlineLength
				for i := 0; i < w; i++ {
					for j := 0; j < pixelBytes; j++ {
						pixels[pixelsPos] = buffer[bufferPos]
						pixelsPos++
						bufferPos++
					}
					pixelsPos += (dx - 1) * pixelBytes
				}
			}
			row++
		}
		return nil
	}

	if p.interlaceMethod == 1 {
		for _, spec := range [][4]int{{0, 0, 8, 8}, {4, 0, 8, 8}, {0, 4, 4, 8}, {2, 0, 4, 4}, {0, 2, 2, 4}, {1, 0, 2, 2}, {0, 1, 1, 2}} {
			if err := pass(spec[0], spec[1], spec[2], spec[3], false); err != nil {
				return nil, err
			}
		}
	} else {
		if err := pass(0, 0, 1, 1, true); err != nil {
			return nil, err
		}
	}
	return pixels, nil
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

// zlibInflate decompresses a zlib-wrapped stream (PNG IDATs).
func zlibInflate(src []byte) ([]byte, error) {
	r, err := zlib.NewReader(bytes.NewReader(src))
	if err != nil {
		return nil, err
	}
	defer r.Close()
	var out bytes.Buffer
	if _, err := out.ReadFrom(r); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
