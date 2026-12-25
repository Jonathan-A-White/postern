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
