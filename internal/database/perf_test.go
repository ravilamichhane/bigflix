package database

import (
	"context"
	"path/filepath"
	"testing"
)

func BenchmarkLoadPlaybackPrefs(b *testing.B) {
	s, err := Open(filepath.Join(b.TempDir(), "bench.db"))
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()
	if err := s.PutConfig(ctx, "playback", DefaultPlaybackPrefs()); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = s.LoadPlaybackPrefs(ctx)
	}
}

func TestConfigCacheSeesUpdates(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "c.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()
	p := s.LoadPlaybackPrefs(ctx)
	p.TargetQuality = "720p"
	if err := s.PutConfig(ctx, "playback", p); err != nil {
		t.Fatal(err)
	}
	if got := s.LoadPlaybackPrefs(ctx).TargetQuality; got != "720p" {
		t.Fatalf("cached config not refreshed after PutConfig: %q", got)
	}
}
