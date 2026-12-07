// Copyright (c) 2026 developerasaad
// All rights reserved.

package parties

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// The party-document envelope encryption: application-level AES-256-GCM
// (storage at-rest encryption is NOT relied upon).
//
//      random 32-byte DEK (per document, never stored in the clear)
//        → encrypts the processed file (unique 12-byte IV, 16-byte GCM tag)
//        → the DEK itself is wrapped with the server-only MASTER KEY of the
//          current key version (also AES-256-GCM, its own IV + tag)
//        → storage receives only ciphertext; the database stores the wrapped
//          DEK, the IVs/tags, the algorithm name and the key version
//
// Key rotation: the master key comes from the configuration; key_version
// is written alongside every document, and decryption selects the master
// key by version. Only version 1 exists today.

const (
	encryptionAlgorithm = "AES-256-GCM"
	gcmNonceBytes       = 12
	masterKeyBytes      = 32
	currentKeyVersion   = 1
)

// EncryptionMaterial is the envelope material persisted with a document
// row (base64 fields — everything needed to decrypt except the master key
// itself).
type EncryptionMaterial struct {
	EncryptionAlg string `json:"encryption_alg"`
	KeyVersion    int    `json:"key_version"`
	EncryptedDek  string `json:"encrypted_dek"`
	DekIv         string `json:"dek_iv"`
	DekTag        string `json:"dek_tag"`
	FileIv        string `json:"file_iv"`
	FileTag       string `json:"file_tag"`
}

// EncryptedDocument is the result of encrypting one file.
type EncryptedDocument struct {
	// Ciphertext stored in the object storage (the IV is NOT prepended —
	// the IVs and tags live as database metadata columns).
	Ciphertext []byte
	Material   EncryptionMaterial
	// ChecksumSha256 is the SHA-256 of the PLAINTEXT (the integrity
	// reference verified on every retrieval).
	ChecksumSha256 string
}

// documentCrypto holds the decoded master key.
type documentCrypto struct {
	masterKey []byte
}

// newDocumentCrypto validates and decodes the configured master key.
// The pair-existence check happens at configuration load; this decodes
// for actual use.
func newDocumentCrypto(masterKeyB64 string) (*documentCrypto, error) {
	key, err := base64.StdEncoding.DecodeString(masterKeyB64)
	if err != nil || len(key) != masterKeyBytes {
		return nil, apperrors.New("DOCUMENTS_NOT_CONFIGURED", 503, apperrors.CategoryDependency,
			"Document storage is not configured.").WithDetail("reason", "DOCUMENTS_MASTER_KEY must be base64 of 32 bytes")
	}
	return &documentCrypto{masterKey: key}, nil
}

// sha256Hex is the hex SHA-256 of the plaintext bytes.
func sha256Hex(plaintext []byte) string {
	sum := sha256.Sum256(plaintext)
	return hex.EncodeToString(sum[:])
}

// gcmTagLength is the AES-GCM auth tag size.
const gcmTagLength = 16

func sealGCM(key, plaintext, nonce []byte) (ciphertext, tag []byte, err error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, nil, err
	}
	if len(nonce) != gcm.NonceSize() {
		return nil, nil, fmt.Errorf("nonce size %d does not match GCM requirement %d", len(nonce), gcm.NonceSize())
	}
	sealed := gcm.Seal(nil, nonce, plaintext, nil)
	return sealed[:len(sealed)-gcmTagLength], sealed[len(sealed)-gcmTagLength:], nil
}

// openGCM decrypts and verifies one GCM payload.
func openGCM(key, nonce, ciphertext, tag []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return gcm.Open(nil, nonce, append(append([]byte{}, ciphertext...), tag...), nil)
}

// encryptDocumentFile encrypts one processed file with a fresh
// per-document DEK.
func (c *documentCrypto) encryptDocumentFile(plaintext []byte) (EncryptedDocument, error) {
	// 1. Per-document data encryption key (random, never persisted clear).
	dek := make([]byte, masterKeyBytes)
	if _, err := io.ReadFull(rand.Reader, dek); err != nil {
		return EncryptedDocument{}, err
	}

	// 2. Encrypt the file with the DEK.
	fileIv := make([]byte, gcmNonceBytes)
	if _, err := io.ReadFull(rand.Reader, fileIv); err != nil {
		return EncryptedDocument{}, err
	}
	fileCiphertext, fileTag, err := sealGCM(dek, plaintext, fileIv)
	if err != nil {
		return EncryptedDocument{}, err
	}

	// 3. Wrap the DEK with the master key.
	dekIv := make([]byte, gcmNonceBytes)
	if _, err := io.ReadFull(rand.Reader, dekIv); err != nil {
		return EncryptedDocument{}, err
	}
	encryptedDek, dekTag, err := sealGCM(c.masterKey, dek, dekIv)
	if err != nil {
		return EncryptedDocument{}, err
	}

	return EncryptedDocument{
		Ciphertext: fileCiphertext,
		Material: EncryptionMaterial{
			EncryptionAlg: encryptionAlgorithm,
			KeyVersion:    currentKeyVersion,
			EncryptedDek:  base64.StdEncoding.EncodeToString(encryptedDek),
			DekIv:         base64.StdEncoding.EncodeToString(dekIv),
			DekTag:        base64.StdEncoding.EncodeToString(dekTag),
			FileIv:        base64.StdEncoding.EncodeToString(fileIv),
			FileTag:       base64.StdEncoding.EncodeToString(fileTag),
		},
		ChecksumSha256: sha256Hex(plaintext),
	}, nil
}

// decryptDocumentFile unwraps the DEK and decrypts the file. A GCM
// verification failure (wrong key, tampered ciphertext) is a corruption
// error, never a silent passthrough.
func (c *documentCrypto) decryptDocumentFile(ciphertext []byte, material EncryptionMaterial) ([]byte, error) {
	if material.EncryptionAlg != encryptionAlgorithm {
		return nil, corrupted("unknown encryption algorithm")
	}
	if material.KeyVersion != currentKeyVersion {
		return nil, corrupted("unknown key_version")
	}
	encryptedDek, err := base64.StdEncoding.DecodeString(material.EncryptedDek)
	if err != nil {
		return nil, corrupted("encrypted_dek is not valid base64")
	}
	dekIv, err := base64.StdEncoding.DecodeString(material.DekIv)
	if err != nil {
		return nil, corrupted("dek_iv is not valid base64")
	}
	dekTag, err := base64.StdEncoding.DecodeString(material.DekTag)
	if err != nil {
		return nil, corrupted("dek_tag is not valid base64")
	}
	fileIv, err := base64.StdEncoding.DecodeString(material.FileIv)
	if err != nil {
		return nil, corrupted("file_iv is not valid base64")
	}
	fileTag, err := base64.StdEncoding.DecodeString(material.FileTag)
	if err != nil {
		return nil, corrupted("file_tag is not valid base64")
	}

	dek, err := openGCM(c.masterKey, dekIv, encryptedDek, dekTag)
	if err != nil {
		return nil, corrupted("DEK unwrap failed")
	}
	plaintext, err := openGCM(dek, fileIv, ciphertext, fileTag)
	if err != nil {
		return nil, corrupted("file decryption failed")
	}
	return plaintext, nil
}

func corrupted(reason string) error {
	return apperrors.New("DOCUMENT_STORAGE_CORRUPTED", 500, apperrors.CategoryInternal,
		"The document could not be decrypted — its stored data appears corrupted.").WithCause(errors.New(reason))
}
