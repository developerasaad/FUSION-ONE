// Copyright (c) 2026 developerasaad
// All rights reserved.

package pdf

import (
	"os"
	"testing"
)

// TestEngineParityRender renders the engine-parity fixture (the exact
// drawing sequence of .ztmp/m11-engine/engine-reference.ts) so the harness
// can compare the rasters. Skipped unless FUSIONONE_RENDER_PARITY is set —
// the comparison itself runs in TestEngineParityCompare.
func TestEngineParityRender(t *testing.T) {
	if os.Getenv("FUSIONONE_RENDER_PARITY") == "" {
		t.Skip("set FUSIONONE_RENDER_PARITY=1 to render the parity fixture")
	}
	dir := os.Getenv("FUSIONONE_PARITY_DIR")
	if dir == "" {
		dir = "/home/z/my-project/.ztmp/m11-engine"
	}
	buf := renderEngineParityFixture(t, dir)
	if err := os.WriteFile(dir+"/go.pdf", buf, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Logf("go.pdf written: %d bytes", len(buf))
}

func renderEngineParityFixture(t *testing.T, dir string) []byte {
	t.Helper()
	read := func(name string) []byte {
		data, err := os.ReadFile(dir + "/" + name)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}

	const (
		black = "#111111"
		gold  = "#C9A227"
		white = "#FFFFFF"
		tp    = "#111111"
		ts    = "#6B7280"
		tl    = "#9CA3AF"
		brd   = "#E5E7EB"
		tbg   = "#F6FBF6"
		ttx   = "#2D6A35"
	)
	icons := map[string]string{
		"phone":  "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z",
		"email":  "M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2zM22 6 12 13 2 6",
		"mapPin": "M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0zM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
	}

	d := NewDocument()
	drawIcon := func(path string, x, y float64) {
		s := 10.0 / 24.0
		d.Save()
		d.Translate(x, y)
		d.Scale(s)
		d.LineWidth(2)
		d.StrokeColor(gold)
		d.Path(path)
		d.Stroke()
		d.Restore()
	}

	// ── Page 1 ────────────────────────────────────────────────────────────
	d.Rect(0, 0, 595.28, 2.25)
	d.FillColor(gold)
	d.Fill()
	d.Rect(33, 18.25, 36, 36)
	d.LineWidth(1.1)
	d.StrokeColor(black)
	d.Stroke()
	d.Font("Helvetica-Bold").FontSize(15).FillColor(black)
	initials := "FU"
	initH := d.HeightOfString(initials, TextOptions{})
	d.Text(initials, 33, 18.25+(36-initH)/2, TextOptions{Width: 36, Align: "center"})

	d.Font("Helvetica-Bold").FontSize(14).FillColor(black)
	d.Text("Fusion Gadgets Premium Store", 33+46, 18.25+8, TextOptions{})
	d.Font("Helvetica").FontSize(6.75).FillColor(ts)
	d.Text("GSTIN: 27AAAAA0000A1Z5", 33+46, 18.25+26, TextOptions{})

	rightX := 595.28 - 33.0
	contactY := 18.25 + 2.5
	contactLine := func(text, icon string, wrapWidth float64) {
		d.Font("Helvetica").FontSize(6.75).FillColor(ts)
		h := d.HeightOfString(text, TextOptions{Width: wrapWidth})
		textW := d.WidthOfString(text)
		drawIcon(icons[icon], rightX-min(textW, wrapWidth)-14, contactY-1)
		d.Text(text, rightX-wrapWidth, contactY, TextOptions{Width: wrapWidth, Align: "right"})
		contactY += h + 6.6
	}
	contactLine("+91 98765 43210", "phone", 110)
	contactLine("hello@fusiongadgets.in", "email", 110)
	contactLine("Shop 4, Main Road, Andheri West, Mumbai, Maharashtra 400053, India", "mapPin", 240)

	d.MoveTo(0, 71.3)
	d.LineTo(595.28, 71.3)
	d.LineWidth(1.5)
	d.StrokeColor(black)
	d.Stroke()

	// Billing block.
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(gold)
	d.Text("BILL TO", 33, 95.3, TextOptions{CharacterSpacing: 0.9})
	d.Font("Helvetica-Bold").FontSize(12).FillColor(tp)
	d.Text("Rahul Vijaykumar Sharma", 33, 95.3+17, TextOptions{})
	d.Font("Helvetica").FontSize(7.1).FillColor(ts)
	d.Text("Flat 12B, Sunrise Apartments, Linking Road, Bandra West, Mumbai 400050, Maharashtra", 33, 95.3+37, TextOptions{Width: 254})
	d.Font("Helvetica-Bold").FontSize(7.1).FillColor(tp)
	d.Text("Contact No.", 33, 95.3+54.5, TextOptions{})
	d.Font("Helvetica").FillColor(ts)
	d.Text("919876543210", 33+54, 95.3+54.5, TextOptions{})
	d.MoveTo(595.28/2, 95.3)
	d.LineTo(595.28/2, 190.7-24)
	d.LineWidth(0.75)
	d.StrokeColor(brd)
	d.Stroke()
	d.Font("Helvetica-Bold").FontSize(21).FillColor(black)
	d.Text("TAX INVOICE", 595.28/2+12, 95.3-5, TextOptions{})
	metaRows := []struct{ label, value string }{
		{"INVOICE NO.", "SAL-2026-27-0123"},
		{"DATE", "2026-04-01"},
	}
	for i, row := range metaRows {
		y := 95.3 + 22 + float64(i)*10
		d.Font("Helvetica-Bold").FontSize(6.75).FillColor(tp)
		d.Text(row.label, 595.28/2+12, y, TextOptions{CharacterSpacing: 0.375})
		d.Font("Helvetica").FontSize(7.1).FillColor(ts)
		d.Text(row.value, 595.28/2+12+67.5, y, TextOptions{})
	}
	d.MoveTo(0, 190.7)
	d.LineTo(595.28, 190.7)
	d.LineWidth(0.75)
	d.StrokeColor(brd)
	d.Stroke()

	// Items table.
	currentY := 205.7
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(ts)
	d.Text("ITEMS PURCHASED", 33, currentY, TextOptions{CharacterSpacing: 0.9})
	currentY = 225.3
	d.Rect(33, currentY, 595.28-66, 21.75)
	d.FillColor(black)
	d.Fill()
	d.Font("Helvetica-Bold").FontSize(6.75).FillColor(white)
	type col struct {
		x, w  float64
		align string
	}
	COLS := map[string]col{
		"idx":      {42, 25.56, "left"},
		"desc":     {67.56, 224.96, "left"},
		"qty":      {292.52, 46.02, "center"},
		"rate":     {330, 90.35, "right"},
		"discount": {395, 81.59, "right"},
		"amount":   {465, 88.28, "right"},
	}
	for _, c := range []struct {
		key, label string
	}{{"idx", "#"}, {"desc", "ITEM DESCRIPTION"}, {"qty", "QTY"}, {"rate", "RATE (MRP)"}, {"discount", "DISCOUNT"}, {"amount", "AMOUNT"}} {
		cc := COLS[c.key]
		d.Text(c.label, cc.x, currentY+7.5, TextOptions{Width: cc.w, Align: cc.align, CharacterSpacing: 0.6})
	}
	currentY += 21.75

	type row struct {
		desc, sub, rate, disc, amount string
		trade                         bool
	}
	rows := []row{
		{"Apple iPhone 15 Pro Max Titanium Natural", "8/256 \u2022 Blue Titanium \u2022 IMEI: 490154203237518", "1,45,000.00 Rs.", "\u2013 5,000.00 Rs.", "1,40,000.00 Rs.", false},
		{"Samsung Galaxy S23 Ultra with S-Pen Included in Box", "12/256 \u2022 Cream \u2022 IMEI: 356789010123481", "95,000.00 Rs.", "\u2014", "95,000.00 Rs.", false},
		{"OnePlus 9 Pro", "IMEI: 111111111111111", "8,000.00 Rs.", "\u2014", "8,000.00 Rs.", true},
		{"AWKWARD WAVY YELLOW JACKET WITH QUARTZ ZIPPER ACCESSORY", "", "1,23,45,678.00 Rs.", "\u2013 10,000.00 Rs.", "1,23,35,678.00 Rs.", false},
	}
	for idx, r := range rows {
		isLast := idx == len(rows)-1
		txtColor := tp
		if r.trade {
			txtColor = ttx
		}
		d.Font("Helvetica-Bold").FontSize(7.1)
		descHeight := d.HeightOfString(r.desc, TextOptions{Width: COLS["desc"].w})
		subHeight := 0.0
		if r.sub != "" {
			d.Font("Helvetica").FontSize(6.375)
			subHeight = d.HeightOfString(r.sub, TextOptions{Width: COLS["desc"].w})
		}
		rowHeight := max30(descHeight + subHeight + b2f(r.sub != "")*2.25 + 10.5*2 + 8)
		if r.trade {
			d.Rect(33, currentY, 595.28-66, rowHeight)
			d.FillColor(tbg)
			d.Fill()
		}
		yOffset := currentY + 10.5
		d.Font("Helvetica").FontSize(7.1).FillColor(txtColor)
		d.Text(itoa(idx+1), COLS["idx"].x, yOffset, TextOptions{Width: COLS["idx"].w, Align: COLS["idx"].align})
		d.Font("Helvetica-Bold").FillColor(txtColor)
		d.Text(r.desc, COLS["desc"].x, yOffset, TextOptions{Width: COLS["desc"].w, Align: COLS["desc"].align})
		if r.sub != "" {
			d.Font("Helvetica").FontSize(6.375)
			if r.trade {
				d.FillColor("#4B8B55")
			} else {
				d.FillColor(ts)
			}
			d.Text(r.sub, COLS["desc"].x, yOffset+descHeight+2.25, TextOptions{Width: COLS["desc"].w, Align: COLS["desc"].align})
		}
		d.Font("Helvetica").FontSize(7.1).FillColor(txtColor)
		d.Text("1", COLS["qty"].x, yOffset, TextOptions{Width: COLS["qty"].w, Align: COLS["qty"].align})
		d.Text(r.rate, COLS["rate"].x, yOffset, TextOptions{Width: COLS["rate"].w, Align: COLS["rate"].align})
		d.Text(r.disc, COLS["discount"].x, yOffset, TextOptions{Width: COLS["discount"].w, Align: COLS["discount"].align})
		d.Text(r.amount, COLS["amount"].x, yOffset, TextOptions{Width: COLS["amount"].w, Align: COLS["amount"].align})
		currentY += rowHeight
		if !isLast {
			d.MoveTo(33, currentY)
			d.LineTo(595.28-33, currentY)
			d.LineWidth(0.75)
			if r.trade {
				d.StrokeColor("#D1EAD4")
			} else {
				d.StrokeColor(brd)
			}
			d.Stroke()
		}
	}

	// Amount bar.
	barMidY := currentY + 15 + 21 + 30/2
	d.Rect(329.4, currentY+15+21, 232.88, 30)
	d.FillColor(black)
	d.Fill()
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(white)
	d.Text("GRAND TOTAL", 329.4+12, barMidY-(718.0/2000)*8.25, TextOptions{CharacterSpacing: 0.75})
	d.Font("Helvetica-Bold").FontSize(11.25).FillColor(gold)
	d.Text("2,43,000.00 Rs.", 329.4, barMidY-(718.0/2000)*11.25, TextOptions{Width: 232.88 - 12, Align: "right", CharacterSpacing: 0.375})

	// Amount in words (wrapping).
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(tl)
	d.Text("AMOUNT IN WORDS", 33, currentY+36, TextOptions{CharacterSpacing: 0.9})
	d.Font("Helvetica-Oblique").FontSize(7.1).FillColor(tp)
	d.Text("Two Lakh Forty Three Thousand Rupees Only \u2014 with a very long trailing description that must wrap over multiple lines to exercise the line breaker", 33, currentY+50, TextOptions{Width: 240})

	// ── Page 2 ────────────────────────────────────────────────────────────
	d.AddPage()
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(ts)
	d.Text("PAYMENT HISTORY", 33, 71.3+24, TextOptions{CharacterSpacing: 0.9})
	y := 71.3 + 44.0
	d.Rect(33, y, 595.28-66, 18)
	d.FillColor(black)
	d.Fill()
	d.Font("Helvetica-Bold").FontSize(6.75).FillColor(white)
	d.Text("DATE", 45, y+5.75, TextOptions{CharacterSpacing: 0.5})
	d.Text("PAYMENT MODE", 253, y+5.75, TextOptions{CharacterSpacing: 0.5})
	d.Text("AMOUNT", 33, y+5.75, TextOptions{Width: 595.28 - 66 - 12, Align: "right", CharacterSpacing: 0.5})
	y += 18
	pays := [][3]string{
		{"01 Apr 2026", "UPI", "10,000.00 Rs."},
		{"03 Apr 2026", "Cash", "19,000.00 Rs."},
		{"10 Apr 2026", "HDFC Cheque 004512", "50,000.00 Rs."},
	}
	stripe := false
	for _, p := range pays {
		if stripe {
			d.Rect(33, y, 595.28-66, 17)
			d.FillColor("#FAFAFA")
			d.Fill()
		}
		stripe = !stripe
		d.Font("Helvetica").FontSize(7.6).FillColor(ts)
		d.Text(p[0], 45, y+4.75, TextOptions{})
		d.Text(p[1], 253, y+4.75, TextOptions{})
		d.Font("Helvetica-Bold").FontSize(7.6).FillColor(tp)
		d.Text(p[2], 33, y+4.75, TextOptions{Width: 595.28 - 66 - 12, Align: "right"})
		d.MoveTo(33, y+17)
		d.LineTo(595.28-33, y+17)
		d.LineWidth(0.5)
		d.StrokeColor(brd)
		d.Stroke()
		y += 17
	}

	// Images.
	d.Image(read("assets/logo-rgba.png"), 200, y+20, ImageOptions{Fit: [2]float64{120, 60}, Align: "center", Valign: "center"})
	d.Image(read("assets/logo.jpg"), 200, y+100, ImageOptions{Fit: [2]float64{120, 60}, Align: "center", Valign: "center"})
	d.Image(read("assets/photo-rgb.png"), 380, y+20, ImageOptions{Fit: [2]float64{120, 60}, Align: "center", Valign: "center"})

	// Centered full-width text.
	d.Font("Helvetica-Oblique").FontSize(10).FillColor(tl)
	d.Text("Continued on next page...", 33, 500, TextOptions{Width: 595.28 - 66, Align: "center"})

	// Signature block.
	sigX := 595.28 - 33 - 142.5
	d.Font("Helvetica-Oblique").FontSize(6.75).FillColor(ts)
	d.Text("For Fusion Gadgets Premium Store", sigX, 560, TextOptions{})
	d.MoveTo(sigX, 560+8)
	d.LineTo(sigX+142.5, 560+8)
	d.LineWidth(0.75)
	d.StrokeColor(black)
	d.Stroke()
	d.Font("Helvetica-Bold").FontSize(6.75).FillColor(black)
	d.Text("FUSION GADGETS PREMIUM STORE", sigX, 560+8+5.25, TextOptions{Width: 142.5, Align: "center", CharacterSpacing: 0.6})
	d.Font("Helvetica").FontSize(6).FillColor(ts)
	d.Text("Authorized Signatory", sigX, 560+8+16.5, TextOptions{Width: 142.5, Align: "center"})

	// Footer on all buffered pages.
	for i := 0; i < d.PageCount(); i++ {
		d.SwitchToPage(i)
		d.Rect(0, 817.89, 595.28, 24)
		d.FillColor(black)
		d.Fill()
		d.Font("Helvetica-Bold").FontSize(6.75).FillColor(gold)
		d.Text("FUSION GADGETS PREMIUM STORE", 33, 817.89+8.5, TextOptions{CharacterSpacing: 0.75})
		d.Font("Helvetica").FontSize(6).FillColor("#6B7280")
		d.Text("This is a computer-generated invoice. No signature required if digitally authenticated.", 33+130, 817.89+9.5, TextOptions{Width: 300, Align: "right"})
		d.Font("Helvetica").FontSize(6.75).FillColor(white)
		d.Text("Page "+itoa(i+1)+" of "+itoa(d.PageCount()), 33, 817.89+9.5, TextOptions{Width: 595.28 - 66, Align: "right"})
	}

	return d.Bytes()
}

func max30(v float64) float64 {
	if v < 30 {
		return 30
	}
	return v
}

func b2f(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

func min(a, b float64) float64 {
	if a < b {
		return a
	}
	return b
}
