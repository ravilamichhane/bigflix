package catalog

import (
	"context"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestConcurrentFetchesShareOneUpstreamCall(t *testing.T) {
	var calls atomic.Int32
	s := testService(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		time.Sleep(50 * time.Millisecond)
		fmt.Fprint(w, fixture)
	})
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.List(context.Background(), "", "", "", 1); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if n := calls.Load(); n != 1 {
		t.Fatalf("expected one upstream call for 8 concurrent identical requests, got %d", n)
	}
}

func TestMixedNewFeedsFetchConcurrently(t *testing.T) {
	var inFlight, peak atomic.Int32
	s := testService(t, func(w http.ResponseWriter, r *http.Request) {
		n := inFlight.Add(1)
		for {
			p := peak.Load()
			if n <= p || peak.CompareAndSwap(p, n) {
				break
			}
		}
		time.Sleep(100 * time.Millisecond)
		inFlight.Add(-1)
		fmt.Fprint(w, `{"total_results":1,"results":[{"id":1,"title":"A","name":"A","poster_path":"/a.jpg"}]}`)
	})
	s.tmdb = s.base
	if err := s.SetTMDBToken(context.Background(), "tok"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.browseMixedNew(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	if peak.Load() < 2 {
		t.Fatalf("movie and TV feeds were fetched one after the other")
	}
}

func BenchmarkCachedList(b *testing.B) {
	s := testService(&testing.T{}, func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, fixture) })
	ctx := context.Background()
	if _, err := s.List(ctx, "", "", "", 1); err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := s.List(ctx, "", "", "", 1); err != nil {
			b.Fatal(err)
		}
	}
}
