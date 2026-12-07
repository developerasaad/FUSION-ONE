// Copyright (c) 2026 developerasaad
// All rights reserved.

// The payment-details QR image upload. The reference browser uploaded the
// image straight into the private payment-qr bucket and then saved the
// path; the cutover frontend sends the file here — the server owns the
// bucket exclusively. One call replaces the old two-step (upload + save):
// the object lands under a fresh versioned key, the settings row is
// updated through the same update path (which verifies the object and
// cleans the superseded one), and a failed save removes the just-uploaded
// object so nothing orphans.
package messages

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"time"
)

// qrUploadMaxBytes is the QR image cap (the reference client-side limit,
// now server-owned).
const qrUploadMaxBytes = 2 << 20

// uploadPaymentQr stores one QR image and makes it the configured QR
// asset, returning the fresh payment-details view (with a new preview
// URL).
func (s *Service) uploadPaymentQr(ctx context.Context, data []byte, contentType string) (PaymentDetailsView, error) {
	var ext string
	switch contentType {
	case "image/png":
		ext = "png"
	case "image/jpeg":
		ext = "jpg"
	default:
		return PaymentDetailsView{}, paymentDetailsInvalidError("The QR image must be a PNG or JPEG file.")
	}
	if len(data) == 0 {
		return PaymentDetailsView{}, paymentDetailsInvalidError("The QR image file is empty.")
	}
	if len(data) > qrUploadMaxBytes {
		return PaymentDetailsView{}, paymentDetailsInvalidError("The QR image must be 2 MB or smaller.")
	}
	if !s.storage.Configured() {
		return PaymentDetailsView{}, documentStorageUnavailableError(
			"Server-side storage access is not configured (R2 object storage missing).")
	}

	// Fresh versioned key — a path is never reused, so a failed save can
	// never collide with (or corrupt) the currently configured asset.
	key := "qr-" + randomToken() + "." + ext
	if err := s.storage.Put(ctx, s.qr.Bucket, s.qr.Key(key), data, contentType); err != nil {
		return PaymentDetailsView{}, err
	}

	view, err := s.updatePaymentDetails(ctx, PaymentDetailsPatch{QrStoragePath: &key})
	if err != nil {
		// Compensation: the settings row did not change; the uploaded
		// object must not outlive the failed save.
		s.removeQrObject(ctx, key)
		return PaymentDetailsView{}, err
	}

	s.log.Info("Payment QR replaced", "bytes", len(data), "type", contentType)
	return view, nil
}

// randomToken renders 16 random bytes in UUID form (the reference key
// format: qr-<uuid>.<ext>).
func randomToken() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		// crypto/rand failure is effectively fatal; a timestamp-derived
		// fallback keeps the call honest rather than panicking.
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	hexed := hex.EncodeToString(buf)
	return hexed[0:8] + "-" + hexed[8:12] + "-" + hexed[12:16] + "-" + hexed[16:20] + "-" + hexed[20:32]
}
