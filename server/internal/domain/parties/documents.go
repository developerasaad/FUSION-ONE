// Copyright (c) 2026 developerasaad
// All rights reserved.

package parties

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// The party-document service — the ONE orchestration layer.
//
// Upload pipeline (browser → multipart → this service):
//   authenticate (route) → party authorization (route) → file validation
//   → processing (image normalization / PDF preserve) → checksum →
//   encryption → storage → party_documents row → response
//
// FAILURE / COMPENSATION CONTRACT (never silently swallow, never store
// half of a document):
//   A. validation fails        → nothing stored
//   B. processing fails        → nothing stored
//   C. storage upload fails    → no database row
//   D. storage ok, DB fails    → the new object is removed, error returned
//   E. replace upload fails    → the old document stays active, unchanged
//   F. replace created but the final DB operation fails
//                              → the new row AND object are removed again
//                                so the old active document remains the
//                                truth
//
// Documents are deliberately decoupled from sale transactions: a document
// uploaded but not yet used is NOT an orphan — it is an unused party
// document, manageable from Party Detail. Nothing is ever deleted: the
// lifecycle is active → archived (historical references stay resolvable).

// DocumentsService implements the party-document operations.
type DocumentsService struct {
	pool      *database.Pool
	storage   objectstorage.Storage
	documents objectstorage.Location
	crypto    *documentCrypto
	maxFile   int64
}

// NewDocumentsService creates the party-document service. The location
// addresses the private party-documents namespace for the ACTIVE storage
// provider — the wiring derives it from the configured buckets (R2: the
// private bucket with the party-documents/ key prefix), so no physical
// bucket name is hardcoded here. The durable party_documents row stores
// the bare business key (<party>/<document>); the location owns the
// namespace prefix. A nil storage client or unusable master key leaves
// the service unconfigured (every operation fails closed).
func NewDocumentsService(pool *database.Pool, storage objectstorage.Storage, documents objectstorage.Location, masterKeyB64 string, maxFileBytes int64) *DocumentsService {
	service := &DocumentsService{pool: pool, storage: storage, documents: documents, maxFile: maxFileBytes}
	if crypto, err := newDocumentCrypto(masterKeyB64); err == nil {
		service.crypto = crypto
	}
	return service
}

// configured reports whether the document pipeline is usable.
func (s *DocumentsService) configured() bool {
	return s != nil && s.crypto != nil && s.storage != nil && s.storage.Configured()
}

// DocumentRecord is the public row shape (metadata only — the encryption
// material is never serialized into any API response).
type DocumentRecord struct {
	ID             string     `json:"id"`
	PartyID        string     `json:"party_id"`
	FileName       string     `json:"file_name"`
	MimeType       string     `json:"mime_type"`
	FileSize       int64      `json:"file_size"`
	ChecksumSha256 string     `json:"checksum_sha256"`
	Status         string     `json:"status"`
	CreatedAt      time.Time  `json:"created_at"`
	ArchivedAt     *time.Time `json:"archived_at"`
}

// documentFullRow adds the internal envelope material for decryption.
type documentFullRow struct {
	DocumentRecord
	StorageKey string
	Material   EncryptionMaterial
}

const documentPublicColumns = `id, party_id, file_name, mime_type, file_size, checksum_sha256, status, created_at, archived_at`

func scanDocument(scanner interface{ Scan(dest ...any) error }) (DocumentRecord, error) {
	var d DocumentRecord
	err := scanner.Scan(&d.ID, &d.PartyID, &d.FileName, &d.MimeType, &d.FileSize,
		&d.ChecksumSha256, &d.Status, &d.CreatedAt, &d.ArchivedAt)
	return d, err
}

// documentStorageKey is the durable business key stored on the row:
// <party>/<document>. The namespace prefix (party-documents/) is owned by
// the configured location and applied at every storage boundary call —
// the row never bakes the physical namespace into its value.
func documentStorageKey(partyID, documentID string) string {
	return partyID + "/" + documentID
}

// normalizeFileName normalizes the user-provided filename to safe display
// metadata (control characters stripped, capped length, never empty).
func normalizeFileName(name string) string {
	cleaned := make([]byte, 0, len(name))
	for _, char := range []byte(name) {
		if char < 0x20 || char == 0x7f {
			continue
		}
		cleaned = append(cleaned, char)
	}
	trimmed := string(cleaned)
	// Trim space runes (including multi-byte spaces) from both ends.
	trimmed = trimSpaces(trimmed)
	if trimmed == "" {
		return "document"
	}
	if len(trimmed) > 255 {
		return trimmed[:255]
	}
	return trimmed
}

func trimSpaces(value string) string {
	start := 0
	for start < len(value) && isSpaceByte(value[start]) {
		start++
	}
	end := len(value)
	for end > start && isSpaceByte(value[end-1]) {
		end--
	}
	return value[start:end]
}

func isSpaceByte(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r' || b == '\v' || b == '\f'
}

// processUpload validates and processes one uploaded file
// (content-inspected, never trusting the browser's hints):
//
//	images → decode → EXIF-orient → cap at 2560px → re-encode JPEG
//	         (re-encoding strips all source metadata)
//	PDFs   → structural validation, preserved byte-for-byte
func (s *DocumentsService) processUpload(data []byte) ([]byte, string, error) {
	if len(data) == 0 {
		return nil, "", fileRequired()
	}
	if int64(len(data)) > s.maxFile {
		return nil, "", fileTooLarge(s.maxFile)
	}

	classified, err := classifyDocumentFile(data)
	if err != nil {
		return nil, "", err
	}

	if classified.Kind == "pdf" {
		return data, classified.Mime, nil
	}

	processed, err := processDocumentImage(data)
	if err != nil {
		// The content sniffed as an image type but could not be decoded —
		// treat as an invalid file, never a silently-accepted passthrough.
		return nil, "", err
	}
	return processed, "image/jpeg", nil
}

// createDocumentRow is the full creation step shared by upload and
// replace: process → encrypt → store → insert the row. The optional
// sameTransaction hook (used by replace to archive the old document)
// runs INSIDE the insert transaction, so either everything commits or
// nothing does. On a transaction failure the object is removed (Case D
// compensation — the rows never existed) and the error returned.
func (s *DocumentsService) createDocumentRow(ctx context.Context, partyID, rawFileName string, data []byte,
	sameTransaction func(tx pgx.Tx) error) (DocumentRecord, error) {
	processed, mime, err := s.processUpload(data)
	if err != nil {
		return DocumentRecord{}, err
	}
	documentID := randomUUID()
	storageKey := documentStorageKey(partyID, documentID)

	encrypted, err := s.crypto.encryptDocumentFile(processed)
	if err != nil {
		return DocumentRecord{}, internal(err)
	}

	// C. Storage failure → no database row, nothing stored.
	if err := s.storage.Put(ctx, s.documents.Bucket, s.documents.Key(storageKey), encrypted.Ciphertext, "application/octet-stream"); err != nil {
		return DocumentRecord{}, err
	}

	var record DocumentRecord
	err = s.pool.WithUserTransaction(ctx, actorFromContext(ctx), func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "parties.update"); err != nil {
			return err
		}
		if sameTransaction != nil {
			if err := sameTransaction(tx); err != nil {
				return err
			}
		}
		return tx.QueryRow(ctx, `
                        INSERT INTO public.party_documents (
                                id, party_id, file_name, mime_type, file_size, checksum_sha256,
                                storage_key, encryption_alg, key_version, encrypted_dek,
                                dek_iv, dek_tag, file_iv, file_tag
                        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                        RETURNING `+documentPublicColumns,
			documentID, partyID, normalizeFileName(rawFileName), mime, len(processed),
			encrypted.ChecksumSha256, storageKey,
			encrypted.Material.EncryptionAlg, encrypted.Material.KeyVersion,
			encrypted.Material.EncryptedDek, encrypted.Material.DekIv,
			encrypted.Material.DekTag, encrypted.Material.FileIv, encrypted.Material.FileTag).
			Scan(&record.ID, &record.PartyID, &record.FileName, &record.MimeType, &record.FileSize,
				&record.ChecksumSha256, &record.Status, &record.CreatedAt, &record.ArchivedAt)
	})
	if err != nil {
		// D. Database failure after a successful upload → the transaction
		// rolled back (no rows exist) → compensate by removing the object.
		if cleanupErr := s.storage.Delete(ctx, s.documents.Bucket, s.documents.Key(storageKey)); cleanupErr != nil {
			return DocumentRecord{}, apperrors.InternalError().WithCause(fmt.Errorf("insert failed (%v) and object cleanup failed (%v)", err, cleanupErr))
		}
		return DocumentRecord{}, err
	}
	return record, nil
}

// ListDocuments returns one party's documents (newest first).
func (s *DocumentsService) ListDocuments(ctx context.Context, partyID string) ([]DocumentRecord, error) {
	if !s.configured() {
		return nil, documentsNotConfigured()
	}
	rows, err := s.pool.Query(ctx, `
                SELECT `+documentPublicColumns+`
                  FROM public.party_documents
                 WHERE party_id = $1
                 ORDER BY created_at DESC, id`, partyID)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	documents := make([]DocumentRecord, 0)
	for rows.Next() {
		record, err := scanDocument(rows)
		if err != nil {
			return nil, internal(err)
		}
		documents = append(documents, record)
	}
	return documents, rows.Err()
}

// UploadDocument adds a new document for a party (active by definition).
func (s *DocumentsService) UploadDocument(ctx context.Context, partyID, fileName string, data []byte) (DocumentRecord, error) {
	if !s.configured() {
		return DocumentRecord{}, documentsNotConfigured()
	}
	if err := s.requireParty(ctx, partyID); err != nil {
		return DocumentRecord{}, err
	}
	return s.createDocumentRow(ctx, partyID, fileName, data, nil)
}

// ReplaceDocument replaces one ACTIVE document: the new document's
// object is uploaded, then the new row and the archival of the old
// document commit in ONE transaction (the archive runs inside the insert
// transaction). Historical references to the old document are untouched
// and remain resolvable forever. Any failure leaves the old document
// completely active and unchanged (Case E) and removes the newly
// uploaded object (Case F collapses into the same compensation).
func (s *DocumentsService) ReplaceDocument(ctx context.Context, partyID, documentID, fileName string, data []byte) (DocumentRecord, DocumentRecord, error) {
	if !s.configured() {
		return DocumentRecord{}, DocumentRecord{}, documentsNotConfigured()
	}

	// The target must be an existing ACTIVE document of THIS party.
	existing, err := s.getFullDocument(ctx, partyID, documentID)
	if err != nil {
		return DocumentRecord{}, DocumentRecord{}, err
	}
	if existing.Status != "active" {
		return DocumentRecord{}, DocumentRecord{}, requestInvalid("Only an active document can be replaced.")
	}

	var archived DocumentRecord
	created, err := s.createDocumentRow(ctx, partyID, fileName, data, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `
                        UPDATE public.party_documents
                           SET status = 'archived', archived_at = now()
                         WHERE id = $1 AND party_id = $2 AND status = 'active'`,
			documentID, partyID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return documentNotFound()
		}
		archived, err = scanDocument(tx.QueryRow(ctx,
			`SELECT `+documentPublicColumns+` FROM public.party_documents WHERE id = $1`, documentID))
		return err
	})
	if err != nil {
		return DocumentRecord{}, DocumentRecord{}, err
	}
	return created, archived, nil
}

// ArchiveDocument archives one document (idempotent; nothing is ever
// deleted).
func (s *DocumentsService) ArchiveDocument(ctx context.Context, partyID, documentID string) (DocumentRecord, error) {
	if !s.configured() {
		return DocumentRecord{}, documentsNotConfigured()
	}
	var record DocumentRecord
	err := s.pool.WithUserTransaction(ctx, actorFromContext(ctx), func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "parties.update"); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
                        UPDATE public.party_documents
                           SET status = 'archived', archived_at = now()
                         WHERE id = $1 AND party_id = $2 AND status = 'active'`,
			documentID, partyID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			// Idempotent archive: an already-archived document returns its
			// current row; an unknown/wrong-party id is not found.
			existing, err := scanDocument(tx.QueryRow(ctx, `
                                SELECT `+documentPublicColumns+` FROM public.party_documents
                                 WHERE id = $1 AND party_id = $2`, documentID, partyID))
			if err != nil {
				return documentNotFound()
			}
			record = existing
			return nil
		}
		record, err = scanDocument(tx.QueryRow(ctx,
			`SELECT `+documentPublicColumns+` FROM public.party_documents WHERE id = $1`, documentID))
		return err
	})
	if err != nil {
		return DocumentRecord{}, err
	}
	return record, nil
}

// DocumentFile is the decrypted, integrity-verified file (preview and
// download share this exact secure path).
type DocumentFile struct {
	Record    DocumentRecord
	Plaintext []byte
}

// GetDocumentFile fetches + decrypts + verifies one document.
func (s *DocumentsService) GetDocumentFile(ctx context.Context, partyID, documentID string) (DocumentFile, error) {
	if !s.configured() {
		return DocumentFile{}, documentsNotConfigured()
	}

	// Party-scoped resolution: a document of another party is simply not
	// found — ownership is verified, never merely trusted from the id.
	row, err := s.getFullDocument(ctx, partyID, documentID)
	if err != nil {
		return DocumentFile{}, err
	}

	encrypted, err := s.storage.Get(ctx, s.documents.Bucket, s.documents.Key(row.StorageKey))
	if err != nil {
		return DocumentFile{}, err
	}
	plaintext, err := s.crypto.decryptDocumentFile(encrypted, row.Material)
	if err != nil {
		return DocumentFile{}, err
	}

	// Integrity: the stored checksum must match the decrypted plaintext.
	if sha256Hex(plaintext) != row.ChecksumSha256 {
		return DocumentFile{}, apperrors.New("DOCUMENT_STORAGE_CORRUPTED", 500, apperrors.CategoryInternal,
			"The document could not be verified — its stored data appears corrupted.").WithDetail("reason", "checksum mismatch after decryption")
	}

	return DocumentFile{Record: row.DocumentRecord, Plaintext: plaintext}, nil
}

// getFullDocument loads the full row (with envelope material) party-scoped.
func (s *DocumentsService) getFullDocument(ctx context.Context, partyID, documentID string) (documentFullRow, error) {
	var row documentFullRow
	err := s.pool.QueryRow(ctx, `
                SELECT `+documentPublicColumns+`,
                       storage_key, encryption_alg, key_version, encrypted_dek,
                       dek_iv, dek_tag, file_iv, file_tag
                  FROM public.party_documents
                 WHERE id = $1 AND party_id = $2`, documentID, partyID).
		Scan(&row.ID, &row.PartyID, &row.FileName, &row.MimeType, &row.FileSize,
			&row.ChecksumSha256, &row.Status, &row.CreatedAt, &row.ArchivedAt,
			&row.StorageKey, &row.Material.EncryptionAlg, &row.Material.KeyVersion,
			&row.Material.EncryptedDek, &row.Material.DekIv, &row.Material.DekTag,
			&row.Material.FileIv, &row.Material.FileTag)
	if err == pgx.ErrNoRows {
		return row, documentNotFound()
	}
	return row, err
}

// requireParty verifies the party exists (404 otherwise).
func (s *DocumentsService) requireParty(ctx context.Context, partyID string) error {
	var exists bool
	if err := s.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM public.parties WHERE id = $1)`, partyID).
		Scan(&exists); err != nil {
		return internal(err)
	}
	if !exists {
		return notFound()
	}
	return nil
}

// actorFromContext carries the authenticated user into the write
// transactions (established by the HTTP layer).
type actorKey struct{}

func withActor(ctx context.Context, actorID string) context.Context {
	return context.WithValue(ctx, actorKey{}, actorID)
}

func actorFromContext(ctx context.Context) string {
	if actor, ok := ctx.Value(actorKey{}).(string); ok {
		return actor
	}
	return ""
}

// randomUUID generates a v4 UUID (crypto/rand).
func randomUUID() string {
	var bytes [16]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		panic("crypto/rand unavailable: " + err.Error())
	}
	bytes[6] = (bytes[6] & 0x0f) | 0x40 // version 4
	bytes[8] = (bytes[8] & 0x3f) | 0x80 // variant 10
	return formatUUID(bytes)
}

func formatUUID(b [16]byte) string {
	hexed := hex.EncodeToString(b[:])
	return hexed[0:8] + "-" + hexed[8:12] + "-" + hexed[12:16] + "-" + hexed[16:20] + "-" + hexed[20:32]
}

func documentNotFound() error {
	return apperrors.New("DOCUMENT_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This document does not exist.")
}

func documentsNotConfigured() error {
	return apperrors.New("DOCUMENTS_NOT_CONFIGURED", 503, apperrors.CategoryDependency,
		"Document storage is not configured.")
}
