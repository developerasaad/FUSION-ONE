// Copyright (c) 2026 developerasaad
// All rights reserved.

// The text pipeline — an exact port of pdfkit's text layout: the LineWrapper
// (UAX #14 breaking, greedy accumulation, long-word splitting, auto page
// continuation), the fragment emitter (baseline anchoring, alignment,
// character spacing, kerned TJ arrays), and the measurement entry points.
package pdf

import (
	"math"
	"strings"
)

// TextOptions mirrors the pdfkit text options the Prestige renderers use.
// A zero Width means "wrap at the page's right margin" (pdfkit's default
// when width is omitted), exactly like the reference.
type TextOptions struct {
	Width            float64
	Align            string // "", "left", "center", "right"
	CharacterSpacing float64
}

// lineOptions is the per-line state the wrapper hands the fragment emitter
// (pdfkit mutates the same options object through emitLine).
type lineOptions struct {
	width            float64
	align            string
	characterSpacing float64
	// Set by emitLine:
	textWidth float64
	wordCount int
	lineWidth float64
}

// Font sets the current face (pdfkit font).
func (d *Document) Font(name string) *Document {
	f := faceFor(name)
	if f == nil {
		panic("pdf: unknown font " + name)
	}
	d.fontFace = f
	return d
}

// FontSize sets the current size (pdfkit fontSize).
func (d *Document) FontSize(size float64) *Document {
	d.fontSize = size
	return d
}

// currentLineHeight is pdfkit's currentLineHeight(includeGap).
func (d *Document) currentLineHeight(includeGap bool) float64 {
	return d.currentFace().lineHeight(d.fontSize, includeGap)
}

// WidthOfString measures with the current face and no character spacing
// (pdfkit's default widthOfString call).
func (d *Document) WidthOfString(s string) float64 {
	return d.widthOfString(s, 0)
}

func (d *Document) widthOfString(s string, characterSpacing float64) float64 {
	n := len([]rune(s))
	return d.currentFace().widthOfString(s, d.fontSize) + characterSpacing*float64(n-1)
}

// Text draws a string at (x, y) — pdfkit's text() with default line breaking.
func (d *Document) Text(str string, x, y float64, opts TextOptions) {
	d.x, d.y = x, y
	width := opts.Width
	if width == 0 {
		width = A4Width - d.x
	}
	if width < 0 {
		width = 0
	}
	base := lineOptions{width: width, align: opts.Align, characterSpacing: opts.CharacterSpacing}
	w := d.newLineWrapper(base, false)
	w.onLine = d.drawLine
	w.wrap(str)
}

// HeightOfString measures the wrapped height with the current font/size —
// pdfkit's heightOfString (never emits content, never breaks pages).
func (d *Document) HeightOfString(str string, opts TextOptions) float64 {
	x, y := d.x, d.y
	width := opts.Width
	if width == 0 {
		width = A4Width - d.x
	}
	if width < 0 {
		width = 0
	}
	base := lineOptions{width: width, align: opts.Align, characterSpacing: opts.CharacterSpacing}
	w := d.newLineWrapper(base, true)
	w.onLine = func(text string, lo *lineOptions) {
		d.y += d.currentLineHeight(true)
	}
	w.wrap(str)
	height := d.y - y
	d.x, d.y = x, y
	return height
}

// drawLine is pdfkit's _line with a wrapper: draw the fragment at the
// cursor, then advance y by the line height.
func (d *Document) drawLine(text string, lo *lineOptions) {
	d.fragment(text, d.x, d.y, lo)
	d.y += d.currentLineHeight(true)
}

// fragment is pdfkit's _fragment for standard fonts: alignment anchoring,
// ascender-based baseline, the flip/restore wrapper, and the kerned TJ.
func (d *Document) fragment(text string, x, y float64, lo *lineOptions) {
	text = strings.ReplaceAll(text, "\n", "")
	if len([]rune(text)) == 0 {
		return
	}
	if lo != nil && lo.width > 0 {
		switch lo.align {
		case "right":
			textWidth := d.widthOfString(jsTrimRight(text), lo.characterSpacing)
			x += lo.lineWidth - textWidth
		case "center":
			x += lo.lineWidth/2 - lo.textWidth/2
		case "justify":
			// Never used by the Prestige documents.
		}
	}
	f := d.currentFace()
	dy := float64(f.ascender) / 1000 * d.fontSize
	run := f.encode(text)
	d.useFont(f)

	d.Save()
	d.Transform(1, 0, 0, -1, 0, A4Height)
	y = A4Height - y - dy
	d.emit("BT")
	d.emit("1 0 0 1 %s %s Tm", num(x), num(y))
	d.emit("/%s %s Tf", f.fontLabel, num(d.fontSize))
	if lo != nil && lo.characterSpacing != 0 {
		d.emit("%s Tc", num(lo.characterSpacing))
	}

	// The TJ array: hex segments closed by negative kern adjustments
	// (pdfkit's addSegment/flush over the glyph positions).
	commands := make([]string, 0, 4)
	last := 0
	addSegment := func(cur int) {
		if last < cur {
			var hex strings.Builder
			for _, part := range run.hexParts[last:cur] {
				hex.WriteString(part)
			}
			advance := run.positions[cur-1].xAdvance - run.positions[cur-1].advanceWidth
			commands = append(commands, "<"+hex.String()+"> "+num(-float64(advance)))
		}
		last = cur
	}
	for i := range run.positions {
		if run.positions[i].xAdvance != run.positions[i].advanceWidth {
			addSegment(i + 1)
		}
	}
	addSegment(len(run.positions))
	if len(commands) > 0 {
		d.emit("[%s] TJ", strings.Join(commands, " "))
	}
	d.emit("ET")
	d.Restore()
}

// jsTrimRight strips trailing JS \s characters.
func jsTrimRight(s string) string {
	return strings.TrimRightFunc(s, func(r rune) bool {
		switch r {
		case ' ', '\t', '\n', '\v', '\f', '\r', 0x00a0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
			return true
		}
		return r >= 0x2000 && r <= 0x200a || r == 0x180e
	})
}

// fround reproduces JS Math.fround (float32 rounding).
func fround(v float64) float64 { return float64(float32(v)) }

// lineWrapper is pdfkit's LineWrapper for one wrap() run.
type lineWrapper struct {
	doc              *Document
	base             lineOptions
	lineWidth        float64
	spaceLeft        float64
	characterSpacing float64
	startX, startY   float64
	column           int
	columns          int
	maxY             float64
	measuring        bool // height=Infinity mode: never continue onto a new page
	onLine           func(text string, lo *lineOptions)

	// wrap() state.
	buffer    []rune
	textWidth float64
	wc        int
	continueY float64
}

func (d *Document) newLineWrapper(base lineOptions, measuring bool) *lineWrapper {
	return &lineWrapper{
		doc:              d,
		base:             base,
		lineWidth:        base.width,
		spaceLeft:        base.width,
		characterSpacing: base.characterSpacing,
		startX:           d.x,
		startY:           d.y,
		column:           1,
		columns:          1,
		maxY:             math.Inf(1),
		measuring:        measuring,
	}
}

// wordWidth is pdfkit's wrapper.wordWidth.
func (w *lineWrapper) wordWidth(word string) float64 {
	return w.doc.widthOfString(word, w.characterSpacing) + w.characterSpacing
}

// canFit is pdfkit's canFit (no soft hyphens in the document repertoire).
func (w *lineWrapper) canFit(width float64) bool {
	return width <= w.spaceLeft
}

// wrap is pdfkit's LineWrapper.wrap for the single-column, no-indent,
// no-ellipsis configuration the documents use.
func (w *lineWrapper) wrap(text string) {
	d := w.doc
	if !w.measuring {
		w.maxY = fround(A4Height) // page.maxY() with zero margins, PDFNumber'd
		nextY := d.y + d.currentLineHeight(true)
		if d.y > w.maxY || nextY > w.maxY {
			w.nextSection()
		}
	}
	w.buffer = nil
	w.textWidth = 0
	w.wc = 0
	w.continueY = d.y

	emitLine := func() {
		w.base.textWidth = w.textWidth
		w.base.wordCount = w.wc
		w.base.lineWidth = w.lineWidth
		w.continueY = d.y
		w.onLine(string(w.buffer), &w.base)
	}

	w.eachWord(text, func(word string, width float64, bk lbBreak, last *lbBreak) {
		if last == nil || last.required {
			w.spaceLeft = w.lineWidth
		}
		if w.canFit(width) {
			w.buffer = append(w.buffer, []rune(word)...)
			w.textWidth += width
			w.wc++
		}
		if bk.required || !w.canFit(width) {
			lh := d.currentLineHeight(true)
			if bk.required {
				if width > w.spaceLeft {
					emitLine()
					w.buffer = []rune(word)
					w.textWidth = width
					w.wc = 1
				}
			}
			emitLine()
			if !w.measuring && fround(d.y+lh) > w.maxY {
				w.nextSection()
			}
			if bk.required {
				w.spaceLeft = w.lineWidth
				w.buffer = nil
				w.textWidth = 0
				w.wc = 0
			} else {
				w.spaceLeft = w.lineWidth - width
				w.buffer = []rune(word)
				w.textWidth = width
				w.wc = 1
			}
		} else {
			w.spaceLeft -= width
		}
	})
	if w.wc > 0 {
		emitLine()
	}
	d.x = w.startX
}

// nextSection is pdfkit's nextSection for one column: continue the text on a
// fresh page (re-emitting the fill color there, like the reference).
func (w *lineWrapper) nextSection() {
	d := w.doc
	d.AddPage()
	w.startY = 0
	w.maxY = fround(A4Height)
	d.x = w.startX
	if d.lastFillColor != "" {
		d.FillColor(d.lastFillColor)
	}
}

// eachWord is pdfkit's eachWord: iterate UAX #14 break opportunities,
// splitting over-long words with the grow/shrink fitting loop.
func (w *lineWrapper) eachWord(text string, fn func(word string, width float64, bk lbBreak, last *lbBreak)) {
	runes := []rune(text)
	breaker := newLineBreaker(text)
	wordWidths := map[string]float64{}
	wordWidth := func(word string) float64 {
		if cached, ok := wordWidths[word]; ok {
			return cached
		}
		v := w.wordWidth(word)
		wordWidths[word] = v
		return v
	}

	var last *lbBreak
	for {
		bk := breaker.nextBreak()
		if bk == nil {
			break
		}
		start := 0
		if last != nil {
			start = last.position
		}
		word := string(runes[start:bk.position])
		width := wordWidth(word)
		if width > w.lineWidth {
			lbk := last
			remaining := []rune(word)
			for len(remaining) > 0 {
				var l int
				if width > w.spaceLeft {
					l = int(math.Ceil(w.spaceLeft / (width / float64(len(remaining)))))
					width = wordWidth(string(remaining[:l]))
				} else {
					l = len(remaining)
				}
				mightGrow := width <= w.spaceLeft && l < len(remaining)
				mustShrink := width > w.spaceLeft && l > 0
				for mustShrink || mightGrow {
					if mustShrink {
						l--
						width = wordWidth(string(remaining[:l]))
						mustShrink = width > w.spaceLeft && l > 0
					} else {
						l++
						width = wordWidth(string(remaining[:l]))
						mustShrink = width > w.spaceLeft && l > 0
						mightGrow = width <= w.spaceLeft && l < len(remaining)
					}
				}
				if l == 0 && w.spaceLeft == w.lineWidth {
					l = 1
				}
				fbk := lbBreak{required: bk.required || l < len(remaining)}
				fn(string(remaining[:l]), width, fbk, lbk)
				lbk = &lbBreak{required: false}
				remaining = remaining[l:]
				width = wordWidth(string(remaining))
			}
		} else {
			fn(word, width, *bk, last)
		}
		last = bk
	}
}
