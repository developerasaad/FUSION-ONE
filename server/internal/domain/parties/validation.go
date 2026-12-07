// Copyright (c) 2026 developerasaad
// All rights reserved.

package parties

import (
	"bytes"
	"strconv"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// Party document file validation — content inspection, never trust.
//
// The accepted types are JPEG, PNG, WebP and PDF. NONE of these checks
// rely on the browser's accept attribute, the filename extension or the
// browser-supplied Content-Type: the actual bytes are inspected (magic
// numbers + PDF structure). The maximum size is enforced server-side
// while the upload streams (before this classification runs).

// ClassifiedMime is the sniffed type of a supported file.
type ClassifiedMime struct {
	Mime string // the value persisted as mime_type
	Kind string // "image" | "pdf"
}

// classifyDocumentFile inspects the actual file content:
//
//	JPEG : FF D8 FF
//	PNG  : 89 50 4E 47 0D 0A 1A 0A
//	WebP : "RIFF" .... "WEBP"
//	PDF  : "%PDF-" header + a %%EOF marker within the last 2048 bytes
//	       (structure validation without transforming anything)
//
// Anything else (or a truncated/corrupt variant) is invalid.
func classifyDocumentFile(data []byte) (ClassifiedMime, error) {
	if len(data) == 0 {
		return ClassifiedMime{}, fileRequired()
	}

	switch {
	case hasPrefix(data, []byte{0xff, 0xd8, 0xff}):
		return ClassifiedMime{Mime: "image/jpeg", Kind: "image"}, nil

	case hasPrefix(data, []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}):
		return ClassifiedMime{Mime: "image/png", Kind: "image"}, nil

	case hasPrefix(data, []byte("RIFF")) && len(data) >= 12 && bytes.Equal(data[8:12], []byte("WEBP")):
		return ClassifiedMime{Mime: "image/webp", Kind: "image"}, nil

	case hasPrefix(data, []byte("%PDF-")):
		tailStart := len(data) - 2048
		if tailStart < 0 {
			tailStart = 0
		}
		if bytes.Contains(data[tailStart:], []byte("%%EOF")) {
			return ClassifiedMime{Mime: "application/pdf", Kind: "pdf"}, nil
		}
		// Header claims PDF but the structure is broken.
		return ClassifiedMime{}, fileInvalid("The PDF appears to be incomplete or corrupted.")
	}

	return ClassifiedMime{}, fileTypeUnsupported()
}

func hasPrefix(data, prefix []byte) bool {
	return len(data) >= len(prefix) && bytes.Equal(data[:len(prefix)], prefix)
}

func fileRequired() error {
	return apperrors.New("DOCUMENT_FILE_REQUIRED", 400, apperrors.CategoryValidation,
		"A document file is required.")
}

func fileInvalid(message string) error {
	return apperrors.New("DOCUMENT_FILE_INVALID", 400, apperrors.CategoryValidation, message)
}

func fileTypeUnsupported() error {
	return apperrors.New("DOCUMENT_FILE_TYPE_UNSUPPORTED", 415, apperrors.CategoryValidation,
		"Unsupported document type. Upload a JPEG, PNG, WebP image or a PDF.")
}

func fileTooLarge(maxBytes int64) error {
	return apperrors.New("DOCUMENT_FILE_TOO_LARGE", 413, apperrors.CategoryValidation,
		"The document file exceeds the maximum allowed size ("+strconv.FormatInt(maxBytes/(1024*1024), 10)+" MB).")
}
