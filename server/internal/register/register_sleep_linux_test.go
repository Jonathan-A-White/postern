package register

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Jonathan-A-White/postern/server/internal/hostclock/hostclocktest"
)

// mw-06ggew.88: a registration's ten minutes were counted by Go's monotonic
// clock, which stops while a Linux host is suspended, so its codes could be
// confirmed later than ten minutes after they were sent.
func TestACodeExpiresAcrossASuspend(t *testing.T) {
	ctx := context.Background()
	// started is a service on its own clocks with one registration waiting.
	started := func(t *testing.T) (*Service, string) {
		t.Helper()
		s, err := Open(t.TempDir(), WithVerifier(&fakeVerifier{}), WithIssuer(&stubIssuer{}))
		if err != nil {
			t.Fatal(err)
		}
		id, err := s.Start(ctx, "ann@example.com", "+14155550101", deviceKey(1))
		if err != nil {
			t.Fatal(err)
		}
		return s, id
	}
	confirm := func(s *Service, id string) error {
		_, err := s.Confirm(ctx, id, emailCode, phoneCode, "")
		return err
	}

	t.Run("past ten minutes asleep, the codes are gone", func(t *testing.T) {
		sleep := hostclocktest.Kernel(t)
		s, id := started(t)
		sleep(TTL + time.Second)
		if err := confirm(s, id); !errors.Is(err, ErrGone) {
			t.Fatalf("err = %v, want ErrGone", err)
		}
	})

	t.Run("within ten minutes asleep, the codes confirm", func(t *testing.T) {
		sleep := hostclocktest.Kernel(t)
		s, id := started(t)
		sleep(TTL - time.Second)
		if err := confirm(s, id); err != nil {
			t.Fatalf("err = %v, want confirmed", err)
		}
	})

	t.Run("a start clears what expired asleep", func(t *testing.T) {
		sleep := hostclocktest.Kernel(t)
		s, id := started(t)
		sleep(TTL + time.Second)
		if _, err := s.Start(ctx, "bob@example.com", "+14155550102", deviceKey(2)); err != nil {
			t.Fatal(err)
		}
		if _, waiting := s.pending[id]; waiting {
			t.Fatal("the expired registration is still waiting")
		}
	})

	t.Run("a wall step neither ages nor renews them", func(t *testing.T) {
		sleep := hostclocktest.Kernel(t)
		wall := time.Now()
		s, id := started(t)
		s.now = func() time.Time { return wall }
		wall = wall.Add(time.Hour)
		if err := confirm(s, id); err != nil {
			t.Fatalf("after the wall stepped forward: %v, want confirmed", err)
		}

		s, id = started(t)
		s.now = func() time.Time { return wall }
		wall = wall.Add(-2 * time.Hour)
		sleep(TTL + time.Second)
		if err := confirm(s, id); !errors.Is(err, ErrGone) {
			t.Fatalf("after the wall stepped back: %v, want ErrGone", err)
		}
	})
}

// mw-06ggew.106: the limits' sliding windows took their ages by Go's monotonic
// clock, which stops while a Linux host is suspended, so after a wake a person
// was told to wait an hour, or a day, for longer than that.
func TestALimitWindowCountsASuspend(t *testing.T) {
	ctx := context.Background()
	open := func(t *testing.T, opts ...Option) *Service {
		t.Helper()
		s, err := Open(t.TempDir(), append([]Option{WithVerifier(&fakeVerifier{}), WithIssuer(&stubIssuer{})}, opts...)...)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	start := func(s *Service) error {
		_, err := s.Start(ctx, "ann@example.com", "+14155550101", deviceKey(1))
		return err
	}
	// starts uses up n starts to one destination.
	starts := func(t *testing.T, s *Service, n int) {
		t.Helper()
		for i := range n {
			if err := start(s); err != nil {
				t.Fatalf("start %d: %v", i+1, err)
			}
		}
	}

	for _, limit := range []struct {
		name  string
		allow func(s *Service) bool
		n     int
	}{
		{"a key's hourly starts", func(s *Service) bool { return s.AllowStart("203.0.113.9") }, DefaultStartsPerHour},
		{"a key's hourly confirms", func(s *Service) bool { return s.AllowConfirm("203.0.113.9") }, DefaultConfirmsPerHour},
	} {
		t.Run(limit.name, func(t *testing.T) {
			sleep := hostclocktest.Kernel(t)
			s := open(t)
			for i := range limit.n {
				if !limit.allow(s) {
					t.Fatalf("request %d refused", i+1)
				}
			}
			sleep(time.Hour - time.Minute)
			if limit.allow(s) {
				t.Fatal("allowed inside the hour")
			}
			sleep(time.Minute)
			if !limit.allow(s) {
				t.Fatal("refused after the host slept past the hour")
			}
		})
	}

	for _, limit := range []struct {
		name    string
		options []Option
		n       int
		window  time.Duration
		refusal error
	}{
		{"a destination's hourly starts", nil, DefaultDestinationStartsPerHour, time.Hour, ErrTooMany},
		{"a destination's daily starts", []Option{WithSendLimits(100, 0, 100)}, DefaultDestinationStartsPerDay, 24 * time.Hour, ErrTooMany},
		{"all callers' hourly starts", []Option{WithSendLimits(0, 0, 2)}, 2, time.Hour, ErrSendCap},
	} {
		t.Run(limit.name, func(t *testing.T) {
			sleep := hostclocktest.Kernel(t)
			s := open(t, limit.options...)
			starts(t, s, limit.n)
			sleep(limit.window - time.Minute)
			if err := start(s); !errors.Is(err, limit.refusal) {
				t.Fatalf("inside the window: err = %v, want %v", err, limit.refusal)
			}
			sleep(time.Minute)
			if err := start(s); err != nil {
				t.Fatalf("after the host slept past the window: err = %v, want allowed", err)
			}
		})
	}
	t.Run("a wall step frees no limit", func(t *testing.T) {
		hostclocktest.Kernel(t)
		s := open(t)
		starts(t, s, DefaultDestinationStartsPerHour)
		s.now = func() time.Time { return time.Now().Add(48 * time.Hour) }
		if err := start(s); !errors.Is(err, ErrTooMany) {
			t.Fatalf("after the wall stepped forward: err = %v, want %v", err, ErrTooMany)
		}
	})
}
