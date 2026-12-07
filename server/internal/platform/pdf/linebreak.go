// Copyright (c) 2026 developerasaad
// All rights reserved.

// UAX #14 line breaking — an exact port of the `linebreak` package pdfkit
// uses (same pair table, same code-point class trie, same state machine), so
// wrapped lines break at identical opportunities to the reference renderer.
package pdf

import (
	"bytes"
	"compress/flate"
	"encoding/base64"
	"encoding/binary"
	"io"
)

// Line-break classes (the trie's values). Only the ones the state machine
// branches on get names; the rest index straight into the pair table.
const (
	lbAlphabetic        = 12
	lbHebrewLetter      = 13
	lbHyphen            = 16
	lbBreakAfter        = 17
	lbRegionalIndicator = 28
	lbZeroWidthJoiner   = 31
	lbBreakMandatory    = 34
	lbCarriageReturn    = 36
	lbLineFeed          = 37
	lbNextLine          = 38
	lbSpace             = 41
)

// Pair-table actions.
const (
	lbDirectBreak       = 0
	lbIndirectBreak     = 1
	lbIndirectBreakCM   = 2
	lbProhibitedBreakCM = 3
	lbProhibitedBreak   = 4
)

var lineBreakTrie *lbTrie

func init() {
	data, err := decodeBase64(lineBreakTrieB64)
	if err != nil {
		panic("pdf: linebreak trie: " + err.Error())
	}
	lineBreakTrie = newLBTrie(data)
}

// lbTrie is the unicode-trie structure: a uint32 array (after double
// inflation and a little-endian byte swap) with a two-level lookup.
type lbTrie struct {
	data       []uint32
	highStart  uint32
	errorValue uint32
}

const (
	lbShift1      = 6 + 5
	lbShift2      = 5
	lbShift1_2    = lbShift1 - lbShift2
	lbIndexShift  = 2
	lbDataMask    = (1 << lbShift2) - 1
	lbIndex2Mask  = (1 << lbShift1_2) - 1
	lbOmittedBMP1 = 0x10000 >> lbShift1
	// BMP index-2 offset (start of the linear BMP table).
	lbLSCPIndex2Offset = 0x10000 >> lbShift2
	lbIndex1Offset     = (0x10000 >> lbShift2) + (0x400 >> lbShift2) + (0x800 >> 6)
)

func newLBTrie(raw []byte) *lbTrie {
	if len(raw) < 12 {
		panic("pdf: linebreak trie: truncated header")
	}
	highStart := binary.LittleEndian.Uint32(raw[0:4])
	errorValue := binary.LittleEndian.Uint32(raw[4:8])
	uncompressedLen := binary.LittleEndian.Uint32(raw[8:12])
	// The serialized form is raw-deflated twice (tiny-inflate semantics: the
	// first pass yields a shorter intermediate stream, so both passes read to
	// their stream end rather than a fixed length).
	once, err := rawInflateAll(raw[12:])
	if err != nil {
		panic("pdf: linebreak trie inflate #1: " + err.Error())
	}
	twice, err := rawInflateAll(once)
	if err != nil {
		panic("pdf: linebreak trie inflate #2: " + err.Error())
	}
	if len(twice) < 4 || uint32(len(twice)) < uncompressedLen {
		panic("pdf: linebreak trie: inflated size mismatch")
	}
	// Swap from little-endian to host uint32 words.
	if len(twice)%4 != 0 {
		panic("pdf: linebreak trie: length not a multiple of 4")
	}
	data := make([]uint32, len(twice)/4)
	for i := range data {
		data[i] = binary.LittleEndian.Uint32(twice[i*4 : i*4+4])
	}
	return &lbTrie{data: data, highStart: highStart, errorValue: errorValue}
}

// get returns the class of a code point.
func (t *lbTrie) get(codePoint rune) uint32 {
	if codePoint < 0 || codePoint > 0x10ffff {
		return t.errorValue
	}
	if codePoint < 0xd800 || (codePoint > 0xdbff && codePoint <= 0xffff) {
		// Ordinary BMP code point: single-level lookup.
		index := (t.data[codePoint>>lbShift2] << lbIndexShift) + uint32(codePoint&lbDataMask)
		return t.data[index]
	}
	if codePoint <= 0xffff {
		// Lead surrogate code point.
		index := (t.data[lbLSCPIndex2Offset+((codePoint-0xd800)>>lbShift2)] << lbIndexShift) + uint32(codePoint&lbDataMask)
		return t.data[index]
	}
	if uint32(codePoint) < t.highStart {
		// Supplemental code point: two-level lookup.
		index := t.data[lbIndex1Offset-lbOmittedBMP1+uint32(codePoint>>lbShift1)]
		index = t.data[index+((uint32(codePoint)>>lbShift2)&lbIndex2Mask)]
		index = (index << lbIndexShift) + uint32(codePoint&lbDataMask)
		return t.data[index]
	}
	return t.data[uint32(len(t.data))-(1<<lbIndexShift)]
}

// rawInflateAll decompresses a raw DEFLATE stream (the trie's twice-deflated
// payload — tiny-inflate semantics).
func rawInflateAll(src []byte) ([]byte, error) {
	r := flate.NewReader(bytes.NewReader(src))
	defer r.Close()
	var out bytes.Buffer
	if _, err := out.ReadFrom(r); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func inflateExactly(src []byte, size int) ([]byte, error) {
	r := flate.NewReader(bytes.NewReader(src))
	defer r.Close()
	out := make([]byte, size)
	if _, err := io.ReadFull(r, out); err != nil {
		return nil, err
	}
	return out, nil
}

func decodeBase64(s string) ([]byte, error) {
	return base64.StdEncoding.DecodeString(s)
}

// mapClass mirrors the linebreak package's mapClass: classes not covered by
// the 33×33 pair table are folded into covered ones.
func lbMapClass(c uint32) uint32 {
	switch c {
	case 33: // Ambiguous (Alphabetic or Ideograph)
		return lbAlphabetic
	case 39, 40, 42: // South-East Asian, Surrogates, Unknown
		return lbAlphabetic
	case 35: // Conditional Japanese Starter
		return 5 // Non-starters
	default:
		return c
	}
}

// lbMapFirst mirrors mapFirst (applied to the first character's class).
func lbMapFirst(c uint32) uint32 {
	switch c {
	case lbLineFeed, lbNextLine:
		return lbBreakMandatory
	case lbSpace:
		return 22 // Word Joiner
	default:
		return c
	}
}

// lbBreak is one break opportunity: a rune index into the string and whether
// the break is mandatory (a hard newline).
type lbBreak struct {
	position int
	required bool
}

// lineBreaker yields the break opportunities of a string, exactly like the
// linebreak package's LineBreaker (positions are rune indices; the final
// opportunity is always at len(runes)).
type lineBreaker struct {
	runes     []rune
	pos       int
	lastPos   int
	curClass  int // -1 == nil
	nextClass int
	lb8a      bool
	lb21a     bool
	lb30a     int
}

func newLineBreaker(s string) *lineBreaker {
	return &lineBreaker{runes: []rune(s), curClass: -1, nextClass: -1}
}

func (b *lineBreaker) nextCodePoint() rune {
	if b.pos >= len(b.runes) {
		return -1
	}
	code := b.runes[b.pos]
	b.pos++
	return code
}

func (b *lineBreaker) nextCharClass() uint32 {
	return lbMapClass(lineBreakTrie.get(b.nextCodePoint()))
}

// getSimpleBreak handles the classes outside the pair table. Returns
// (decision, true) when handled, (_, false) to fall through to the table.
func (b *lineBreaker) getSimpleBreak() (bool, bool) {
	switch b.nextClass {
	case lbSpace:
		return false, true
	case lbBreakMandatory, lbLineFeed, lbNextLine:
		b.curClass = lbBreakMandatory
		return false, true
	case lbCarriageReturn:
		b.curClass = lbCarriageReturn
		return false, true
	}
	return false, false
}

func (b *lineBreaker) getPairTableBreak(lastClass int) bool {
	shouldBreak := false
	switch lineBreakPairTable[b.curClass][b.nextClass] {
	case lbDirectBreak:
		shouldBreak = true
	case lbIndirectBreak:
		shouldBreak = lastClass == lbSpace
	case lbIndirectBreakCM:
		shouldBreak = lastClass == lbSpace
		if !shouldBreak {
			return false
		}
	case lbProhibitedBreakCM:
		if lastClass != lbSpace {
			return shouldBreak
		}
	case lbProhibitedBreak:
		// no break
	}
	if b.lb8a {
		shouldBreak = false
	}
	// Rule LB21a.
	if b.lb21a && (b.curClass == lbHyphen || b.curClass == lbBreakAfter) {
		shouldBreak = false
		b.lb21a = false
	} else {
		b.lb21a = b.curClass == lbHebrewLetter
	}
	// Rule LB30a.
	if b.curClass == lbRegionalIndicator {
		b.lb30a++
		if b.lb30a == 2 && b.nextClass == lbRegionalIndicator {
			shouldBreak = true
			b.lb30a = 0
		}
	} else {
		b.lb30a = 0
	}
	b.curClass = b.nextClass
	return shouldBreak
}

func (b *lineBreaker) nextBreak() *lbBreak {
	if b.curClass == -1 {
		firstClass := int(b.nextCharClass())
		b.curClass = int(lbMapFirst(uint32(firstClass)))
		b.nextClass = firstClass
		b.lb8a = firstClass == lbZeroWidthJoiner
		b.lb30a = 0
	}
	for b.pos < len(b.runes) {
		b.lastPos = b.pos
		lastClass := b.nextClass
		b.nextClass = int(b.nextCharClass())
		// Explicit newline.
		if b.curClass == lbBreakMandatory || (b.curClass == lbCarriageReturn && b.nextClass != lbLineFeed) {
			b.curClass = int(lbMapFirst(lbMapClass(uint32(b.nextClass))))
			return &lbBreak{position: b.lastPos, required: true}
		}
		shouldBreak, handled := b.getSimpleBreak()
		if !handled {
			shouldBreak = b.getPairTableBreak(lastClass)
		}
		// Rule LB8a.
		b.lb8a = b.nextClass == lbZeroWidthJoiner
		if shouldBreak {
			return &lbBreak{position: b.lastPos}
		}
	}
	if b.lastPos < len(b.runes) {
		b.lastPos = len(b.runes)
		return &lbBreak{position: len(b.runes)}
	}
	return nil
}
