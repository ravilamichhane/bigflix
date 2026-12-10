package web

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestStaticAssetsCachingAndCompression(t *testing.T) {
	big := make([]byte, 8192)
	for i := range big {
		big[i] = 'a' + byte(i%7)
	}
	st, err := loadStaticAssets(fstest.MapFS{
		"index.html":        {Data: []byte("<!doctype html><div id=root></div>")},
		"assets/app-1.js":   {Data: big},
		"assets/font.woff2": {Data: big},
	})
	if err != nil {
		t.Fatal(err)
	}
	get := func(a *staticAsset, immutable bool, hdr map[string]string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		for k, v := range hdr {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		a.serve(w, r, immutable)
		return w
	}
	js := st.files["assets/app-1.js"]
	w := get(js, true, map[string]string{"Accept-Encoding": "gzip, deflate, br"})
	if w.Header().Get("Content-Encoding") != "br" || w.Body.Len() >= len(big) {
		t.Fatalf("expected brotli body, got %q (%d bytes)", w.Header().Get("Content-Encoding"), w.Body.Len())
	}
	if w.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("hashed asset not immutable: %q", w.Header().Get("Cache-Control"))
	}
	if w = get(js, true, map[string]string{"Accept-Encoding": "gzip"}); w.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip fallback, got %q", w.Header().Get("Content-Encoding"))
	}
	if w = get(js, true, nil); w.Header().Get("Content-Encoding") != "" || w.Body.Len() != len(big) {
		t.Fatal("client without Accept-Encoding must get identity bytes")
	}
	if w = get(st.files["assets/font.woff2"], true, map[string]string{"Accept-Encoding": "br"}); w.Header().Get("Content-Encoding") != "" {
		t.Fatal("woff2 must not be recompressed")
	}
	w = get(st.index, false, nil)
	if w.Header().Get("Cache-Control") != "no-cache" || w.Header().Get("ETag") == "" {
		t.Fatalf("index.html must revalidate with an ETag, got %q", w.Header().Get("Cache-Control"))
	}
	if w = get(st.index, false, map[string]string{"If-None-Match": w.Header().Get("ETag")}); w.Code != http.StatusNotModified {
		t.Fatalf("expected 304, got %d", w.Code)
	}
}
