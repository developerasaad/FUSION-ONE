// Copyright (c) 2026 developerasaad
// All rights reserved.

// The PDF document writer — a focused port of the pdfkit mechanics the
// Prestige document renderers use: buffered A4 pages in a top-down coordinate
// space (every page's content starts with the same flip transform pdfkit
// emits), standard-font text, vector paths, colors, and JPEG/PNG images.
package pdf

import (
	"bytes"
	"fmt"
	"math"
	"strconv"
	"strings"
)

// A4 dimensions (points) — the document size every Prestige document uses.
const (
	A4Width  = 595.28
	A4Height = 841.89
)

type pageData struct {
	content  []byte
	fonts    []string // face labels used on this page (ordered, unique)
	xobjects []string // image labels used on this page (ordered, unique)
}

// Document accumulates drawing commands over buffered pages and serializes
// to a complete PDF.
type Document struct {
	pages []*pageData
	cur   *pageData

	// Text state (pdfkit's current font/size).
	fontFace *face
	fontSize float64

	// Cursor (pdfkit's x/y — top-down).
	x, y float64

	// lastFillColor is re-emitted when a wrapped text continues onto a new
	// page (pdfkit's nextSection behavior).
	lastFillColor string

	// Vector state.
	fillRGB   [3]float64
	strokeRGB [3]float64
	fillSet   bool

	images []*imageXObject
	labels map[string]*imageXObject
}

// NewDocument creates an A4, zero-margin, buffered-pages document with its
// first page already added (autoFirstPage).
func NewDocument() *Document {
	d := &Document{labels: map[string]*imageXObject{}}
	initFaces()
	d.fontFace = faceFor("Helvetica")
	d.fontSize = 12
	d.AddPage()
	return d
}

// AddPage appends a fresh page and makes it current (pdfkit addPage —
// resets the cursor to the margins and re-emits the flip transform).
func (d *Document) AddPage() {
	d.pages = append(d.pages, &pageData{})
	d.cur = d.pages[len(d.pages)-1]
	d.x, d.y = 0, 0
	d.emit("1 0 0 -1 0 %s cm", num(A4Height))
}

// PageCount is the buffered page range count.
func (d *Document) PageCount() int { return len(d.pages) }

// SwitchToPage makes page index i (0-based) current — pdfkit switchToPage.
// Drawing continues on that page; pages are serialized in order regardless.
func (d *Document) SwitchToPage(i int) {
	if i < 0 || i >= len(d.pages) {
		panic(fmt.Sprintf("pdf: SwitchToPage(%d) out of range (%d pages)", i, len(d.pages)))
	}
	d.cur = d.pages[i]
}

// ── Content stream emission ────────────────────────────────────────────────

func (d *Document) emit(format string, args ...any) {
	d.cur.content = append(d.cur.content, []byte(fmt.Sprintf(format, args...))...)
	d.cur.content = append(d.cur.content, '\n')
}

// num formats a content-stream number the way pdfkit's PDFObject.number does
// (round to 1e-6, then the shortest round-trip decimal).
func num(v float64) string {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return "0"
	}
	r := math.Round(v*1e6) / 1e6
	if r == float64(int64(r)) && math.Abs(r) < 1e15 {
		return strconv.FormatInt(int64(r), 10)
	}
	return strconv.FormatFloat(r, 'f', -1, 64)
}

// ── Vector state ───────────────────────────────────────────────────────────

// Save pushes the graphics state (q).
func (d *Document) Save() { d.emit("q") }

// Restore pops the graphics state (Q).
func (d *Document) Restore() { d.emit("Q") }

// Rect appends a rectangle to the current path (re) — top-down coordinates,
// like pdfkit.
func (d *Document) Rect(x, y, w, h float64) {
	d.emit("%s %s %s %s re", num(x), num(y), num(w), num(h))
}

// MoveTo begins a path segment (m).
func (d *Document) MoveTo(x, y float64) { d.emit("%s %s m", num(x), num(y)) }

// LineTo extends the path (l).
func (d *Document) LineTo(x, y float64) { d.emit("%s %s l", num(x), num(y)) }

// LineWidth sets the stroke width (w).
func (d *Document) LineWidth(w float64) { d.emit("%s w", num(w)) }

// FillColor sets the fill color from a hex string (DeviceRGB scn).
func (d *Document) FillColor(hex string) {
	d.fillRGB = hexToRGB(hex)
	d.fillSet = true
	d.lastFillColor = hex
	d.emit("/DeviceRGB cs")
	d.emit("%s scn", rgbString(d.fillRGB))
}

// StrokeColor sets the stroke color from a hex string (DeviceRGB SCN).
func (d *Document) StrokeColor(hex string) {
	d.strokeRGB = hexToRGB(hex)
	d.emit("/DeviceRGB CS")
	d.emit("%s SCN", rgbString(d.strokeRGB))
}

// Fill paints the current path (f).
func (d *Document) Fill() { d.emit("f") }

// Stroke strokes the current path (S).
func (d *Document) Stroke() { d.emit("S") }

// Translate applies a translation transform (cm).
func (d *Document) Translate(x, y float64) { d.Transform(1, 0, 0, 1, x, y) }

// Scale applies a uniform scale transform (cm).
func (d *Document) Scale(s float64) { d.Transform(s, 0, 0, s, 0, 0) }

// Transform applies an arbitrary transform (cm) — pdfkit's matrix order.
func (d *Document) Transform(m11, m12, m21, m22, dx, dy float64) {
	if m11 == 1 && m12 == 0 && m21 == 0 && m22 == 1 && dx == 0 && dy == 0 {
		return
	}
	d.emit("%s %s %s %s %s %s cm", num(m11), num(m12), num(m21), num(m22), num(dx), num(dy))
}

// Path appends an SVG path string to the current path (pdfkit doc.path).
func (d *Document) Path(path string) {
	applySVGPath(d, path)
}

// ── Fonts ──────────────────────────────────────────────────────────────────

func (d *Document) currentFace() *face {
	if d.fontFace == nil {
		panic("pdf: no font set")
	}
	return d.fontFace
}

// useFont records that the current face is referenced on the current page.
func (d *Document) useFont(f *face) {
	for _, l := range d.cur.fonts {
		if l == f.fontLabel {
			return
		}
	}
	d.cur.fonts = append(d.cur.fonts, f.fontLabel)
}

// ── Images ─────────────────────────────────────────────────────────────────

// ImageOptions mirrors the pdfkit image options the renderers use.
type ImageOptions struct {
	Fit    [2]float64
	Align  string // "", "center", "right"
	Valign string // "", "center", "bottom"
}

// Image embeds and places an image — the pdfkit algorithm including EXIF
// orientation handling and fit/align/valign box math.
func (d *Document) Image(data []byte, x, y float64, opts ImageOptions) {
	img, err := openImage(data, fmt.Sprintf("I%d", len(d.images)+1))
	if err != nil {
		panic("pdf: image: " + err.Error())
	}
	if _, seen := d.labels[img.label]; !seen {
		d.images = append(d.images, img)
		d.labels[img.label] = img
	}
	for _, l := range d.cur.xobjects {
		if l == img.label {
			goto placed
		}
	}
	d.cur.xobjects = append(d.cur.xobjects, img.label)
placed:

	width, height := float64(img.width), float64(img.height)
	if img.orientation > 4 {
		width, height = height, width
	}
	w, h := width, height
	var bw, bh float64
	if opts.Fit != ([2]float64{}) {
		bw, bh = opts.Fit[0], opts.Fit[1]
		bp := bw / bh
		ip := width / height
		if ip > bp {
			w = bw
			h = bw / ip
		} else {
			h = bh
			w = bh * ip
		}
	}
	if opts.Fit != ([2]float64{}) {
		if opts.Align == "center" {
			x = x + bw/2 - w/2
		} else if opts.Align == "right" {
			x = x + bw - w
		}
		if opts.Valign == "center" {
			y = y + bh/2 - h/2
		} else if opts.Valign == "bottom" {
			y = y + bh - h
		}
	}

	// Orientation handling mirrors pdfkit's switch exactly (including the
	// rotate-before-transform interplay for EXIF orientations 3–8).
	rotateAngle := 0.0
	var originX, originY float64
	wTransform, hTransform, xTransform, yTransform := w, h, x, y
	switch img.orientation {
	case 1, 0:
		hTransform = -h
		yTransform += h
	case 2:
		wTransform, hTransform = -w, -h
		xTransform += w
		yTransform += h
	case 3:
		originX, originY = x, y
		hTransform = -h
		xTransform -= w
		rotateAngle = 180
	case 4:
		// pdfkit's case 4 applies no flip at all.
	case 5:
		originX, originY = x, y
		wTransform, hTransform = h, w
		yTransform -= hTransform
		rotateAngle = 90
	case 6:
		originX, originY = x, y
		wTransform, hTransform = h, -w
		rotateAngle = 90
	case 7:
		originX, originY = x, y
		hTransform, wTransform = -w, -h
		xTransform += h
		rotateAngle = 90
	case 8:
		originX, originY = x, y
		wTransform, hTransform = h, -w
		xTransform -= h
		yTransform += w
		rotateAngle = -90
	}

	d.Save()
	if rotateAngle != 0 {
		d.rotate(rotateAngle, originX, originY)
	}
	d.Transform(wTransform, 0, 0, hTransform, xTransform, yTransform)
	d.emit("/%s Do", img.label)
	d.Restore()
}

// rotate mirrors pdfkit's rotate(angle, {origin}) — a rotation transform
// translated so the origin point stays fixed.
func (d *Document) rotate(angle, x, y float64) {
	rad := angle * math.Pi / 180
	cos := math.Cos(rad)
	sin := math.Sin(rad)
	// [x,y] = origin: x -= x·cos − y·sin; y -= x·sin + y·cos
	x -= x*cos - y*sin
	y -= x*sin + y*cos
	d.Transform(cos, sin, -sin, cos, x, y)
}

// ── Serialization ──────────────────────────────────────────────────────────

// Bytes serializes the complete PDF.
func (d *Document) Bytes() []byte {
	var buf bytes.Buffer
	offsets := []int{} // object number → byte offset (1-based objects)

	writeObject := func(body string, stream []byte) {
		offsets = append(offsets, buf.Len())
		buf.WriteString(fmt.Sprintf("%d 0 obj\n", len(offsets)))
		if stream != nil {
			// Every stream dictionary carries its exact /Length.
			body = strings.TrimRight(body, " >>") + fmt.Sprintf(" /Length %d >>", len(stream))
		}
		buf.WriteString(body)
		if stream != nil {
			buf.WriteString("\nstream\n")
			buf.Write(stream)
			buf.WriteString("\nendstream")
		}
		buf.WriteString("\nendobj\n")
	}

	buf.WriteString("%PDF-1.3\n%\xFF\xFF\xFF\xFF\n")

	// Object 1: catalog. Object 2: pages.
	nPages := len(d.pages)
	fontsUsed := map[string]*face{}
	var fontOrder []*face
	for _, p := range d.pages {
		for _, label := range p.fonts {
			if _, ok := fontsUsed[label]; !ok {
				f := labelToFace(label)
				fontsUsed[label] = f
				fontOrder = append(fontOrder, f)
			}
		}
	}

	// Assign object numbers: 1 catalog, 2 pages, then per page: page dict +
	// content stream, then fonts, then images.
	type objRef struct{ num int }
	pageObjNums := make([]int, nPages)
	contentObjNums := make([]int, nPages)
	next := 3
	for i := 0; i < nPages; i++ {
		pageObjNums[i] = next
		contentObjNums[i] = next + 1
		next += 2
	}
	fontObjNums := map[string]int{}
	for _, f := range fontOrder {
		fontObjNums[f.fontLabel] = next
		next++
	}
	imageObjNums := map[string]int{}
	for _, img := range d.images {
		imageObjNums[img.label] = next
		next++
	}

	// 1: Catalog.
	writeObject("<< /Type /Catalog /Pages 2 0 R >>", nil)
	// 2: Pages.
	kids := make([]string, nPages)
	for i := range kids {
		kids[i] = fmt.Sprintf("%d 0 R", pageObjNums[i])
	}
	writeObject(fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", strings.Join(kids, " "), nPages), nil)

	// Pages + content streams.
	for i, p := range d.pages {
		res := &strings.Builder{}
		res.WriteString("<< /ProcSet [ /PDF /Text /ImageB /ImageC /ImageI ] ")
		if len(p.fonts) > 0 {
			res.WriteString("/Font << ")
			for _, label := range p.fonts {
				fmt.Fprintf(res, "/%s %d 0 R ", label, fontObjNums[label])
			}
			res.WriteString(">> ")
		}
		if len(p.xobjects) > 0 {
			res.WriteString("/XObject << ")
			for _, label := range p.xobjects {
				fmt.Fprintf(res, "/%s %d 0 R ", label, imageObjNums[label])
			}
			res.WriteString(">> ")
		}
		res.WriteString(">>")
		dict := fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %s %s] /Contents %d 0 R /Resources %s >>",
			num(A4Width), num(A4Height), contentObjNums[i], res.String())
		writeObject(dict, nil)
		writeObject("<< >>", p.content)
	}

	// Fonts (non-embedded base-14 with WinAnsiEncoding — same as pdfkit).
	for _, f := range fontOrder {
		writeObject(fmt.Sprintf("<< /Type /Font /BaseFont /%s /Subtype /Type1 /Encoding /WinAnsiEncoding >>", f.name), nil)
	}

	// Images (each may carry a palette stream and an SMask object).
	type pendingImage struct {
		img     *imageXObject
		palette int // object number of the palette stream (0 when none)
		smask   int // object number of the SMask (0 when none)
	}
	nextExtra := func() int { next++; return next - 1 }
	pending := make([]pendingImage, len(d.images))
	for i, img := range d.images {
		p := pendingImage{img: img}
		if img.palette != nil {
			p.palette = nextExtra()
		}
		if img.smask != nil {
			p.smask = nextExtra()
		}
		pending[i] = p
	}
	for _, p := range pending {
		body := p.img.dictBody()
		if p.palette != 0 {
			body = strings.Replace(body, "PALETTE_REF", fmt.Sprintf("%d 0 R", p.palette), 1)
		}
		if p.smask != 0 {
			body = strings.Replace(body, "SMASK_REF", fmt.Sprintf("%d 0 R", p.smask), 1)
		}
		writeObject("<<"+body+" >>", p.img.stream)
	}
	for _, p := range pending {
		if p.palette != 0 {
			writeObject("<< >>", p.img.palette)
		}
		if p.smask != 0 {
			writeObject("<<"+p.img.smask.dictBody()+" >>", p.img.smask.stream)
		}
	}

	xrefOffset := buf.Len()
	total := len(offsets) + 1
	buf.WriteString(fmt.Sprintf("xref\n0 %d\n", total))
	buf.WriteString("0000000000 65535 f \n")
	for _, off := range offsets {
		buf.WriteString(fmt.Sprintf("%010d 00000 n \n", off))
	}
	buf.WriteString(fmt.Sprintf("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", total, xrefOffset))
	return buf.Bytes()
}

func labelToFace(label string) *face {
	initFaces()
	for _, f := range faceByName {
		if f.fontLabel == label {
			return f
		}
	}
	panic("pdf: unknown font label " + label)
}

// ── Color helpers ──────────────────────────────────────────────────────────

func hexToRGB(hex string) [3]float64 {
	hex = strings.TrimPrefix(hex, "#")
	if len(hex) == 3 {
		hex = string([]byte{hex[0], hex[0], hex[1], hex[1], hex[2], hex[2]})
	}
	var v int64
	fmt.Sscanf(hex, "%x", &v)
	return [3]float64{float64(v>>16) / 255, float64((v>>8)&0xff) / 255, float64(v&0xff) / 255}
}

func rgbString(c [3]float64) string {
	return fmt.Sprintf("%s %s %s", num(c[0]), num(c[1]), num(c[2]))
}
