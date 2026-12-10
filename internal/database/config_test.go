package database

import (
	"context"
	"path/filepath"
	"testing"
)

func TestLoadAIConfigFallsBackToEnvURLWhenSavedURLBlank(t *testing.T) {
	t.Setenv("AI_API_URL", "http://llama-server:8080/v1")
	t.Setenv("AI_MODEL", "Qwen3.5-0.8B")
	store, err := Open(filepath.Join(t.TempDir(), "ai.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := context.Background()

	// A blank, disabled config saved before llama-server existed.
	if err := store.PutConfig(ctx, "ai", AIConfig{Enabled: false, APIURL: "", Model: "Qwen2.5-1.5B-Instruct", TimeoutSec: 12}); err != nil {
		t.Fatal(err)
	}
	cfg := store.LoadAIConfig(ctx)
	if !cfg.Enabled || cfg.APIURL != "http://llama-server:8080/v1" {
		t.Fatalf("expected env AI URL to be used, got %+v", cfg)
	}

	// An explicitly saved URL that the user turned off stays off.
	if err := store.PutConfig(ctx, "ai", AIConfig{Enabled: false, APIURL: "http://other:8080/v1", Model: "m", TimeoutSec: 30}); err != nil {
		t.Fatal(err)
	}
	cfg = store.LoadAIConfig(ctx)
	if cfg.Enabled || cfg.APIURL != "http://other:8080/v1" {
		t.Fatalf("expected saved disabled config to win, got %+v", cfg)
	}
}
