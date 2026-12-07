// Copyright (c) 2026 developerasaad
// All rights reserved.

// Standard-font faces (Helvetica family) with the exact AFM metrics, WinAnsi
// encoding, and kerning pdfkit uses — the width, advance, and kern numbers
// must match the reference renderer bit for bit.
package pdf

import (
	"fmt"
	"sync"
)

// face is one standard-14 font face with AFM-derived metrics (per-1000-em
// units, exactly like pdfkit's AFMFont).
type face struct {
	name       string
	ascender   int
	descender  int
	bbox       [4]int
	xHeight    int
	capHeight  int
	widths     map[string]int16
	kern       map[[2]string]int16
	lineGap    int
	fontLabel  string // /F1.. in page resources
	dictionary *fontObject
}

var (
	faceOnce                                               sync.Once
	helveticaFace, helveticaBoldFace, helveticaObliqueFace *face
	faceByName                                             map[string]*face
)

func initFaces() {
	faceOnce.Do(func() {
		helveticaFace = buildFace(&HelveticaMetrics, "F1")
		helveticaBoldFace = buildFace(&HelveticaBoldMetrics, "F2")
		helveticaObliqueFace = buildFace(&HelveticaObliqueMetrics, "F3")
		faceByName = map[string]*face{
			"Helvetica":         helveticaFace,
			"Helvetica-Bold":    helveticaBoldFace,
			"Helvetica-Oblique": helveticaObliqueFace,
		}
	})
}

// buildFace mirrors pdfkit's AFMFont constructor: the width map by glyph
// name, the kern map decoded from the delta-encoded pairs, and the bbox-based
// line gap.
func buildFace(m *faceMetrics, label string) *face {
	widths := make(map[string]int16, len(m.glyphNames))
	for i, name := range m.glyphNames {
		widths[name] = m.glyphWidths[i]
	}
	kern := make(map[[2]string]int16)
	names := m.glyphNames
	for i, amount := range m.kernAmounts {
		pairID := int32(0)
		for _, delta := range m.kernDeltas[i] {
			pairID += delta
			left := int(pairID) / len(names)
			right := int(pairID) % len(names)
			kern[[2]string{names[left], names[right]}] = int16(amount)
		}
	}
	return &face{
		name:      m.name,
		ascender:  m.ascender,
		descender: m.descender,
		bbox:      m.bbox,
		xHeight:   m.xHeight,
		capHeight: m.capHeight,
		widths:    widths,
		kern:      kern,
		lineGap:   m.bbox[3] - m.bbox[1] - (m.ascender - m.descender),
		fontLabel: label,
	}
}

func faceFor(name string) *face {
	initFaces()
	return faceByName[name]
}

// lineHeight mirrors PDFFont.lineHeight: (ascender + gap − descender)/1000 × size.
func (f *face) lineHeight(size float64, includeGap bool) float64 {
	gap := 0
	if includeGap {
		gap = f.lineGap
	}
	return float64(f.ascender+gap-f.descender) / 1000 * size
}

type glyphPos struct {
	// xAdvance is the advance width plus the kerning to the next glyph.
	xAdvance int
	// advanceWidth is the bare glyph width.
	advanceWidth int
}

// encodedRun is a string encoded into WinAnsi bytes plus per-glyph metrics.
type encodedRun struct {
	// hexParts is one hex string per character (pdfkit's encodeText pushes
	// — multi-digit for code points outside WinAnsi, exactly as the
	// reference emits them).
	hexParts []string
	// positions carries the per-glyph advances (kerned) and bare widths.
	positions []glyphPos
	runes     []rune
}

// encode mirrors AFMFont.encode: per character, the WinAnsi byte (or the raw
// code point when unmapped) plus the glyph positions with kerned advances.
func (f *face) encode(s string) encodedRun {
	runes := []rune(s)
	out := encodedRun{runes: runes, hexParts: make([]string, 0, len(runes))}
	for i, r := range runes {
		b := codeForRune(r)
		// res.push(char.toString(16)) — lowercase hex of the value (the raw
		// code point when outside WinAnsi, exactly as the reference emits).
		out.hexParts = append(out.hexParts, fmt.Sprintf("%x", b))

		glyph := glyphForRune(r)
		advance := int(f.widthOf(glyph))
		if next := i + 1; next < len(runes) {
			advance += int(f.kernOf(glyph, glyphForRune(runes[next])))
		}
		out.positions = append(out.positions, glyphPos{
			xAdvance:     advance,
			advanceWidth: int(f.widthOf(glyph)),
		})
	}
	return out
}

// widthOf mirrors AFMFont.widthOfGlyph (0 for unknown glyphs).
func (f *face) widthOf(glyph string) int16 {
	if w, ok := f.widths[glyph]; ok {
		return w
	}
	return 0
}

func (f *face) kernOf(left, right string) int16 {
	return f.kern[[2]string{left, right}]
}

// widthOfString mirrors StandardFont.widthOfString: the sum of kerned
// advances × size/1000.
func (f *face) widthOfString(s string, size float64) float64 {
	runes := []rune(s)
	width := 0
	for i, r := range runes {
		glyph := glyphForRune(r)
		w := int(f.widthOf(glyph))
		if next := i + 1; next < len(runes) {
			w += int(f.kernOf(glyph, glyphForRune(runes[next])))
		}
		width += w
	}
	return float64(width) * size / 1000
}

// codeForRune mirrors encodeText: WIN_ANSI_MAP[code] || code (the raw code
// point survives when unmapped — the reference pushes it into the hex string
// verbatim).
func codeForRune(r rune) int {
	if b, ok := winAnsiMap[r]; ok {
		return int(b)
	}
	return int(r)
}

// glyphForRune mirrors characterToGlyph: characters[WIN_ANSI_MAP[code] ||
// code] || '.notdef' (indices outside the 256-entry table resolve to .notdef
// with a zero advance, as in the reference).
func glyphForRune(r rune) string {
	code := codeForRune(r)
	if code >= 0 && code < len(winAnsiGlyphs) {
		return winAnsiGlyphs[code]
	}
	return ".notdef"
}

// fontObject is the indirect font dictionary each face contributes to the
// PDF (a non-embedded Type1 base-14 reference, exactly like pdfkit).
type fontObject struct {
	baseFont string
}
