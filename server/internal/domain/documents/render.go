// Copyright (c) 2026 developerasaad
// All rights reserved.

// The shared Prestige rendering blocks every document builds on: the PDF
// lifecycle wrapper, branding image loading, and the common visual sections
// (header, party+meta, signature, footer, amount bar). Ported 1:1 from the
// reference documents/render.ts.
package documents

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"fusionone.com/server/internal/platform/brandingcache"
	"fusionone.com/server/internal/platform/pdf"
)

// branding holds the resolved logo/signature images for one render. nil
// bytes mean the imageless Prestige variant; degraded marks a render
// where a CONFIGURED asset failed to load (absent branding — nothing
// configured — is NOT degraded: an intentionally imageless document is
// canonical).
type branding struct {
	logo      []byte
	signature []byte
	degraded  bool
}

// loadBranding resolves the store's logo + signature through the branding
// asset cache (bounded, singleflight, failure backoff): the immutable
// object key (backend object-storage retrieval). A missing key means no
// branding is configured. The two loads run in parallel; the window is
// recorded as the composition's branding stage.
func loadBranding(ctx context.Context, store *Store, assets *brandingcache.Assets) branding {
	fetchStart := time.Now()
	var logoKey, sigKey string
	if store != nil {
		logoKey = deref(store.LogoKey)
		sigKey = deref(store.SignatureKey)
	}
	// The two loads run in parallel into goroutine-LOCAL results that are
	// joined after Wait — the previous shape wrote the shared `degraded`
	// field from both goroutines (a data race under -race).
	var (
		wg                        sync.WaitGroup
		logo, signature           []byte
		logoDegraded, sigDegraded bool
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		logo, logoDegraded = loadBrandingImage(ctx, assets, logoKey)
	}()
	go func() {
		defer wg.Done()
		signature, sigDegraded = loadBrandingImage(ctx, assets, sigKey)
	}()
	wg.Wait()
	stageTimingsFrom(ctx).addBranding(time.Since(fetchStart))
	return branding{logo: logo, signature: signature, degraded: logoDegraded || sigDegraded}
}

// loadBrandingImage loads one image through the cache by its immutable
// object key. The second return reports "configured but failed" (the
// degraded-PDF signal).
func loadBrandingImage(ctx context.Context, assets *brandingcache.Assets, key string) ([]byte, bool) {
	if key == "" {
		return nil, false // nothing configured → absent, not degraded
	}
	data := assets.GetBytes(ctx, key)
	return data, data == nil
}

// drawIcon draws a gold contact icon: the 24-unit viewBox path scaled to
// 10pt, stroked (the reference drawIcon).
func drawIcon(d *pdf.Document, path string, x, y float64) {
	s := 10.0 / 24.0
	d.Save()
	d.Translate(x, y)
	d.Scale(s)
	d.LineWidth(2)
	d.StrokeColor(prestigeColors.gold)
	d.Path(path)
	d.Stroke()
	d.Restore()
}

// numberToWords converts an amount to en-IN words (lakh/crore) for the
// amount-in-words lines — the exact reference algorithm.
func numberToWords(num int64) string {
	if num == 0 {
		return "Zero Rupees Only"
	}
	var a = [...]string{"", "One ", "Two ", "Three ", "Four ", "Five ", "Six ", "Seven ", "Eight ", "Nine ", "Ten ", "Eleven ", "Twelve ", "Thirteen ", "Fourteen ", "Fifteen ", "Sixteen ", "Seventeen ", "Eighteen ", "Nineteen "}
	var b = [...]string{"", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"}

	inWords := func(n int64) string {
		str := ""
		if n > 99 {
			str += a[n/100] + "Hundred "
			n %= 100
		}
		if n > 19 {
			str += b[n/10] + " "
			n %= 10
		}
		str += a[n]
		return str
	}

	result := ""
	if num > 9999999 {
		result += inWords(num/10000000) + "Crore "
		num %= 10000000
	}
	if num > 99999 {
		result += inWords(num/100000) + "Lakh "
		num %= 100000
	}
	if num > 999 {
		result += inWords(num/1000) + "Thousand "
		num %= 1000
	}
	result += inWords(num)
	return strings.TrimSpace(result) + " Rupees Only"
}

// fmtStatementDate formats a YYYY-MM-DD date as the payment documents'
// display form (04 Oct 2026) — en-IN short month; unparseable values pass
// through (the reference behavior).
func fmtStatementDate(value string) string {
	if value == "" {
		return ""
	}
	if len(value) >= 10 {
		var y, m, d int
		if _, err := fmt.Sscanf(value[:10], "%d-%d-%d", &y, &m, &d); err == nil && validDate(y, m, d) {
			return fmt.Sprintf("%02d %s %d", d, shortMonth(m), y)
		}
	}
	return value
}

var shortMonths = [...]string{"", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"}

func shortMonth(m int) string {
	if m >= 1 && m <= 12 {
		return shortMonths[m]
	}
	return ""
}

func validDate(y, m, d int) bool {
	if m < 1 || m > 12 || d < 1 || d > 31 || y < 1 || y > 9999 {
		return false
	}
	return true
}

// metaRow is one label/value row of the document-meta column.
type metaRow struct {
	label string
	value string
}

// drawPrestigeHeader draws the shared header (identical on every document).
func drawPrestigeHeader(d *pdf.Document, store *Store, brand branding) {
	L := prestigeLayout
	pageW := L.pageW
	marginX := L.marginX
	storeName := "FUSION GADGETS"
	if store != nil && deref(store.Name) != "" {
		storeName = deref(store.Name)
	}

	d.Rect(0, 0, pageW, L.goldBarH)
	d.FillColor(prestigeColors.gold)
	d.Fill()

	// Left: logo box (image or initials) + store name + GSTIN.
	d.Rect(marginX, L.headerStartY, 36, 36)
	d.LineWidth(1.1)
	d.StrokeColor(prestigeColors.black)
	d.Stroke()
	if brand.logo != nil {
		d.Image(brand.logo, marginX, L.headerStartY, pdf.ImageOptions{Fit: [2]float64{36, 36}, Align: "center"})
	} else {
		d.Font("Helvetica-Bold").FontSize(15).FillColor(prestigeColors.black)
		initials := strings.ToUpper(storeName[:minInt(2, len(storeName))])
		initH := d.HeightOfString(initials, pdf.TextOptions{})
		d.Text(initials, marginX, L.headerStartY+(36-initH)/2, pdf.TextOptions{Width: 36, Align: "center"})
	}

	d.Font("Helvetica-Bold").FontSize(14).FillColor(prestigeColors.black)
	d.Text(storeName, marginX+46, L.headerStartY+8, pdf.TextOptions{})
	if store != nil && deref(store.GSTIN) != "" {
		d.Font("Helvetica").FontSize(6.75).FillColor(prestigeColors.textSecondary)
		d.Text("GSTIN: "+deref(store.GSTIN), marginX+46, L.headerStartY+26, pdf.TextOptions{})
	}

	// Right: contact lines with gold icons.
	rightX := L.contentRight
	contactY := L.headerStartY + 2.5
	contactLine := func(text, icon string, wrapWidth float64) {
		d.Font("Helvetica").FontSize(6.75).FillColor(prestigeColors.textSecondary)
		h := d.HeightOfString(text, pdf.TextOptions{Width: wrapWidth})
		textW := d.WidthOfString(text)
		drawIcon(d, icon, rightX-minFloat(textW, wrapWidth)-14, contactY-1)
		d.Text(text, rightX-wrapWidth, contactY, pdf.TextOptions{Width: wrapWidth, Align: "right"})
		contactY += h + 6.6
	}
	if store != nil {
		if deref(store.Phone) != "" {
			contactLine(deref(store.Phone), prestigeIcons.phone, 110)
		}
		if deref(store.Email) != "" {
			contactLine(deref(store.Email), prestigeIcons.email, 110)
		}
		if deref(store.Address) != "" {
			// The address renders as ONE unwrapped right-aligned line.
			contactLine(strings.ReplaceAll(deref(store.Address), "\n", ", "), prestigeIcons.mapPin, 240)
		}
	}

	// Header bottom border (spans the FULL page width).
	d.MoveTo(0, L.headerBorderY)
	d.LineTo(pageW, L.headerBorderY)
	d.LineWidth(1.5)
	d.StrokeColor(prestigeColors.black)
	d.Stroke()
}

// drawPartyMetaBlock draws the two-column billing composition: party block
// left, document-meta column right.
func drawPartyMetaBlock(d *pdf.Document, opts struct {
	party             *Party
	partyNameFallback string
	label             string
	title             string
	titleSize         float64
	metaRows          []metaRow
}) {
	L := prestigeLayout
	pageW := L.pageW
	marginX := L.marginX
	labelY := L.billingLabelY
	partyName := opts.partyNameFallback
	if opts.party != nil && deref(opts.party.Name) != "" {
		partyName = deref(opts.party.Name)
	}

	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.gold)
	d.Text(opts.label, marginX, labelY, pdf.TextOptions{CharacterSpacing: 0.9})

	d.Font("Helvetica-Bold").FontSize(12).FillColor(prestigeColors.textPrimary)
	d.Text(partyName, marginX, labelY+17, pdf.TextOptions{})

	cursorY := labelY + 37
	if opts.party != nil && deref(opts.party.Address) != "" {
		d.Font("Helvetica").FontSize(7.1).FillColor(prestigeColors.textSecondary)
		d.Text(strings.ReplaceAll(deref(opts.party.Address), "\n", ", "), marginX, cursorY, pdf.TextOptions{Width: 254})
		cursorY += 17.5
	}
	if opts.party != nil && deref(opts.party.Number) != "" {
		d.Font("Helvetica-Bold").FontSize(7.1).FillColor(prestigeColors.textPrimary)
		d.Text("Contact No.", marginX, cursorY, pdf.TextOptions{})
		d.Font("Helvetica").FillColor(prestigeColors.textSecondary)
		d.Text(deref(opts.party.Number), marginX+54, cursorY, pdf.TextOptions{})
	}

	d.MoveTo(pageW/2, labelY)
	d.LineTo(pageW/2, L.billingBorderY-24)
	d.LineWidth(0.75)
	d.StrokeColor(prestigeColors.border)
	d.Stroke()

	metaX := pageW/2 + 12
	d.Font("Helvetica-Bold").FontSize(opts.titleSize).FillColor(prestigeColors.black)
	d.Text(opts.title, metaX, labelY-5, pdf.TextOptions{})

	// Meta rows sit at fixed offsets.
	for i, row := range opts.metaRows {
		y := labelY + 22 + float64(i)*10
		d.Font("Helvetica-Bold").FontSize(6.75).FillColor(prestigeColors.textPrimary)
		d.Text(row.label, metaX, y, pdf.TextOptions{CharacterSpacing: 0.375})
		d.Font("Helvetica").FontSize(7.1).FillColor(prestigeColors.textSecondary)
		d.Text(row.value, metaX+67.5, y, pdf.TextOptions{})
	}

	d.MoveTo(0, L.billingBorderY)
	d.LineTo(pageW, L.billingBorderY)
	d.LineWidth(0.75)
	d.StrokeColor(prestigeColors.border)
	d.Stroke()
}

// drawAmountBar draws the emphasized total bar (black bar, gold value) with
// the reference's cap-height vertical centering.
func drawAmountBar(d *pdf.Document, opts struct {
	x, w, top    float64
	label, value string
	valueInset   float64
}) {
	L := prestigeLayout
	barMidY := opts.top + L.gtBlockH/2
	d.Rect(opts.x, opts.top, opts.w, L.gtBlockH)
	d.FillColor(prestigeColors.black)
	d.Fill()
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.white)
	d.Text(opts.label, opts.x+12, barMidY-(718.0/2000)*8.25, pdf.TextOptions{CharacterSpacing: 0.75})
	d.Font("Helvetica-Bold").FontSize(11.25).FillColor(prestigeColors.gold)
	d.Text(opts.value, opts.x, barMidY-(718.0/2000)*11.25, pdf.TextOptions{Width: opts.w - opts.valueInset, Align: "right", CharacterSpacing: 0.375})
}

// drawPrestigeSignature draws the "For <store>" + signature image/line +
// name block at y; returns the block's bottom edge y.
func drawPrestigeSignature(d *pdf.Document, store *Store, brand branding, y float64) float64 {
	L := prestigeLayout
	storeNameSig := "Fusion Gadgets"
	if store != nil && deref(store.Name) != "" {
		storeNameSig = deref(store.Name)
	}
	sigX := L.contentRight - L.sigBlockW
	d.Font("Helvetica-Oblique").FontSize(6.75).FillColor(prestigeColors.textSecondary)
	d.Text("For "+storeNameSig, sigX, y, pdf.TextOptions{})
	sigCursorY := y + 31.5
	if brand.signature != nil {
		// The signature image occupies the SAME centered column as the line
		// and the texts below it (aspect-preserved 75×30 fit box).
		d.Image(brand.signature, sigX+(L.sigBlockW-75)/2, sigCursorY, pdf.ImageOptions{Fit: [2]float64{75, 30}, Align: "center", Valign: "center"})
		sigCursorY += 33.75
	} else {
		sigCursorY += 8
	}
	d.MoveTo(sigX, sigCursorY)
	d.LineTo(sigX+L.sigBlockW, sigCursorY)
	d.LineWidth(0.75)
	d.StrokeColor(prestigeColors.black)
	d.Stroke()
	d.Font("Helvetica-Bold").FontSize(6.75).FillColor(prestigeColors.black)
	d.Text(strings.ToUpper(storeNameSig), sigX, sigCursorY+5.25, pdf.TextOptions{Width: L.sigBlockW, Align: "center", CharacterSpacing: 0.6})
	d.Font("Helvetica").FontSize(6).FillColor(prestigeColors.textSecondary)
	d.Text("Authorized Signatory", sigX, sigCursorY+16.5, pdf.TextOptions{Width: L.sigBlockW, Align: "center"})
	return sigCursorY + 16.5
}

// drawPrestigeFooter draws the black footer band on EVERY buffered page;
// wording is the document noun in the computer-generated line.
func drawPrestigeFooter(d *pdf.Document, store *Store, wording string) {
	L := prestigeLayout
	pageW := L.pageW
	marginX := L.marginX
	storeNameSig := "Fusion Gadgets"
	if store != nil && deref(store.Name) != "" {
		storeNameSig = deref(store.Name)
	}
	for i := 0; i < d.PageCount(); i++ {
		d.SwitchToPage(i)
		d.Rect(0, L.footerBarY, pageW, L.footerH)
		d.FillColor(prestigeColors.black)
		d.Fill()
		d.Font("Helvetica-Bold").FontSize(6.75).FillColor(prestigeColors.gold)
		d.Text(strings.ToUpper(storeNameSig), marginX, L.footerBarY+8.5, pdf.TextOptions{CharacterSpacing: 0.75})
		d.Font("Helvetica").FontSize(6).FillColor("#6B7280")
		d.Text("This is a computer-generated "+wording+". No signature required if digitally authenticated.", marginX+130, L.footerBarY+9.5, pdf.TextOptions{Width: 300, Align: "right"})
		d.Font("Helvetica").FontSize(6.75).FillColor(prestigeColors.white)
		d.Text(fmt.Sprintf("Page %d of %d", i+1, d.PageCount()), marginX, L.footerBarY+9.5, pdf.TextOptions{Width: pageW - marginX*2, Align: "right"})
	}
}

// generatePdf runs a renderer over a fresh A4 document and validates the
// output (the reference generatePdf). The layout/draw and serialization
// stages are recorded on the composition's timing collector (nil-safe).
func generatePdf(ctx context.Context, render func(d *pdf.Document) error) ([]byte, error) {
	t := stageTimingsFrom(ctx)
	renderStart := time.Now()
	d := pdf.NewDocument()
	if err := render(d); err != nil {
		return nil, err
	}
	t.addRender(time.Since(renderStart))
	serializeStart := time.Now()
	buf := d.Bytes()
	t.addSerialize(time.Since(serializeStart))
	if len(buf) == 0 || string(buf[:5]) != "%PDF-" {
		return nil, errors.New("empty or non-PDF output")
	}
	return buf, nil
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func minFloat(a, b float64) float64 {
	if a < b {
		return a
	}
	return b
}
