// Copyright (c) 2026 developerasaad
// All rights reserved.

// SVG path parsing and drawing — a port of pdfkit's path runner (including
// the arc-to-Bézier solver) used for the Prestige header contact icons.
package pdf

import (
	"math"
	"strconv"
)

type svgRunner struct {
	d                      *Document
	cx, cy, px, py, sx, sy float64
	hasPx                  bool
}

// applySVGPath parses the SVG path and appends its PDF operators (pdfkit's
// SVGPath.apply).
func applySVGPath(d *Document, path string) {
	commands := parseSVGPath(path)
	r := &svgRunner{d: d}
	for _, c := range commands {
		switch c.cmd {
		case 'M':
			r.cx, r.cy = c.args[0], c.args[1]
			r.px, r.py, r.hasPx = 0, 0, false
			r.sx, r.sy = r.cx, r.cy
			d.MoveTo(r.cx, r.cy)
		case 'm':
			r.cx += c.args[0]
			r.cy += c.args[1]
			r.px, r.py, r.hasPx = 0, 0, false
			r.sx, r.sy = r.cx, r.cy
			d.MoveTo(r.cx, r.cy)
		case 'C':
			r.cx, r.cy = c.args[4], c.args[5]
			r.px, r.py, r.hasPx = c.args[2], c.args[3], true
			d.bezier(c.args[0], c.args[1], c.args[2], c.args[3], c.args[4], c.args[5])
		case 'c':
			d.bezier(c.args[0]+r.cx, c.args[1]+r.cy, c.args[2]+r.cx, c.args[3]+r.cy, c.args[4]+r.cx, c.args[5]+r.cy)
			r.px, r.py, r.hasPx = r.cx+c.args[2], r.cy+c.args[3], true
			r.cx += c.args[4]
			r.cy += c.args[5]
		case 'S':
			if !r.hasPx {
				r.px, r.py = r.cx, r.cy
			}
			d.bezier(r.cx-(r.px-r.cx), r.cy-(r.py-r.cy), c.args[0], c.args[1], c.args[2], c.args[3])
			r.px, r.py, r.hasPx = c.args[0], c.args[1], true
			r.cx, r.cy = c.args[2], c.args[3]
		case 's':
			if !r.hasPx {
				r.px, r.py = r.cx, r.cy
			}
			d.bezier(r.cx-(r.px-r.cx), r.cy-(r.py-r.cy), r.cx+c.args[0], r.cy+c.args[1], r.cx+c.args[2], r.cy+c.args[3])
			r.px, r.py, r.hasPx = r.cx+c.args[0], r.cy+c.args[1], true
			r.cx += c.args[2]
			r.cy += c.args[3]
		case 'Q':
			r.px, r.py, r.hasPx = c.args[0], c.args[1], true
			r.cx, r.cy = c.args[2], c.args[3]
			d.quadratic(c.args[0], c.args[1], r.cx, r.cy)
		case 'q':
			d.quadratic(c.args[0]+r.cx, c.args[1]+r.cy, c.args[2]+r.cx, c.args[3]+r.cy)
			r.px, r.py, r.hasPx = r.cx+c.args[0], r.cy+c.args[1], true
			r.cx += c.args[2]
			r.cy += c.args[3]
		case 'T':
			if !r.hasPx {
				r.px, r.py = r.cx, r.cy
			} else {
				r.px = r.cx - (r.px - r.cx)
				r.py = r.cy - (r.py - r.cy)
			}
			d.quadratic(r.px, r.py, c.args[0], c.args[1])
			r.px = r.cx - (r.px - r.cx)
			r.py = r.cy - (r.py - r.cy)
			r.cx, r.cy = c.args[0], c.args[1]
		case 't':
			if !r.hasPx {
				r.px, r.py = r.cx, r.cy
			} else {
				r.px = r.cx - (r.px - r.cx)
				r.py = r.cy - (r.py - r.cy)
			}
			d.quadratic(r.px, r.py, r.cx+c.args[0], r.cy+c.args[1])
			r.cx += c.args[0]
			r.cy += c.args[1]
		case 'A':
			solveArc(r.d, r.cx, r.cy, c.args)
			r.cx, r.cy = c.args[5], c.args[6]
		case 'a':
			args := append([]float64(nil), c.args...)
			args[5] += r.cx
			args[6] += r.cy
			solveArc(r.d, r.cx, r.cy, args)
			r.cx, r.cy = args[5], args[6]
		case 'L':
			r.cx, r.cy = c.args[0], c.args[1]
			r.px, r.py, r.hasPx = 0, 0, false
			d.LineTo(r.cx, r.cy)
		case 'l':
			r.cx += c.args[0]
			r.cy += c.args[1]
			r.px, r.py, r.hasPx = 0, 0, false
			d.LineTo(r.cx, r.cy)
		case 'H':
			r.cx = c.args[0]
			r.px, r.py, r.hasPx = 0, 0, false
			d.LineTo(r.cx, r.cy)
		case 'h':
			r.cx += c.args[0]
			r.px, r.py, r.hasPx = 0, 0, false
			d.LineTo(r.cx, r.cy)
		case 'V':
			r.cy = c.args[0]
			r.px, r.py, r.hasPx = 0, 0, false
			d.LineTo(r.cx, r.cy)
		case 'v':
			r.cy += c.args[0]
			r.px, r.py, r.hasPx = 0, 0, false
			d.LineTo(r.cx, r.cy)
		case 'Z', 'z':
			d.closePath()
			r.cx, r.cy = r.sx, r.sy
		}
	}
}

func (d *Document) bezier(cp1x, cp1y, cp2x, cp2y, x, y float64) {
	d.emit("%s %s %s %s %s %s c", num(cp1x), num(cp1y), num(cp2x), num(cp2y), num(x), num(y))
}

// quadratic emits the PDF 'v' operator (a quadratic with the implied current
// point start) — matching pdfkit's quadraticCurveTo.
func (d *Document) quadratic(cpx, cpy, x, y float64) {
	d.emit("%s %s %s %s v", num(cpx), num(cpy), num(x), num(y))
}

func (d *Document) closePath() { d.emit("h") }

type svgCommand struct {
	cmd  byte
	args []float64
}

var svgParams = map[byte]int{
	'M': 2, 'm': 2, 'L': 2, 'l': 2, 'H': 1, 'h': 1, 'V': 1, 'v': 1,
	'C': 6, 'c': 6, 'S': 4, 's': 4, 'Q': 4, 'q': 4, 'T': 2, 't': 2,
	'A': 7, 'a': 7, 'Z': 0, 'z': 0,
}

func isSVGSpace(c byte) bool {
	return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v'
}
func isSVGCommand(c byte) bool {
	return c == 'M' || c == 'm' || c == 'L' || c == 'l' || c == 'H' || c == 'h' ||
		c == 'V' || c == 'v' || c == 'C' || c == 'c' || c == 'S' || c == 's' ||
		c == 'Q' || c == 'q' || c == 'T' || c == 't' || c == 'A' || c == 'a' ||
		c == 'Z' || c == 'z'
}

// parseSVGPath is pdfkit's SVG path parser: numbers, optional commas, and
// implicit repeats with M→L / m→l promotion.
func parseSVGPath(path string) []svgCommand {
	var pathData []svgCommand
	var command byte
	var args []float64
	argsCount := 0
	canHaveComma := false
	hadComma := false
	for i := 0; i < len(path); i++ {
		c := path[i]
		if isSVGSpace(c) {
			continue
		}
		if canHaveComma && c == ',' {
			if hadComma {
				break
			}
			hadComma = true
			continue
		}
		if isSVGCommand(c) {
			if hadComma {
				return pathData
			}
			if command == 0 {
				if c != 'M' && c != 'm' {
					return pathData
				}
			} else if len(args) != 0 {
				return pathData
			}
			command = c
			args = nil
			argsCount = svgParams[command]
			canHaveComma = false
			if argsCount == 0 {
				pathData = append(pathData, svgCommand{cmd: command})
			}
			continue
		}
		if command == 0 {
			return pathData
		}
		var number *float64
		newCursor := i
		if command == 'A' || command == 'a' {
			position := len(args)
			if position == 0 || position == 1 {
				if c != '+' && c != '-' {
					number, newCursor = readSVGNumber(path, i)
				}
			}
			if position == 2 || position == 5 || position == 6 {
				number, newCursor = readSVGNumber(path, i)
			}
			if position == 3 || position == 4 {
				if c == '0' {
					v := 0.0
					number = &v
				}
				if c == '1' {
					v := 1.0
					number = &v
				}
			}
		} else {
			number, newCursor = readSVGNumber(path, i)
		}
		if number == nil {
			return pathData
		}
		args = append(args, *number)
		canHaveComma = true
		hadComma = false
		i = newCursor
		if len(args) == argsCount {
			pathData = append(pathData, svgCommand{cmd: command, args: args})
			if command == 'M' {
				command = 'L'
			}
			if command == 'm' {
				command = 'l'
			}
			args = nil
		}
	}
	return pathData
}

func readSVGNumber(path string, start int) (*float64, int) {
	i := start
	if i < len(path) && (path[i] == '+' || path[i] == '-') {
		i++
	}
	for i < len(path) && path[i] >= '0' && path[i] <= '9' {
		i++
	}
	if i < len(path) && path[i] == '.' {
		i++
		for i < len(path) && path[i] >= '0' && path[i] <= '9' {
			i++
		}
	}
	if i < len(path) && (path[i] == 'e' || path[i] == 'E') {
		j := i + 1
		if j < len(path) && (path[j] == '+' || path[j] == '-') {
			j++
		}
		if j < len(path) && path[j] >= '0' && path[j] <= '9' {
			for j < len(path) && path[j] >= '0' && path[j] <= '9' {
				j++
			}
			i = j
		}
	}
	v, err := strconv.ParseFloat(path[start:i], 64)
	if err != nil {
		return nil, start
	}
	return &v, i - 1 // the caller's loop increments past the last digit
}

// solveArc converts an SVG elliptical-arc command to cubic Béziers (pdfkit's
// arcToSegments/segmentToBezier).
func solveArc(d *Document, x, y float64, coords []float64) {
	rx, ry, rot, large, sweep, ex, ey := coords[0], coords[1], coords[2], coords[3], coords[4], coords[5], coords[6]
	segs := arcToSegments(ex, ey, rx, ry, large, sweep, rot, x, y)
	for _, seg := range segs {
		bez := segmentToBezier(seg)
		d.bezier(bez[0], bez[1], bez[2], bez[3], bez[4], bez[5])
	}
}

type arcSegment struct {
	cx, cy, th0, th3, rx, ry, sinTh, cosTh float64
}

func arcToSegments(x, y, rx, ry, large, sweep, rotateX, ox, oy float64) []arcSegment {
	th := rotateX * (math.Pi / 180)
	sinTh := math.Sin(th)
	cosTh := math.Cos(th)
	rx = math.Abs(rx)
	ry = math.Abs(ry)
	px := cosTh*(ox-x)*0.5 + sinTh*(oy-y)*0.5
	py := cosTh*(oy-y)*0.5 - sinTh*(ox-x)*0.5
	pl := px*px/(rx*rx) + py*py/(ry*ry)
	if pl > 1 {
		pl = math.Sqrt(pl)
		rx *= pl
		ry *= pl
	}
	a00 := cosTh / rx
	a01 := sinTh / rx
	a10 := -sinTh / ry
	a11 := cosTh / ry
	x0 := a00*ox + a01*oy
	y0 := a10*ox + a11*oy
	x1 := a00*x + a01*y
	y1 := a10*x + a11*y
	dd := (x1-x0)*(x1-x0) + (y1-y0)*(y1-y0)
	sfactorSq := 1/dd - 0.25
	if sfactorSq < 0 {
		sfactorSq = 0
	}
	sfactor := math.Sqrt(sfactorSq)
	if sweep == large {
		sfactor = -sfactor
	}
	xc := 0.5*(x0+x1) - sfactor*(y1-y0)
	yc := 0.5*(y0+y1) + sfactor*(x1-x0)
	th0 := math.Atan2(y0-yc, x0-xc)
	th1 := math.Atan2(y1-yc, x1-xc)
	thArc := th1 - th0
	if thArc < 0 && sweep == 1 {
		thArc += 2 * math.Pi
	} else if thArc > 0 && sweep == 0 {
		thArc -= 2 * math.Pi
	}
	segments := int(math.Ceil(math.Abs(thArc / (math.Pi*0.5 + 0.001))))
	result := make([]arcSegment, segments)
	for i := 0; i < segments; i++ {
		th2 := th0 + float64(i)*thArc/float64(segments)
		th3 := th0 + float64(i+1)*thArc/float64(segments)
		result[i] = arcSegment{xc, yc, th2, th3, rx, ry, sinTh, cosTh}
	}
	return result
}

func segmentToBezier(s arcSegment) [6]float64 {
	a00 := s.cosTh * s.rx
	a01 := -s.sinTh * s.ry
	a10 := s.sinTh * s.rx
	a11 := s.cosTh * s.ry
	thHalf := 0.5 * (s.th3 - s.th0)
	t := 8.0 / 3.0 * math.Sin(thHalf*0.5) * math.Sin(thHalf*0.5) / math.Sin(thHalf)
	x1 := s.cx + math.Cos(s.th0) - t*math.Sin(s.th0)
	y1 := s.cy + math.Sin(s.th0) + t*math.Cos(s.th0)
	x3 := s.cx + math.Cos(s.th3)
	y3 := s.cy + math.Sin(s.th3)
	x2 := x3 + t*math.Sin(s.th3)
	y2 := y3 - t*math.Cos(s.th3)
	return [6]float64{
		a00*x1 + a01*y1, a10*x1 + a11*y1,
		a00*x2 + a01*y2, a10*x2 + a11*y2,
		a00*x3 + a01*y3, a10*x3 + a11*y3,
	}
}
