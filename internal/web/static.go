package web

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/andybalholm/brotli"
)

// staticAsset is one embedded frontend file with precomputed compressed
// variants. The embedded files never change while the process runs, so
// compressing once at startup removes all per-request compression cost.
type staticAsset struct {
	name        string
	contentType string
	etag        string
	raw         []byte

	once sync.Once
	gz   []byte
	br   []byte
}

// compressible reports whether a file type benefits from gzip/brotli. Fonts
// (woff2) and images are already compressed.
func compressible(contentType string) bool {
	ct := strings.ToLower(contentType)
	return strings.HasPrefix(ct, "text/") ||
		strings.Contains(ct, "javascript") ||
		strings.Contains(ct, "json") ||
		strings.Contains(ct, "svg") ||
		strings.Contains(ct, "xml") ||
		strings.Contains(ct, "wasm")
}

func (a *staticAsset) compress() {
	a.once.Do(func() {
		if len(a.raw) < 1024 || !compressible(a.contentType) {
			return
		}
		var gzBuf bytes.Buffer
		if zw, err := gzip.NewWriterLevel(&gzBuf, gzip.BestCompression); err == nil {
			_, _ = zw.Write(a.raw)
			if zw.Close() == nil && gzBuf.Len() < len(a.raw) {
				a.gz = gzBuf.Bytes()
			}
		}
		var brBuf bytes.Buffer
		bw := brotli.NewWriterLevel(&brBuf, brotli.BestCompression)
		_, _ = bw.Write(a.raw)
		if bw.Close() == nil && brBuf.Len() < len(a.raw) {
			a.br = brBuf.Bytes()
		}
	})
}

type staticAssets struct {
	files map[string]*staticAsset
	index *staticAsset
}

// loadStaticAssets reads every embedded frontend file into memory and starts
// compressing them in the background, so the first visitor after a restart
// does not pay for brotli at its highest level.
func loadStaticAssets(dist fs.FS) (*staticAssets, error) {
	s := &staticAssets{files: map[string]*staticAsset{}}
	err := fs.WalkDir(dist, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(dist, p)
		if err != nil {
			return err
		}
		ct := mime.TypeByExtension(path.Ext(p))
		if ct == "" {
			ct = http.DetectContentType(b)
		}
		sum := sha256.Sum256(b)
		s.files[p] = &staticAsset{
			name:        p,
			contentType: ct,
			etag:        `"` + hex.EncodeToString(sum[:8]) + `"`,
			raw:         b,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	idx, ok := s.files["index.html"]
	if !ok {
		return nil, fs.ErrNotExist
	}
	idx.contentType = "text/html; charset=utf-8"
	s.index = idx
	go func() {
		for _, f := range s.files {
			f.compress()
		}
	}()
	return s, nil
}

// acceptsEncoding reports whether the Accept-Encoding header lists enc with a
// non-zero quality.
func acceptsEncoding(header, enc string) bool {
	for _, part := range strings.Split(header, ",") {
		name, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if !strings.EqualFold(strings.TrimSpace(name), enc) {
			continue
		}
		params = strings.ReplaceAll(strings.TrimSpace(params), " ", "")
		return params != "q=0" && params != "q=0.0" && params != "q=0.00" && params != "q=0.000"
	}
	return false
}

// serve writes the asset with caching headers. Vite puts content hashes in
// every file name under assets/, so those are cached for a year and never
// revalidated. index.html (and anything else at the root) must be revalidated
// on each load so a new build is picked up, but an unchanged file costs only a
// 304 thanks to the ETag.
func (a *staticAsset) serve(w http.ResponseWriter, r *http.Request, immutable bool) {
	h := w.Header()
	if immutable {
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		h.Set("Cache-Control", "no-cache")
	}
	h.Set("ETag", a.etag)
	h.Set("Content-Type", a.contentType)
	if compressible(a.contentType) {
		h.Add("Vary", "Accept-Encoding")
	}
	if match := r.Header.Get("If-None-Match"); match != "" && etagMatches(match, a.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	body := a.raw
	// A Range request gets the identity bytes so offsets stay correct.
	if r.Header.Get("Range") == "" {
		a.compress()
		ae := r.Header.Get("Accept-Encoding")
		switch {
		case a.br != nil && acceptsEncoding(ae, "br"):
			h.Set("Content-Encoding", "br")
			body = a.br
		case a.gz != nil && acceptsEncoding(ae, "gzip"):
			h.Set("Content-Encoding", "gzip")
			body = a.gz
		}
	}
	if h.Get("Content-Encoding") != "" {
		h.Set("Content-Length", strconv.Itoa(len(body)))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(body)
		}
		return
	}
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(body))
}

func etagMatches(header, etag string) bool {
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		if part == "*" || strings.TrimPrefix(part, "W/") == etag {
			return true
		}
	}
	return false
}
